const internalsTabs = new Map();
const internalsCountKeys = [
  "elementInternals.total", "elementInternals.meaningful",
  "elementInternals.generic", "elementInternals.presentation",
  "waiAria.total", "waiAria.meaningful", "waiAria.generic",
  "waiAria.presentation", "nativeHtml"
];

function emptyInternalsCounts() {
  return Object.fromEntries(internalsCountKeys.map((key) => [key, 0]));
}

function internalsTab(tabId) {
  let state = internalsTabs.get(tabId);
  if (!state) {
    state = {
      enabled: false, visible: true, config: {}, counts: emptyInternalsCounts(), error: null,
      generation: 0, queue: Promise.resolve(), navigating: false
    };
    internalsTabs.set(tabId, state);
  }
  return state;
}

function queueInternals(tabId, state) {
  const generation = ++state.generation;
  const work = state.queue.catch(() => {}).then(async () => {
    try {
      await renderInternals(tabId, state, generation);
      if (internalsCurrent(tabId, state, generation)) state.error = null;
    } catch (error) {
      if (internalsCurrent(tabId, state, generation)) state.error = error.message || String(error);
      throw error;
    }
  });
  state.queue = work;
  return work;
}

function internalsCurrent(tabId, state, generation) {
  return internalsTabs.get(tabId) === state && state.generation === generation;
}

async function clearInternalsOverlays(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    func: () => {
      const registry = window.__qacInternalsOverlays;
      if (!registry) return;
      for (const cleanup of registry) cleanup();
      registry.clear();
    }
  });
}

async function internalsCall(session, backendNodeId, func, args = []) {
  const { object } = await sendCdpCommand(session, "DOM.resolveNode", { backendNodeId });
  if (!object?.objectId) throw new Error("Could not resolve accessibility node");
  try {
    const result = await sendCdpCommand(session, "Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: func.toString(),
      arguments: args.map((value) => ({ value })),
      returnByValue: true
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "Page evaluation failed");
    }
    return result.result?.value ?? null;
  } finally {
    await sendCdpCommand(session, "Runtime.releaseObject", { objectId: object.objectId }).catch(() => {});
  }
}

function internalsStaleNode(error) {
  return /(?:no node with given id|could not find node with given id|no node with given backend id|could not find object with given id|cannot find context with specified id|execution context was destroyed|inspected target navigated or closed|session with given id not found)/i
    .test(error?.message || String(error));
}

function internalsMissingFrame(error) {
  return /(?:no frame with given id|frame with (?:the )?given id (?:(?:was|is) )?not found|frame not found)/i
    .test(error?.message || String(error));
}

function internalsSourceInfo() {
  if (!(this instanceof Element)) return null;
  const record = this.__a11yExtensionInternalsRecord;
  const tag = this.localName;
  const nativeRole = tag === "input" ? ({
    radio: "radio", checkbox: "checkbox", button: "button", submit: "button",
    reset: "button", image: "button", range: "slider"
  }[this.type] || "textbox") : ({
    a: this.hasAttribute("href") ? "link" : "(none)", button: "button",
    select: this.multiple ? "listbox" : "combobox", textarea: "textbox",
    img: "img", ul: "list", ol: "list", li: "listitem", summary: "button",
    progress: "progressbar", meter: "meter"
  }[tag] || (/^h[1-6]$/.test(tag) ? "heading" : "(none)"));
  return {
    isCustomElement: tag.includes("-"),
    hasARIA: this.hasAttribute("role") || Array.from(this.attributes).some((a) => a.name.startsWith("aria-")),
    ariaHidden: this.getAttribute("aria-hidden") === "true",
    nativeRole,
    record: record && {
      role: record.role, name: record.name, value: record.value,
      properties: record.properties, states: Array.from(record.states)
    }
  };
}

function internalsCategory(prefix, role, source) {
  role = String(role || "").toLowerCase();
  if (source.ariaHidden || role === "presentation" || role === "none") return `${prefix}.presentation`;
  if (!role || role === "generic") return `${prefix}.generic`;
  return `${prefix}.meaningful`;
}

function internalsFormatValue(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "object") return String(value);
  return value.value !== undefined ? String(value.value) : JSON.stringify(value);
}

function internalsRecordLabel(record) {
  const details = [`role=${record.role || "(none)"}`];
  for (const key of ["name", "value", "properties"]) {
    const text = Object.entries(record[key] || {}).map(([name, value]) => `${name}=${value}`).join(", ");
    if (text) details.push(`${key}: ${text}`);
  }
  if (record.states?.length) details.push(`states: ${record.states.join(", ")}`);
  return details.join(" | ");
}

function internalsAxLabel(node, source, role) {
  const details = [`${source}: role=${role || internalsFormatValue(node.role?.value) || "(none)"}`];
  const name = internalsFormatValue(node.name?.value);
  const value = internalsFormatValue(node.value?.value);
  if (name) details.push(`name: ${name}`);
  if (value) details.push(`value: ${value}`);
  const stateNames = new Set(["checked", "disabled", "expanded", "focused", "hidden", "invalid",
    "pressed", "readonly", "required", "selected", "visited"]);
  const states = [], properties = [];
  for (const property of node.properties || []) {
    (stateNames.has(property.name) ? states : properties).push(`${property.name}=${internalsFormatValue(property.value)}`);
  }
  if (states.length) details.push(`states: ${states.join(", ")}`);
  if (properties.length) details.push(`properties: ${properties.join(", ")}`);
  return details.join(" | ");
}

function internalsColor(role) {
  const colors = [["#075985", "#e0f2fe"], ["#166534", "#dcfce7"], ["#9a3412", "#ffedd5"],
    ["#7e22ce", "#f3e8ff"], ["#115e59", "#ccfbf1"], ["#9f1239", "#ffe4e6"], ["#854d0e", "#fef9c3"]];
  let hash = 0;
  for (const character of role) hash = (hash * 31 + character.charCodeAt(0)) % colors.length;
  return colors[hash];
}

function internalsCreateOverlay(text, colors, stackIndex, hover) {
  if (!(this instanceof Element) || !this.ownerDocument.body) return false;
  const target = this, doc = this.ownerDocument, win = doc.defaultView;
  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  const border = doc.createElement("div"), label = doc.createElement("div");
  for (const element of [border, label]) {
    element.setAttribute("data-qac-internals-overlay", "");
    // The existing audit ignores overlay layers without removing them.
    element.setAttribute("data-a11y-extension-overlay-layer", "");
    element.setAttribute("aria-hidden", "true");
    Object.assign(element.style, { position: "fixed", pointerEvents: "none", margin: "0" });
    element.style.setProperty("z-index", "2147483647", "important");
  }
  Object.assign(border.style, { boxSizing: "border-box", border: `3px solid ${colors[0]}` });
  Object.assign(label.style, {
    padding: "2px 5px", border: `1px solid ${colors[0]}`, borderRadius: "4px",
    background: colors[1], color: colors[0], font: "600 11px sans-serif",
    boxSizing: "border-box", width: "max-content", whiteSpace: "normal", overflowWrap: "anywhere",
    overflowY: "auto", right: "auto", bottom: "auto"
  });
  label.textContent = text;
  label.setAttribute("popover", "manual");
  doc.body.append(border, label);
  const stacks = win.__qacInternalsLabelStacks || (win.__qacInternalsLabelStacks = new WeakMap());
  const stack = stacks.get(target) || [];
  stacks.set(target, stack);
  const entry = { label, stackIndex };
  stack.push(entry);
  stack.sort((a, b) => a.stackIndex - b.stackIndex);
  const visibleRect = () => {
    const r = target.getBoundingClientRect();
    const visible = {
      left: Math.max(0, r.left),
      right: Math.min(doc.documentElement.clientWidth, r.right),
      top: Math.max(0, r.top),
      bottom: Math.min(doc.documentElement.clientHeight, r.bottom)
    };
    for (let current = target; current; current = current.assignedSlot || current.parentNode || current.host) {
      if (current.nodeType !== 1) continue;
      const style = win.getComputedStyle(current);
      if (current.hasAttribute("hidden") || style.display === "none" ||
          style.visibility === "hidden" || style.opacity === "0") return null;
      if (current === target || (style.overflowX === "visible" && style.overflowY === "visible")) continue;
      const ancestor = current.getBoundingClientRect();
      if (style.overflowX !== "visible") {
        visible.left = Math.max(visible.left, ancestor.left + current.clientLeft);
        visible.right = Math.min(visible.right, ancestor.left + current.clientLeft + current.clientWidth);
      }
      if (style.overflowY !== "visible") {
        visible.top = Math.max(visible.top, ancestor.top + current.clientTop);
        visible.bottom = Math.min(visible.bottom, ancestor.top + current.clientTop + current.clientHeight);
      }
    }
    return visible.right > visible.left && visible.bottom > visible.top ? visible : null;
  };
  const positionLabels = () => {
    const r = visibleRect();
    const viewportWidth = doc.documentElement.clientWidth;
    const viewportHeight = doc.documentElement.clientHeight;
    const margin = 4;
    const availableWidth = Math.max(0, viewportWidth - margin * 2);
    const availableHeight = Math.max(0, viewportHeight - margin * 2);
    const shownCount = stack.filter((item) => item.label.style.display !== "none" &&
      (typeof item.label.showPopover !== "function" || item.label.matches(":popover-open"))).length || 1;
    let totalHeight = 0;
    for (const item of stack) {
      Object.assign(item.label.style, {
        maxWidth: `${Math.min(360, Math.max(availableWidth / 2, Math.min(160, availableWidth)))}px`,
        maxHeight: `${availableHeight / shownCount}px`,
        visibility: r ? "visible" : "hidden"
      });
      item.height = item.label.getBoundingClientRect().height;
      item.label.style.pointerEvents = item.label.scrollHeight > item.label.clientHeight ? "auto" : "none";
      totalHeight += item.height;
    }
    if (!r) return;
    const visibleTop = r.top;
    const visibleBottom = r.bottom;
    const preferredTop = visibleTop >= totalHeight + margin ? visibleTop - totalHeight : visibleBottom;
    let top = Math.max(margin, Math.min(preferredTop, viewportHeight - margin - totalHeight));
    for (const item of stack) {
      const width = item.label.getBoundingClientRect().width;
      const left = Math.max(margin, Math.min(r.left, viewportWidth - margin - width));
      item.label.style.left = `${left}px`;
      item.label.style.top = `${Math.max(margin, Math.min(top, viewportHeight - margin - item.height))}px`;
      top += item.height;
    }
  };
  const update = () => {
    const r = target.getBoundingClientRect();
    const visible = visibleRect();
    Object.assign(border.style, {
      left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`,
      visibility: visible ? "visible" : "hidden",
      clipPath: visible ? `inset(${visible.top - r.top}px ${r.right - visible.right}px ${r.bottom - visible.bottom}px ${visible.left - r.left}px)` : ""
    });
    positionLabels();
  };
  const show = () => {
    label.style.display = "block";
    if (typeof label.showPopover === "function" && !label.matches(":popover-open")) {
      label.showPopover();
    }
    positionLabels();
  };
  const hide = () => {
    if (typeof label.hidePopover === "function" && label.matches(":popover-open")) label.hidePopover();
    label.style.display = "none";
    positionLabels();
  };
  const hideUnlessFocused = (event) => {
    if (!target.matches(":focus-within") && !label.contains(event.relatedTarget)) hide();
  };
  const hideUnlessHovered = (event) => {
    if (!target.matches(":hover, :focus-within") && !target.contains(event.relatedTarget)) hide();
  };
  const registry = win.__qacInternalsOverlays || (win.__qacInternalsOverlays = new Set());
  const cleanup = () => {
    target.removeEventListener("mouseenter", show);
    target.removeEventListener("mouseleave", hideUnlessFocused);
    target.removeEventListener("focusin", show);
    target.removeEventListener("focusout", hideUnlessHovered);
    label.removeEventListener("mouseleave", hideUnlessHovered);
    win.removeEventListener("scroll", update, true);
    win.removeEventListener("resize", update);
    const index = stack.indexOf(entry);
    if (index !== -1) stack.splice(index, 1);
    if (!stack.length) stacks.delete(target);
    border.remove();
    label.remove();
    if (stack.length) positionLabels();
  };
  registry.add(cleanup);
  try {
    update();
    if (hover) {
      hide();
      target.addEventListener("mouseenter", show);
      target.addEventListener("mouseleave", hideUnlessFocused);
      target.addEventListener("focusin", show);
      target.addEventListener("focusout", hideUnlessHovered);
      label.addEventListener("mouseleave", hideUnlessHovered);
      if (target.matches(":hover, :focus-within")) show();
    } else show();
    win.addEventListener("scroll", update, true);
    win.addEventListener("resize", update);
    return true;
  } catch (error) {
    cleanup();
    registry.delete(cleanup);
    throw error;
  }
}

function collectInternalsCustomNodes(node, result = [], visited = new Set()) {
  if (!node || visited.has(node.nodeId)) return result;
  visited.add(node.nodeId);
  if (node.nodeType === 1 && node.nodeName?.includes("-") && node.backendNodeId) result.push(node.backendNodeId);
  for (const child of node.children || node.childNodes || []) collectInternalsCustomNodes(child, result, visited);
  for (const root of node.shadowRoots || []) collectInternalsCustomNodes(root, result, visited);
  if (node.contentDocument) collectInternalsCustomNodes(node.contentDocument, result, visited);
  return result;
}

async function renderInternals(tabId, state, generation) {
  const current = () => internalsCurrent(tabId, state, generation);
  let debuggerState;
  try {
    await clearInternalsOverlays(tabId);
    if (!current()) return;
    state.counts = emptyInternalsCounts();
    if (!state.enabled || !state.visible || state.navigating) {
      debuggerState = debuggerStates.get(tabId);
      if (debuggerState) {
        debuggerState.internalsActive = false;
        await detachAxDebugger(tabId, debuggerState);
      }
      return;
    }
    debuggerState = await ensureAxDebugger(tabId, true);
    if (!current()) return;
    const counts = emptyInternalsCounts();
    const config = state.config;
    const nodeResults = { source: { success: 0, failed: 0 }, overlay: { success: 0, failed: 0 } };
    for (const session of debuggerState.sessions.values()) {
      if (!current()) return;
      if (session.sessionId) await debuggerState.sessionReady.get(session.sessionId);
      const { root } = await sendCdpCommand(session, "DOM.getDocument", { depth: -1, pierce: true });
      if (!root) throw new Error("Accessibility document is unavailable");
      const customNodes = collectInternalsCustomNodes(root);
      const { frameTree } = await sendCdpCommand(session, "Page.getFrameTree");
      const frameIds = collectFrameIds(frameTree);
      if (!frameIds.length) throw new Error("Accessibility frame tree is unavailable");
      const nodes = [];
      const seen = new Set();
      for (const frameId of frameIds) {
        try {
          const tree = await sendCdpCommand(session, "Accessibility.getFullAXTree", { frameId });
          if (!Array.isArray(tree.nodes)) throw new Error("Accessibility tree is unavailable");
          for (const node of tree.nodes) {
            if (node.backendDOMNodeId && !seen.has(node.backendDOMNodeId)) {
              seen.add(node.backendDOMNodeId);
              nodes.push(node);
            }
          }
        } catch (error) {
          // Cross-process or newly detached child frames may not belong to this session.
          if (frameId === frameIds[0] || !internalsMissingFrame(error)) throw error;
        }
      }
      const sources = new Map();
      const callNode = async (kind, id, func, args = []) => {
        try {
          const result = await internalsCall(session, id, func, args);
          nodeResults[kind].success++;
          return result;
        } catch (error) {
          if (!internalsStaleNode(error)) throw error;
          nodeResults[kind].failed++;
          nodeResults[kind].error = error;
          return null;
        }
      };
      const sourceFor = async (id) => {
        if (!sources.has(id)) sources.set(id, await callNode("source", id, internalsSourceInfo));
        return sources.get(id);
      };
      const stacks = new Map();
      const add = async (id, label, role) => {
        const stack = stacks.get(id) || 0;
        const rendered = await callNode("overlay", id, internalsCreateOverlay,
          [label, internalsColor(role || "(none)"), stack, config.showLabelsOnHover === true]);
        if (rendered) stacks.set(id, stack + 1);
        return rendered;
      };
      if (["elementInternals.meaningful", "elementInternals.generic", "elementInternals.presentation"].some((key) => config[key])) {
        for (const id of customNodes) {
          if (!current()) return;
          const source = await sourceFor(id);
          const record = source?.record;
          if (!record || !(record.role || Object.keys(record.name || {}).length || Object.keys(record.value || {}).length ||
            Object.keys(record.properties || {}).length || record.states?.length)) continue;
          const category = internalsCategory("elementInternals", record.role, source);
          if (config[category] && await add(id, internalsRecordLabel(record), record.role)) {
            counts[category]++; counts["elementInternals.total"]++;
          }
        }
      }
      for (const node of nodes) {
        if (!current()) return;
        if (node.ignored || !node.role?.value) continue;
        const source = await sourceFor(node.backendDOMNodeId);
        if (!source) continue;
        const category = internalsCategory("waiAria", node.role.value, source);
        if (source.hasARIA && config[category] && await add(node.backendDOMNodeId, internalsAxLabel(node, "WAI-ARIA"), node.role.value)) {
          counts[category]++; counts["waiAria.total"]++;
        }
        if (!source.isCustomElement && source.nativeRole !== "(none)" && config.nativeHtml &&
          await add(node.backendDOMNodeId, internalsAxLabel(node, "Native HTML", source.nativeRole), source.nativeRole)) {
          counts.nativeHtml++;
        }
      }
    }
    for (const result of Object.values(nodeResults)) {
      if (result.failed && !result.success) throw result.error;
    }
    if (current()) state.counts = counts;
  } catch (error) {
    if (!current()) return;
    try {
      await clearInternalsOverlays(tabId);
    } catch (cleanupError) {
      console.warn("Could not clear internals overlays", cleanupError);
    }
    state.counts = emptyInternalsCounts();
    debuggerState ||= debuggerStates.get(tabId);
    if (debuggerState) {
      debuggerState.internalsActive = false;
      await detachAxDebugger(tabId, debuggerState);
    }
    throw error;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "internals-toggle" && message?.type !== "internals-counts") return;
  const tabId = sender.tab?.id ?? message.tabId;
  if (!Number.isInteger(tabId) || tabId <= 0) {
    sendResponse({ ok: false, error: "Invalid tabId" });
    return;
  }
  if (message.type === "internals-counts") {
    const state = internalsTabs.get(tabId);
    (state?.queue || Promise.resolve()).catch(() => {}).then(() => {
      if (state?.error) sendResponse({ ok: false, error: state.error });
      else sendResponse({ ok: true, counts: { ...(state?.counts || emptyInternalsCounts()) } });
    });
    return true;
  }
  if (typeof message.enabled !== "boolean") {
    sendResponse({ ok: false, error: "enabled must be a boolean" });
    return;
  }
  const state = internalsTab(tabId);
  state.enabled = message.enabled;
  if (typeof message.visible === "boolean") state.visible = message.visible;
  state.config = { ...(message.filters || {}), showLabelsOnHover: message.showLabelsOnHover === true };
  queueInternals(tabId, state).then(() =>
    sendResponse({ ok: true, counts: { ...state.counts } })
  ).catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
  return true;
});

function toggleInternalsVisibility(tabId) {
  const state = internalsTab(tabId);
  state.visible = !state.visible;
  if (state.enabled) {
    queueInternals(tabId, state).catch((error) => console.warn("Internals visibility update failed", error));
  }
}

function internalsNavigationStart(tabId) {
  const state = internalsTabs.get(tabId);
  if (!state) return;
  state.navigating = true;
  state.counts = emptyInternalsCounts();
  state.error = null;
  ++state.generation;
}

function internalsNavigationComplete(tabId) {
  const state = internalsTabs.get(tabId);
  if (!state) return;
  state.navigating = false;
  queueInternals(tabId, state).catch((error) => console.warn("Internals navigation update failed", error));
}

function internalsFrameChanged(tabId) {
  const state = internalsTabs.get(tabId);
  if (!state?.enabled || !state.visible || state.navigating) return;
  queueInternals(tabId, state).catch((error) => console.warn("Internals frame update failed", error));
}

function removeInternalsTab(tabId) {
  const state = internalsTabs.get(tabId);
  if (state) ++state.generation;
  internalsTabs.delete(tabId);
}

function internalsDebuggerDetached(tabId) {
  const state = internalsTabs.get(tabId);
  if (!state) return;
  ++state.generation;
  state.counts = emptyInternalsCounts();
  state.queue = state.queue.catch(() => {}).then(() => clearInternalsOverlays(tabId)).catch((error) => {
    state.error = error.message || String(error);
  });
}
