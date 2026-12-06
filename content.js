(() => {
  const overlayAttribute = "data-a11y-extension-overlay";
  const state = {
    extensionActive: true,
    overlaysVisible: true,
    showLabelsOnHover: false,
    headings: false,
    buttons: false,
    links: false,
    image: {
      informative: false,
      decorative: false,
      missing: false
    },
    list: {
      unordered: false,
      ordered: false,
      errors: false
    }
  };

  const styles = {
    heading: {
      levels: {
        1: { color: "#167a3d", background: "#dff5e7", outline: "2px solid #167a3d" },
        2: { color: "#1557a6", background: "#e0f0ff", outline: "2px solid #1557a6" },
        3: { color: "#9a5b00", background: "#fff0d9", outline: "2px solid #9a5b00" },
        4: { color: "#713f9e", background: "#f0e0ff", outline: "2px solid #713f9e" },
        5: { color: "#006b73", background: "#dff7f7", outline: "2px solid #006b73" },
        6: { color: "#795548", background: "#efebe9", outline: "2px solid #795548" }
      },
      fallback: { color: "#4b5563", background: "#f3f4f6", outline: "2px solid #4b5563" }
    },
    button: { color: "#006b73", background: "#dff7f7", outline: "3px solid #006b73" },
    link: { color: "#3730a3", background: "#e0e7ff", outline: "3px solid #3730a3" },
    image: {
      filled: { background: "#fff4d6", outline: "3px solid #C9813F" },
      empty: { background: "#e0ffe0", outline: "3px solid green" },
      missing: { background: "#ffe0e0", outline: "3px solid red" },
      role: { background: "#f0e0ff", outline: "3px solid purple" }
    },
    list: {
      unordered: { background: "#dceeff", outline: "3px solid blue" },
      ordered: { background: "#fff0d9", outline: "3px solid orange" },
      item: { background: "#e0ffe0", outline: "3px solid green" }
    }
  };

  function composedParent(node) {
    if (!node) return null;
    if (node.assignedSlot) return node.assignedSlot;
    if (node.parentNode) return node.parentNode;
    return node instanceof ShadowRoot ? node.host : null;
  }

  function isHidden(node) {
    for (let current = node; current; current = composedParent(current)) {
      if (current.nodeType !== Node.ELEMENT_NODE) continue;
      if (current.hasAttribute("hidden")) return true;
      const computed = getComputedStyle(current);
      if (computed.display === "none" || computed.visibility === "hidden" || computed.opacity === "0") return true;
    }
    return false;
  }

  function isAriaHidden(node) {
    for (let current = node; current; current = composedParent(current)) {
      if (current.nodeType === Node.ELEMENT_NODE && current.getAttribute("aria-hidden") === "true") {
        return true;
      }
    }
    return false;
  }

  function isVisible(element) {
    if (isHidden(element)) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  // After the extension is reloaded or updated, this orphaned content script keeps running on
  // open pages but chrome.runtime is dead. Send safely and shut down instead of throwing.
  function sendToBackground(message) {
    try {
      if (!chrome.runtime?.id) throw new Error("Extension context invalidated");
      const result = chrome.runtime.sendMessage(message);
      result?.catch?.(() => {});
    } catch {
      pageMutationObserver.disconnect();
      removeOverlays();
    }
  }

  // List and list-item roles of custom elements, as reported by Chrome's accessibility tree
  // (roles set through ElementInternals are not visible in the DOM).
  const axListRoles = new Map();
  let axListRolesChanged = false;
  let listRevalidationTimer = null;
  let lastListProblems = new Map(); // elements with incorrect list semantics from the last audit

  function noteAxListRole(element, role) {
    if (axListRoles.get(element) === role) return;
    axListRoles.set(element, role);
    axListRolesChanged = true;
  }

  // Newly learned roles can change which lists and items are valid, so validate again once.
  function scheduleListRevalidation() {
    if (listRevalidationTimer || !state.list.errors) return;
    listRevalidationTimer = window.setTimeout(() => {
      listRevalidationTimer = null;
      render();
    }, 300);
  }

  const overlayTargets = new WeakMap();
  const overlayTargetsByElement = new WeakMap();
  const overlayTargetsByHoverTarget = new WeakMap();
  const virtualAxOverlays = [];
  let activeModalContext = null;
  let overlayPositionUpdateScheduled = false;
  let virtualAxRefreshTimer = null;
  let axScanId = 0;
  let overlayOrder = 0;
  const liveHighlights = new Set();

  function getVisibleRect(element) {
    const rect = element.getBoundingClientRect();
    const visibleRect = {
      top: Math.max(0, rect.top),
      right: Math.min(document.documentElement.clientWidth, rect.right),
      bottom: Math.min(document.documentElement.clientHeight, rect.bottom),
      left: Math.max(0, rect.left)
    };

    for (let ancestor = composedParent(element); ancestor; ancestor = composedParent(ancestor)) {
      if (ancestor.nodeType !== Node.ELEMENT_NODE) continue;

      const style = getComputedStyle(ancestor);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;

      const ancestorRect = ancestor.getBoundingClientRect();
      const clipLeft = ancestorRect.left + ancestor.clientLeft;
      const clipTop = ancestorRect.top + ancestor.clientTop;
      if (style.overflowX !== "visible") {
        visibleRect.left = Math.max(visibleRect.left, clipLeft);
        visibleRect.right = Math.min(visibleRect.right, clipLeft + ancestor.clientWidth);
      }
      if (style.overflowY !== "visible") {
        visibleRect.top = Math.max(visibleRect.top, clipTop);
        visibleRect.bottom = Math.min(visibleRect.bottom, clipTop + ancestor.clientHeight);
      }
    }

    if (visibleRect.right <= visibleRect.left || visibleRect.bottom <= visibleRect.top) return null;
    return visibleRect;
  }

  function positionOverlay(highlight, target, rect) {
    const visibleRect = getVisibleRect(target.element);
    target.inViewport = target.intersectionKnown
      && target.isIntersecting
      && visibleRect !== null
      && !isHidden(target.element);
    target.visibleRect = target.inViewport ? visibleRect : null;
    if (!target.inViewport) {
      highlight.style.visibility = "hidden";
      target.label.style.visibility = "hidden";
      return;
    }

    Object.assign(highlight.style, {
      top: `${rect.top}px`,
      left: `${rect.left}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      clipPath: `inset(${visibleRect.top - rect.top}px ${rect.right - visibleRect.right}px ${rect.bottom - visibleRect.bottom}px ${visibleRect.left - rect.left}px)`,
      visibility: "visible"
    });
    target.label.style.maxHeight = `${document.documentElement.clientHeight}px`;
    if (target.labelPlacement === "inside-top-right") {
      target.label.style.maxWidth = `${Math.min(300, visibleRect.width)}px`;
      target.label.style.top = `${visibleRect.top}px`;
      target.label.style.left = `${visibleRect.right - target.label.getBoundingClientRect().width}px`;
    } else {
      const labelRect = target.label.getBoundingClientRect();
      const labelHeight = labelRect.height;
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;
      const labelTop = visibleRect.top >= labelHeight
        ? visibleRect.top - labelHeight
        : visibleRect.bottom;
      target.label.style.top = `${Math.max(0, Math.min(labelTop, viewportHeight - labelHeight))}px`;
      target.label.style.left = `${Math.max(0, Math.min(visibleRect.left, viewportWidth - labelRect.width))}px`;
    }
    target.label.style.pointerEvents = target.label.scrollHeight > target.label.clientHeight ? "auto" : "none";
    target.label.style.visibility = target.labelVisible ? "visible" : "hidden";
  }

  function updateOverlayPositions() {
    const placed = [];
    // A registry (not a DOM query) also covers overlays inside dialogs in shadow roots, and is cheap.
    for (const highlight of liveHighlights) {
      if (!highlight.isConnected) {
        liveHighlights.delete(highlight);
        continue;
      }
      const target = overlayTargets.get(highlight);
      if (!target || !target.element.isConnected) continue;
      try {
        positionOverlay(highlight, target, target.element.getBoundingClientRect());
        if (target.inViewport && target.labelPlacement === "outside-top-left") placed.push(target);
      } catch (error) {
        console.warn("[a11y extension] could not position an overlay", error, target.element);
      }
    }
    try {
      stackCoincidingLabels(placed);
    } catch (error) {
      console.warn("[a11y extension] could not stack labels", error);
    }
  }

  // Labels of elements that sit in the same place (e.g. several visually-hidden headings) would
  // overlap exactly. Stack them one below another in DOM (creation) order.
  function stackCoincidingLabels(targets) {
    const groups = [];
    for (const target of targets) {
      const top = parseFloat(target.label.style.top);
      const left = parseFloat(target.label.style.left);
      const group = groups.find((item) => Math.abs(item.top - top) <= 3 && Math.abs(item.left - left) <= 3);
      if (group) group.targets.push(target);
      else groups.push({ top, left, targets: [target] });
    }
    for (const group of groups) {
      if (group.targets.length < 2) continue;
      group.targets.sort((a, b) => a.order - b.order);
      for (const target of group.targets) {
        target.label.style.maxHeight = `${document.documentElement.clientHeight / group.targets.length}px`;
        target.label.style.pointerEvents = target.label.scrollHeight > target.label.clientHeight ? "auto" : "none";
      }
      const totalHeight = group.targets.reduce((sum, target) => sum + target.label.getBoundingClientRect().height, 0);
      let top = Math.max(0, Math.min(group.top, document.documentElement.clientHeight - totalHeight));
      for (const target of group.targets) {
        target.label.style.top = `${top}px`;
        top += target.label.getBoundingClientRect().height;
      }
    }
  }

  function scheduleOverlayPositionUpdate() {
    if (overlayPositionUpdateScheduled) return;
    overlayPositionUpdateScheduled = true;
    window.requestAnimationFrame(() => {
      overlayPositionUpdateScheduled = false;
      updateOverlayPositions();
    });
  }

  document.addEventListener("scroll", scheduleOverlayPositionUpdate, true);
  window.addEventListener("resize", scheduleOverlayPositionUpdate);

  function scheduleVirtualAxRefresh() {
    if (!virtualAxOverlays.length || window !== window.top) return;
    window.clearTimeout(virtualAxRefreshTimer);
    virtualAxRefreshTimer = window.setTimeout(() => {
      sendToBackground({
        type: "a11y-ax-scan",
        scanId: ++axScanId,
        checks: {
          extensionActive: state.extensionActive,
          overlaysVisible: state.overlaysVisible,
          headings: state.headings,
          buttons: state.buttons,
          links: state.links,
          image: state.image,
          list: state.list
        }
      });
    }, 120);
  }

  document.addEventListener("scroll", scheduleVirtualAxRefresh, true);
  window.addEventListener("resize", scheduleVirtualAxRefresh);

  function targetsForHoverEvent(event) {
    const targets = new Set();
    for (const node of event.composedPath()) {
      if (node instanceof Element) {
        overlayTargetsByHoverTarget.get(node)?.forEach((target) => targets.add(target));
      }
    }
    return targets;
  }

  function isWithinHoverTarget(node, hoverTarget) {
    for (let current = node; current; current = composedParent(current)) {
      if (current === hoverTarget) return true;
    }
    return false;
  }

  function overlayContainerFor(element) {
    for (let current = element; current; current = composedParent(current)) {
      if (current.nodeType !== Node.ELEMENT_NODE) continue;
      if (current.localName === "dialog" && current.open && current.matches(":modal")) return current;
      if (current.matches(":popover-open")) return current;
    }
    return document.documentElement;
  }

  function overlayContainerForBounds(bounds) {
    let container = document.documentElement;
    const centerX = bounds.left + bounds.width / 2;
    const centerY = bounds.top + bounds.height / 2;
    walk(document, (root) => {
      for (const dialog of root.querySelectorAll("dialog:modal")) {
        const rect = dialog.getBoundingClientRect();
        if (centerX >= rect.left && centerX <= rect.right && centerY >= rect.top && centerY <= rect.bottom) {
          container = dialog;
        }
      }
    });
    return container;
  }

  function isComposedDescendant(element, ancestor) {
    for (let current = element; current; current = composedParent(current)) {
      if (current === ancestor) return true;
    }
    return false;
  }

  function findActiveModalContext() {
    const dialogs = [];
    walk(document, (root) => {
      for (const dialog of root.querySelectorAll('[aria-modal="true"],dialog:modal')) {
        if (isVisible(dialog) && !isAriaHidden(dialog)) dialogs.push(dialog);
      }
    });
    const dialog = dialogs.at(-1);
    if (!dialog) return null;

    let stackAnchor = dialog;
    for (let current = dialog; current; current = composedParent(current)) {
      // composedParent() also returns ShadowRoot and Document nodes, which getComputedStyle() rejects.
      if (current.nodeType !== Node.ELEMENT_NODE) continue;
      const style = getComputedStyle(current);
      const zIndex = Number.parseInt(style.zIndex, 10);
      if (style.position !== "static" && Number.isFinite(zIndex)) {
        stackAnchor = current;
        break;
      }
    }
    const anchorZIndex = Number.parseInt(getComputedStyle(stackAnchor).zIndex, 10);
    return {
      dialog,
      backgroundZIndex: Number.isFinite(anchorZIndex) ? String(anchorZIndex - 1) : "0"
    };
  }

  function overlayZIndexFor(element) {
    if (!activeModalContext || isComposedDescendant(element, activeModalContext.dialog)) {
      return { highlight: "2147483646", label: "2147483647" };
    }
    return {
      highlight: activeModalContext.backgroundZIndex,
      label: activeModalContext.backgroundZIndex
    };
  }

  document.addEventListener("pointerover", (event) => {
    if (!state.showLabelsOnHover) return;
    targetsForHoverEvent(event).forEach((target) => target.showLabel());
  }, true);

  document.addEventListener("pointerout", (event) => {
    if (!state.showLabelsOnHover) return;
    targetsForHoverEvent(event).forEach((target) => {
      if (isWithinHoverTarget(event.relatedTarget, target.hoverTarget)) return;
      target.hideLabel();
    });
  }, true);

  // True when the element or any ancestor (through slots and shadow roots) uses clip / clip-path,
  // the usual "visually hidden" technique, which makes IntersectionObserver report zero area.
  // ---- Buttons and links: role, accessible name and state --------------------------------------

  function explicitRole(element) {
    return (element.getAttribute("role") || "").trim().toLowerCase().split(/\s+/)[0];
  }

  function nativeInteractiveRole(element) {
    const tag = element.localName;
    if (tag === "button") return "button";
    if ((tag === "a" || tag === "area") && element.hasAttribute("href")) return "link";
    if (tag === "input") {
      const type = (element.getAttribute("type") || "").toLowerCase();
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
    }
    return null;
  }

  // "button" | "link" | null. An explicit role overrides the native one (button role=tab is no button).
  function interactiveRole(element) {
    const explicit = explicitRole(element);
    if (explicit) return explicit === "button" || explicit === "link" ? explicit : null;
    return nativeInteractiveRole(element);
  }

  function isAriaInteractive(element) {
    const explicit = explicitRole(element);
    return (explicit !== "" && explicit !== nativeInteractiveRole(element)) || element.localName.includes("-");
  }

  // Children of a button/link are presentational; a host with role=button wrapping a native <button>
  // in its shadow root must be counted once.
  function hasInteractiveAncestor(element, role) {
    for (let current = composedParent(element); current; current = composedParent(current)) {
      if (current.nodeType === Node.ELEMENT_NODE && interactiveRole(current) === role) return true;
    }
    return false;
  }

  // Text of a node as assistive technology would flatten it, through slots and open shadow roots.
  function flatText(node, depth = 0) {
    if (depth > 15) return "";
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    if (node.getAttribute("aria-hidden") === "true" || node.hasAttribute("hidden")) return "";
    const tag = node.localName;
    if (tag === "style" || tag === "script" || tag === "template") return "";
    if (depth > 0 && getComputedStyle(node).display === "none") return "";
    const label = node.getAttribute("aria-label")?.trim();
    if (label && depth > 0) return ` ${label} `;
    if (tag === "img") return ` ${node.getAttribute("alt") || ""} `;
    if (tag === "svg") return ` ${node.querySelector(":scope > title")?.textContent || ""} `;
    let children = node.childNodes;
    if (node.shadowRoot) {
      children = node.shadowRoot.childNodes;
    } else if (tag === "slot") {
      const assigned = node.assignedNodes({ flatten: true });
      if (assigned.length) children = assigned;
    }
    let text = "";
    for (const child of children) text += flatText(child, depth + 1);
    return text;
  }

  function interactiveName(element) {
    const clean = (text) => text.replace(/\s+/g, " ").trim();
    const ids = element.getAttribute("aria-labelledby");
    if (ids) {
      const root = element.getRootNode();
      const text = clean(ids.split(/\s+/)
        .map((id) => root.querySelector?.(`#${CSS.escape(id)}`))
        .filter(Boolean)
        .map((node) => flatText(node))
        .join(" "));
      if (text) return text;
    }
    const ariaLabel = clean(element.getAttribute("aria-label") || "");
    if (ariaLabel) return ariaLabel;

    let name = "";
    if (element.localName === "input") {
      const type = (element.getAttribute("type") || "").toLowerCase();
      if (type === "image") {
        name = element.getAttribute("alt") || element.value || "Submit";
      } else {
        name = element.value || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
      }
    } else {
      if (element.labels?.length) name = clean([...element.labels].map((label) => flatText(label)).join(" "));
      if (!name) name = clean(flatText(element));
    }
    name = clean(name) || clean(element.getAttribute("title") || "");
    return name.length > 100 ? `${name.slice(0, 100)}…` : name;
  }

  function currentStates(element) {
    const current = element.getAttribute("aria-current");
    if (!current || current === "false") return [];
    return [current === "true" ? "current" : current === "page" ? "current page" : `current: ${current}`];
  }

  function interactiveStates(element) {
    const states = [];
    let disabled = element.getAttribute("aria-disabled") === "true";
    try { disabled = disabled || element.matches(":disabled"); } catch { /* not a form control */ }
    if (disabled) states.push("disabled");
    const expanded = element.getAttribute("aria-expanded");
    if (expanded === "true") states.push("expanded");
    else if (expanded === "false") states.push("collapsed");
    const pressed = element.getAttribute("aria-pressed");
    if (pressed === "true") states.push("pressed");
    else if (pressed === "mixed") states.push("mixed");
    else if (pressed === "false") states.push("not pressed");
    const popup = element.getAttribute("aria-haspopup");
    if (popup && popup !== "false") states.push(popup === "true" ? "has popup" : `has popup: ${popup}`);
    if (element.getAttribute("aria-checked") === "true") states.push("checked");
    if (element.getAttribute("aria-selected") === "true") states.push("selected");
    return [...states, ...currentStates(element)];
  }

  // Red cross shown before labels of elements in error, so errors don't rely on colour alone.
  const ERROR_MARK = "❌ ";

  // Same red error style as images without alt when the button or link has no accessible name.
  function interactiveStyle(role, name) {
    return name ? styles[role] : styles.image.missing;
  }

  function restyleOverlay(target, style) {
    target.highlight.style.border = style.outline;
    target.label.style.background = style.background;
    target.label.style.color = style.color || "black";
  }

  function interactiveLabel(element, role, name, states) {
    const roleLabel = `${isAriaInteractive(element) ? "ARIA " : ""}${role.toUpperCase()}`;
    const base = name ? `${roleLabel}: ${name}` : `${ERROR_MARK}${roleLabel}: NO ACCESSIBLE NAME`;
    return states.length ? `${base} · ${states.join(", ")}` : base;
  }

  function hasOwnClip(element) {
    for (let current = element; current; current = composedParent(current)) {
      if (current.nodeType !== Node.ELEMENT_NODE) continue;
      const style = getComputedStyle(current);
      if (style.clip !== "auto" || (style.clipPath !== "none" && style.clipPath !== "")) return true;
    }
    return false;
  }

  // Text for a heading when textContent is empty: aria-label(ledby), image alt, svg title, title.
  function headingFallbackName(element, root) {
    const named = accessibleName(element, root);
    if (named) return named;
    const parts = [];
    for (const child of element.querySelectorAll("[aria-label],img[alt],svg title,[title]")) {
      const value = child.getAttribute("aria-label") || child.getAttribute("alt")
        || child.getAttribute("title") || (child.localName === "title" ? child.textContent : "");
      if (value?.trim()) parts.push(value.trim());
    }
    return (parts.length ? parts.join(" ") : element.getAttribute("title") || "").replace(/\s+/g, " ").trim();
  }

  function addOverlay(element, text, style, labelPlacement = "outside-top-left") {
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const overlayZIndex = overlayZIndexFor(element);
    const highlight = document.createElement("div");
    highlight.setAttribute("data-a11y-extension-highlight-overlay", "true");
    Object.assign(highlight.style, {
      position: "fixed",
      top: `${rect.top}px`,
      left: `${rect.left}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      boxSizing: "border-box",
      border: style.outline,
      borderRadius: "0px",
      background: "transparent",
      zIndex: overlayZIndex.highlight,
      pointerEvents: "none",
      visibility: "hidden"
    });
    const overlayContainer = overlayContainerFor(element);
    overlayContainer.appendChild(highlight);

    const label = document.createElement("div");
    label.setAttribute(overlayAttribute, "true");
    label.textContent = text;
    Object.assign(label.style, {
      position: "fixed",
      top: `${rect.top}px`,
      left: `${rect.left}px`,
      background: style.background,
      color: style.color || "black",
      font: "bold 12px Arial, sans-serif",
      lineHeight: "16px",
      padding: "2px 5px",
      border: "1px solid #000",
      borderRadius: "4px",
      zIndex: overlayZIndex.label,
      pointerEvents: "none",
      boxSizing: "border-box",
      width: "max-content",
      maxWidth: "min(300px, 100vw)",
      whiteSpace: "normal",
      overflowWrap: "anywhere",
      overflowY: "auto",
      opacity: state.showLabelsOnHover ? "0" : "1",
      visibility: "hidden",
      transition: "opacity 0.12s ease, visibility 0.12s ease"
    });
    overlayContainer.appendChild(label);
    const target = {
      order: ++overlayOrder,
      element,
      highlight,
      label,
      hoverTarget: hoverTargetFor(element),
      labelPlacement,
      intersectionKnown: false,
      isIntersecting: false,
      inViewport: false,
      labelVisible: !state.showLabelsOnHover
    };
    let hoverTargets = overlayTargetsByHoverTarget.get(target.hoverTarget);
    if (!hoverTargets) {
      hoverTargets = new Set();
      overlayTargetsByHoverTarget.set(target.hoverTarget, hoverTargets);
    }
    hoverTargets.add(target);
    overlayTargets.set(highlight, target);
    liveHighlights.add(highlight);
    overlayTargetsByElement.set(element, target);
    target.visibilityObserver = new IntersectionObserver(([entry]) => {
      if (!element.isConnected) return;
      target.intersectionKnown = true;
      // "Visually hidden" (screen-reader-only) elements use clip / clip-path, which makes Chrome
      // report a zero-area intersection even though they are on screen. Keep those highlighted.
      target.isIntersecting = entry.isIntersecting
        && ((entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0)
          || hasOwnClip(element));
      positionOverlay(highlight, target, element.getBoundingClientRect());
      scheduleOverlayPositionUpdate();
    });
    target.visibilityObserver.observe(element);
    positionOverlay(highlight, target, rect);

    const showLabel = () => {
      if (!state.showLabelsOnHover) return;
      window.clearTimeout(target.hideLabelTimer);
      target.hideLabelTimer = null;
      target.labelVisible = true;
      label.style.opacity = "1";
      label.style.visibility = target.inViewport ? "visible" : "hidden";
      scheduleOverlayPositionUpdate();
    };
    const hideLabel = () => {
      if (!state.showLabelsOnHover) return;
      window.clearTimeout(target.hideLabelTimer);
      target.hideLabelTimer = window.setTimeout(() => {
        target.labelVisible = false;
        label.style.opacity = "0";
        label.style.visibility = "hidden";
      }, 300);
    };
    target.showLabel = showLabel;
    target.hideLabel = hideLabel;
    target.hoverTarget.addEventListener("focusin", showLabel);
    target.hoverTarget.addEventListener("focusout", hideLabel);
    target.hoverTarget.addEventListener("transitionend", scheduleOverlayPositionUpdate);
    highlight.addEventListener("pointerenter", showLabel);
    highlight.addEventListener("pointerleave", hideLabel);
    label.addEventListener("pointerenter", showLabel);
    label.addEventListener("pointerleave", hideLabel);
  }

  function accessibleName(element, root) {
    const label = element.getAttribute("aria-label");
    if (label?.trim()) return label.trim();
    const ids = element.getAttribute("aria-labelledby");
    if (!ids) return "";
    return ids.split(/\s+/)
      .map((id) => root.querySelector(`#${CSS.escape(id)}`)?.textContent.trim() || "")
      .filter(Boolean)
      .join(" ");
  }

  function applyAxSemantics(items) {
    const itemsByMarker = new Map(items.map((item) => [item.marker, item]));
    const axCounts = { headings: 0, buttons: 0, links: 0, informative: 0, decorative: 0, missing: 0, unordered: 0, ordered: 0 };
    removeVirtualAxOverlays();

    walk(document, (root) => {
      for (const element of root.querySelectorAll("[data-qac-ax-marker]")) {
        const marker = element.getAttribute("data-qac-ax-marker");
        const item = itemsByMarker.get(marker);
        element.removeAttribute("data-qac-ax-marker");
        if (!item || !isVisible(element) || isAriaHidden(element)) continue;

        const labelName = item.name.trim();
        if (item.role === "heading") {
          const isNativeHeading = /^h[1-6]$/.test(element.localName);
          const level = Math.min(6, Math.max(1, Number(item.level) || (isNativeHeading ? Number(element.localName.slice(1)) : 2)));
          const headingLabel = isNativeHeading ? element.localName.toUpperCase() : `ARIA H${level}`;
          const text = labelName ? `${headingLabel}: ${labelName}` : headingLabel;
          const isAuditedHeading = element.matches("h1,h2,h3,h4,h5,h6,[role='heading'][aria-level]");
          const existingTarget = overlayTargetsByElement.get(element);
          if (existingTarget) {
            existingTarget.label.textContent = text;
            scheduleOverlayPositionUpdate();
          } else if (state.headings) {
            addOverlay(element, text, styles.heading.levels[level] || styles.heading.fallback);
          }
          if (!isAuditedHeading) axCounts.headings += 1;
        } else if (item.role === "button" || item.role === "link") {
          // Custom elements: the computed name and state come from Chrome's accessibility tree.
          const key = item.role === "button" ? "buttons" : "links";
          const text = interactiveLabel(element, item.role, labelName, [...(item.states || []), ...currentStates(element)]);
          const existingTarget = overlayTargetsByElement.get(element);
          const style = interactiveStyle(item.role, labelName);
          if (existingTarget) {
            existingTarget.label.textContent = text;
            restyleOverlay(existingTarget, style);
            scheduleOverlayPositionUpdate();
          } else if (!hasInteractiveAncestor(element, item.role)) {
            if (interactiveRole(element) !== item.role) axCounts[key] += 1;
            if (state[key]) addOverlay(element, text, style);
          }
        } else if (item.role === "img") {
          if (element.matches('[role="img"]:not(img):not(svg)')) continue;
          const category = labelName ? "informative" : "missing";
          axCounts[category] += 1;
          if (state.image[category]) {
            const text = labelName ? `ROLE=IMG NAME: "${labelName}"` : `${ERROR_MARK}ROLE=IMG NO ACCESSIBLE NAME`;
            addOverlay(element, text, labelName ? styles.image.role : styles.image.missing);
          }
        } else if (item.role === "list") {
          if (element.matches("ul,ol,[role='list']")) continue;
          noteAxListRole(element, "list");
          if (lastListProblems.has(element)) continue;
          const category = element.localName === "ol" ? "ordered" : "unordered";
          axCounts[category] += 1;
          if (state.list[category] && !overlayTargetsByElement.has(element)) {
            addOverlay(element, category === "ordered" ? "Ordered list" : "Unordered list", styles.list[category]);
          }
        } else if (item.role === "listitem") {
          if (element.matches("li,[role='listitem']") && listTypeForItem(element)) continue;
          noteAxListRole(element, "listitem");
          if (lastListProblems.has(element)) continue;
          const listType = listTypeForItem(element) || "unordered";
          if (state.list[listType] && !overlayTargetsByElement.has(element)) {
            addOverlay(element, "List item", styles.list.item, "inside-top-right");
          }
        }
      }
    });

    for (const item of items) {
      if (item.role === "heading" && !item.marker && item.bounds) {
        axCounts.headings += 1;
        addVirtualAxHeading(item);
      }
    }

    lastCounts.headings = Math.max(0, lastCounts.headings - lastAxCounts.headings) + axCounts.headings;
    lastCounts.buttons = Math.max(0, lastCounts.buttons - lastAxCounts.buttons) + axCounts.buttons;
    lastCounts.links = Math.max(0, lastCounts.links - lastAxCounts.links) + axCounts.links;
    lastCounts["image.informative"] = Math.max(0, lastCounts["image.informative"] - lastAxCounts.informative) + axCounts.informative;
    lastCounts["image.decorative"] = Math.max(0, lastCounts["image.decorative"] - lastAxCounts.decorative) + axCounts.decorative;
    lastCounts["image.missing"] = Math.max(0, lastCounts["image.missing"] - lastAxCounts.missing) + axCounts.missing;
    lastCounts["list.unordered"] = Math.max(0, lastCounts["list.unordered"] - lastAxCounts.unordered) + axCounts.unordered;
    lastCounts["list.ordered"] = Math.max(0, lastCounts["list.ordered"] - lastAxCounts.ordered) + axCounts.ordered;
    lastAxCounts = axCounts;
    sendToBackground({ type: "a11y-counts", counts: lastCounts });
    if (axListRolesChanged) {
      axListRolesChanged = false;
      scheduleListRevalidation();
    }
  }

  function addVirtualAxHeading(item) {
    const { left, top, width, height } = item.bounds;
    if (!width || !height || left >= window.innerWidth || top >= window.innerHeight || left + width <= 0 || top + height <= 0) return;

    const level = Math.min(6, Math.max(1, Number(item.level) || 2));
    const localName = (item.localName || "").toLowerCase();
    const headingLabel = /^h[1-6]$/.test(localName) ? localName.toUpperCase() : `ARIA H${level}`;
    const labelText = item.name ? `${headingLabel}: ${item.name}` : headingLabel;
    const style = styles.heading.levels[level] || styles.heading.fallback;
    const modalRect = activeModalContext?.dialog.getBoundingClientRect();
    const centerX = left + width / 2;
    const centerY = top + height / 2;
    const insideModal = modalRect && centerX >= modalRect.left && centerX <= modalRect.right
      && centerY >= modalRect.top && centerY <= modalRect.bottom;
    const overlayZIndex = !activeModalContext || insideModal
      ? { highlight: "2147483646", label: "2147483647" }
      : { highlight: activeModalContext.backgroundZIndex, label: activeModalContext.backgroundZIndex };
    const highlight = document.createElement("div");
    highlight.setAttribute("data-a11y-extension-highlight-overlay", "true");
    Object.assign(highlight.style, {
      position: "fixed",
      top: `${top}px`,
      left: `${left}px`,
      width: `${width}px`,
      height: `${height}px`,
      boxSizing: "border-box",
      border: style.outline,
      pointerEvents: "none",
      zIndex: overlayZIndex.highlight
    });

    const label = document.createElement("div");
    label.setAttribute(overlayAttribute, "true");
    label.textContent = labelText;
    Object.assign(label.style, {
      position: "fixed",
      top: "0px",
      left: "0px",
      width: "max-content",
      boxSizing: "border-box",
      maxWidth: "min(300px, 100vw)",
      maxHeight: "100vh",
      overflowY: "auto",
      padding: "2px 5px",
      border: "1px solid #000",
      background: style.background,
      color: style.color || "black",
      font: "bold 12px Arial, sans-serif",
      lineHeight: "16px",
      overflowWrap: "anywhere",
      pointerEvents: "none",
      zIndex: overlayZIndex.label,
      opacity: state.showLabelsOnHover ? "0" : "1",
      visibility: state.showLabelsOnHover ? "hidden" : "visible"
    });
    overlayContainerForBounds(item.bounds).append(highlight, label);
    const labelRect = label.getBoundingClientRect();
    label.style.pointerEvents = label.scrollHeight > label.clientHeight ? "auto" : "none";
    const preferredTop = top >= labelRect.height ? top - labelRect.height : top + height;
    label.style.left = `${Math.max(0, Math.min(left, document.documentElement.clientWidth - labelRect.width))}px`;
    label.style.top = `${Math.max(0, Math.min(preferredTop, document.documentElement.clientHeight - labelRect.height))}px`;

    const pointerHandler = (event) => {
      if (!state.showLabelsOnHover) return;
      const isOverHeading = (event.clientX >= left && event.clientX <= left + width
        && event.clientY >= top && event.clientY <= top + height) || label.contains(event.target);
      label.style.opacity = isOverHeading ? "1" : "0";
      label.style.visibility = isOverHeading ? "visible" : "hidden";
    };
    document.addEventListener("pointermove", pointerHandler, true);
    virtualAxOverlays.push({ highlight, label, pointerHandler });
  }

  function removeVirtualAxOverlays() {
    for (const overlay of virtualAxOverlays) {
      overlay.highlight.remove();
      overlay.label.remove();
      document.removeEventListener("pointermove", overlay.pointerHandler, true);
    }
    virtualAxOverlays.length = 0;
  }

  function hoverTargetFor(element) {
    let pointerTarget = null;
    for (let current = element; current; current = composedParent(current)) {
      if (current.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = current.tagName.toLowerCase();
      const parent = composedParent(current);
      const hasPointerCursor = getComputedStyle(current).cursor === "pointer";
      const parentHasPointerCursor = parent?.nodeType === Node.ELEMENT_NODE
        && getComputedStyle(parent).cursor === "pointer";
      if (hasPointerCursor && !parentHasPointerCursor) pointerTarget = current;
      if (
        tag === "button"
        || (tag === "a" && current.hasAttribute("href"))
        || current.hasAttribute("href")
        || ["button", "link", "listitem"].includes(current.getAttribute("role"))
      ) {
        return current;
      }
    }
    return pointerTarget || element;
  }

  function listTypeForItem(element) {
    for (let current = composedParent(element); current; current = composedParent(current)) {
      if (current.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = current.tagName.toLowerCase();
      if (tag === "ol") return "ordered";
      if (tag === "ul" || current.getAttribute("role") === "list") return "unordered";
    }
    return element.getAttribute("role") === "listitem" ? "unordered" : null;
  }

  function walk(root, callback) {
    callback(root);
    for (const host of root.querySelectorAll("*")) {
      if (host.shadowRoot) walk(host.shadowRoot, callback);
    }
  }

  const observedRoots = new WeakSet();
  let auditRefreshScheduled = false;
  const pageMutationObserver = new MutationObserver((mutations) => {
    let shouldRefresh = false;
    for (const mutation of mutations) {
      if (isInsideExtensionOverlay(mutation.target)) continue;
      if (mutation.type === "characterData") {
        // Live regions (e.g. toasts) rewrite heading text in place; refresh only for heading text.
        const selector = state.buttons || state.links
          ? "h1,h2,h3,h4,h5,h6,[role='heading'],button,a[href],[role='button'],[role='link']"
          : "h1,h2,h3,h4,h5,h6,[role='heading']";
        if (!mutation.target.parentElement?.closest(selector)) continue;
        shouldRefresh = true;
      } else if (mutation.type === "childList") {
        const addedNodes = [...mutation.addedNodes].filter((node) => !isExtensionOverlay(node));
        const removedNodes = [...mutation.removedNodes].filter((node) => !isExtensionOverlay(node));
        if (!addedNodes.length && !removedNodes.length) continue;
        addedNodes.forEach(observeOpenShadowRoots);
        shouldRefresh = true;
      } else {
        if (mutation.attributeName === "class") {
          const className = typeof mutation.target.className === "string" ? mutation.target.className : "";
          if (!/dialog|modal|backdrop/i.test(className) && mutation.target.getAttribute("aria-modal") !== "true") continue;
        } else if (/^(href|disabled|aria-(disabled|expanded|pressed|haspopup|current|checked|selected))$/.test(mutation.attributeName)
          && !state.buttons && !state.links) {
          continue; // only buttons and links show these states
        }
        shouldRefresh = true;
      }
    }

    const hasChecks = state.headings || state.buttons || state.links || Object.values(state.image).some(Boolean)
      || Object.values(state.list).some(Boolean);
    if (!shouldRefresh || !hasChecks || !state.extensionActive || !state.overlaysVisible || auditRefreshScheduled) return;
    auditRefreshScheduled = true;
    window.requestAnimationFrame(() => {
      auditRefreshScheduled = false;
      render();
    });
  });

  function isExtensionOverlay(node) {
    return node.nodeType === Node.ELEMENT_NODE && (
      node.hasAttribute("data-a11y-extension-overlay-layer") || node.hasAttribute(overlayAttribute)
      || node.hasAttribute("data-a11y-extension-highlight-overlay")
    );
  }

  function isInsideExtensionOverlay(node) {
    for (let current = node; current; current = current.parentNode || current.host) {
      if (isExtensionOverlay(current)) return true;
    }
    return false;
  }

  function observeOpenShadowRoots(node) {
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_NODE && !(node instanceof ShadowRoot)) return;
    if (node instanceof Element && node.shadowRoot) observeRoot(node.shadowRoot);
    const root = node instanceof ShadowRoot || node.nodeType === Node.DOCUMENT_NODE ? node : null;
    if (root) observeRoot(root);
    if (node.querySelectorAll) {
      for (const host of node.querySelectorAll("*")) {
        if (host.shadowRoot) observeRoot(host.shadowRoot);
      }
    }
  }

  function observeRoot(root) {
    if (observedRoots.has(root)) return;
    observedRoots.add(root);
    pageMutationObserver.observe(root, {
      attributes: true,
      attributeFilter: ["hidden", "open", "aria-hidden", "aria-label", "aria-labelledby", "aria-level", "aria-modal", "role", "alt", "class",
        "href", "disabled", "aria-disabled", "aria-expanded", "aria-pressed", "aria-haspopup", "aria-current", "aria-checked", "aria-selected"],
      childList: true,
      characterData: true,
      subtree: true
    });
    for (const host of root.querySelectorAll("*")) {
      if (host.shadowRoot) observeRoot(host.shadowRoot);
    }
  }

  observeOpenShadowRoots(document);

  function auditHeadings() {
    let count = 0;
    walk(document, (root) => {
      for (const element of root.querySelectorAll("h1,h2,h3,h4,h5,h6,[role='heading'][aria-level]")) {
        if (!isVisible(element) || isAriaHidden(element)) continue;
        const tag = element.tagName.toLowerCase();
        const isNativeHeading = /^h[1-6]$/.test(tag);
        const level = isNativeHeading ? Number(tag.slice(1)) : Number(element.getAttribute("aria-level"));
        const headingLabel = isNativeHeading ? tag.toUpperCase() : `ARIA H${element.getAttribute("aria-level")}`;
        let headingText = element.textContent.replace(/\s+/g, " ").trim();
        if (!headingText) {
          try {
            headingText = headingFallbackName(element, root);
          } catch (error) {
            console.warn("[a11y extension] could not read heading name", error, element);
          }
        }
        const text = headingText ? `${headingLabel}: ${headingText}` : headingLabel;
        const style = styles.heading.levels[level] || styles.heading.fallback;
        if (state.headings) {
          try {
            addOverlay(element, text, style);
          } catch (error) {
            console.warn("[a11y extension] could not highlight heading", error, element);
          }
        }
        count += 1;
      }
    });
    return count;
  }

  function auditInteractive() {
    const counts = { buttons: 0, links: 0 };
    walk(document, (root) => {
      for (const element of root.querySelectorAll("button,input,a[href],area[href],[role]")) {
        const role = interactiveRole(element);
        if (!role) continue;
        if (!isVisible(element) || isAriaHidden(element) || hasInteractiveAncestor(element, role)) continue;
        const key = role === "button" ? "buttons" : "links";
        counts[key] += 1;
        if (!state[key]) continue;
        try {
          const name = interactiveName(element);
          const text = interactiveLabel(element, role, name, interactiveStates(element));
          addOverlay(element, text, interactiveStyle(role, name));
        } catch (error) {
          console.warn("[a11y extension] could not highlight", role, error, element);
        }
      }
    });
    return counts;
  }

  function auditImages() {
    const count = { informative: 0, decorative: 0, missing: 0 };
    walk(document, (root) => {
      for (const image of root.querySelectorAll("img,svg")) {
        if (!isVisible(image)) continue;
        if (isAriaHidden(image)) {
          count.decorative += 1;
          if (state.image.decorative) addOverlay(image, 'DECORATIVE (aria-hidden="true")', styles.image.empty);
          continue;
        }
        if (image.tagName.toLowerCase() === "svg") {
          const name = accessibleName(image, root);
          if (name) {
            count.informative += 1;
            if (state.image.informative) {
            addOverlay(image, `SVG NAME: "${name}"`, styles.image.filled);
            }
          } else {
            count.missing += 1;
            if (state.image.missing) addOverlay(image, `${ERROR_MARK}SVG NO ACCESSIBLE NAME`, styles.image.missing);
          }
          continue;
        }
        const hasAlt = image.hasAttribute("alt");
        const alt = image.getAttribute("alt") || "";
        if (hasAlt && !alt.trim()) {
          count.decorative += 1;
          if (state.image.decorative) addOverlay(image, 'ALT EMPTY ("")', styles.image.empty);
        } else if (!hasAlt) {
          count.missing += 1;
          if (state.image.missing) addOverlay(image, `${ERROR_MARK}NO ALT`, styles.image.missing);
        } else {
          count.informative += 1;
          if (state.image.informative) addOverlay(image, `ALT: ${alt}`, styles.image.filled);
        }
      }
      for (const element of root.querySelectorAll('[role="img"]:not(img):not(svg)')) {
        if (!isVisible(element)) continue;
        if (isAriaHidden(element)) {
          count.decorative += 1;
          if (state.image.decorative) addOverlay(element, 'DECORATIVE (aria-hidden="true")', styles.image.empty);
          continue;
        }
        const name = accessibleName(element, root);
        if (name) {
          count.informative += 1;
          if (state.image.informative) addOverlay(element, `ROLE=IMG NAME: "${name}"`, styles.image.role);
        } else {
          count.missing += 1;
          if (state.image.missing) addOverlay(element, `${ERROR_MARK}ROLE=IMG NO ACCESSIBLE NAME`, styles.image.missing);
        }
      }
    });
    return count;
  }

  // ---- List semantics validation (strict HTML rules) ---------------------------------------------
  // Errors: list without items, item without a list parent, item not a direct child of ul/ol/menu,
  // item inside item without a nested list, list directly inside a list, and any other element
  // placed directly inside a native ul/ol/menu.

  const NATIVE_LIST_TAGS = new Set(["ul", "ol", "menu"]);

  function isNativeMenu(element) {
    return element.localName === "menu" && !explicitRole(element);
  }

  // Closest element ancestor in the composed tree, looking through <slot> elements.
  function flatParentElement(element) {
    let parent = composedParent(element);
    while (parent && (parent.nodeType !== Node.ELEMENT_NODE || parent.localName === "slot")) {
      parent = composedParent(parent);
    }
    return parent;
  }

  // "list" | "listitem" | null, after applying role overrides (ul role=none, li role=tab, ...).
  function listRole(element) {
    const explicit = explicitRole(element);
    if (explicit) return explicit === "list" || explicit === "listitem" ? explicit : null;
    const axRole = axListRoles.get(element);
    if (axRole) return axRole;
    const tag = element.localName;
    if (NATIVE_LIST_TAGS.has(tag)) return "list";
    if (tag === "li") {
      // An li inside a ul/ol whose list role was removed or replaced is not a list item either.
      const parent = flatParentElement(element);
      if (parent && NATIVE_LIST_TAGS.has(parent.localName) && explicitRole(parent) && explicitRole(parent) !== "list") {
        return null;
      }
      return "listitem";
    }
    return null;
  }

  function nearestListOrItem(element) {
    for (let current = flatParentElement(element); current; current = flatParentElement(current)) {
      if (listRole(current)) return current;
    }
    return null;
  }

  // Elements that may sit between an ARIA list and its items without breaking ownership.
  function isNeutralWrapper(element) {
    const explicit = explicitRole(element);
    if (explicit) return explicit === "none" || explicit === "presentation" || explicit === "generic";
    return element.localName === "div" || element.localName === "span" || element.localName.includes("-");
  }

  function directChildren(list) {
    const children = [];
    for (const child of list.children) {
      if (child.localName === "slot") children.push(...child.assignedElements({ flatten: true }));
      else children.push(child);
    }
    return children;
  }

  // Map of element -> { base, reasons[] } for everything with incorrect list semantics.
  function collectListProblems() {
    const problems = new Map();
    const add = (element, base, reason) => {
      const entry = problems.get(element) || { base, reasons: [] };
      if (!entry.reasons.includes(reason)) entry.reasons.push(reason);
      problems.set(element, entry);
    };

    const lists = [];
    const menus = []; // valid parents for li, content checked, but not reported as lists themselves
    const items = [];
    walk(document, (root) => {
      for (const element of root.querySelectorAll("ul,ol,menu,li,[role]")) {
        const role = listRole(element);
        if (!role || !isVisible(element) || isAriaHidden(element)) continue;
        if (isNativeMenu(element)) menus.push(element);
        else (role === "list" ? lists : items).push(element);
      }
    });
    // Custom elements that expose list semantics only through the accessibility tree.
    for (const [element, role] of axListRoles) {
      if (!element.isConnected) {
        axListRoles.delete(element);
        continue;
      }
      if (element.matches("ul,ol,menu,li,[role]") || !isVisible(element) || isAriaHidden(element)) continue;
      (role === "list" ? lists : items).push(element);
    }

    const ownedItems = new Map();
    for (const item of items) {
      const owner = nearestListOrItem(item);
      let reason = null;
      if (!owner) {
        reason = "no list parent";
      } else if (listRole(owner) === "listitem") {
        reason = "inside another list item without a nested list";
      } else {
        ownedItems.set(owner, (ownedItems.get(owner) || 0) + 1);
        // A native li must sit directly in ul/ol/menu. Inside a custom-element list (role set through
        // ElementInternals) the accessibility tree decides, so wrappers there follow the ARIA rules.
        if (item.localName === "li" && !explicitRole(item) && !owner.localName.includes("-")) {
          if (flatParentElement(item) !== owner || !NATIVE_LIST_TAGS.has(owner.localName)) {
            reason = "must be a direct child of ul, ol or menu";
          }
        } else {
          for (let current = flatParentElement(item); current && current !== owner; current = flatParentElement(current)) {
            if (!isNeutralWrapper(current)) {
              reason = "no list parent";
              break;
            }
          }
        }
      }
      if (reason) add(item, "List item", reason);
    }

    for (const list of lists) {
      const base = list.localName === "ol" ? "Ordered list" : "Unordered list";
      const owner = nearestListOrItem(list);
      if (owner && listRole(owner) === "list") {
        add(list, base, "directly inside another list (must be inside a list item)");
      }
      if (!ownedItems.get(list)) add(list, base, "no list items");
    }

    // Native lists normally permit only li (plus script and template) directly.
    for (const list of [...lists, ...menus]) {
      if (!NATIVE_LIST_TAGS.has(list.localName)) continue;
      const listBase = list.localName === "ol" ? "Ordered list" : "Unordered list";
      const reportList = !isNativeMenu(list); // a menu is accepted as a parent but never reported itself
      for (const child of directChildren(list)) {
        if (child.localName === "li" || child.localName === "script" || child.localName === "template") continue;
        if (list.localName === "ul" && explicitRole(list) === "list" && explicitRole(child) === "listitem") continue;
        // A custom element that the accessibility tree reports as a list item (ElementInternals) is valid here.
        if (axListRoles.get(child) === "listitem") continue;
        if (!isVisible(child) || isAriaHidden(child)) continue;
        if (listRole(child) === "list" && !isNativeMenu(child)) {
          // A nested list reports itself; the parent list is wrong as well.
          if (reportList) add(list, listBase, `contains a nested <${child.localName}> directly, it must be inside a list item`);
          continue;
        }
        add(child, `<${child.localName}>`, `directly inside <${list.localName}>, only <li> is allowed`);
        if (reportList) add(list, listBase, `contains <${child.localName}> directly, only <li> is allowed`);
      }
    }
    return problems;
  }

  function auditLists() {
    const count = { unordered: 0, ordered: 0, errors: 0 };
    let problems = new Map();
    try {
      problems = collectListProblems();
    } catch (error) {
      console.warn("[a11y extension] could not validate list semantics", error);
    }
    count.errors = problems.size;
    lastListProblems = problems;
    const emitted = new Set();

    // One red overlay per element with incorrect semantics, replacing its normal list overlay.
    const showError = (element, placement) => {
      const entry = problems.get(element);
      if (!entry || !state.list.errors) return false;
      if (!emitted.has(element)) {
        emitted.add(element);
        addOverlay(element, `${ERROR_MARK}${entry.base}: ${entry.reasons.join("; ")}`, styles.image.missing, placement);
      }
      return true;
    };

    // An element with incorrect semantics belongs to the "Incorrect semantics" check only: it is
    // neither counted nor highlighted as an ordered/unordered list or list item.
    walk(document, (root) => {
      for (const element of root.querySelectorAll("ul,[role='list']")) {
        if (!isVisible(element) || isAriaHidden(element)) continue;
        if (problems.has(element)) {
          showError(element);
          continue;
        }
        count.unordered += 1;
        if (state.list.unordered) addOverlay(element, "Unordered list", styles.list.unordered);
      }
      for (const element of root.querySelectorAll("ol")) {
        if (!isVisible(element) || isAriaHidden(element)) continue;
        if (problems.has(element)) {
          showError(element);
          continue;
        }
        count.ordered += 1;
        if (state.list.ordered) addOverlay(element, "Ordered list", styles.list.ordered);
      }
      for (const element of root.querySelectorAll("li,[role='listitem']")) {
        if (!isVisible(element) || isAriaHidden(element)) continue;
        if (problems.has(element)) {
          showError(element, "inside-top-right");
          continue;
        }
        const listType = listTypeForItem(element);
        if (listType && state.list[listType]) {
          addOverlay(element, "List item", styles.list.item, "inside-top-right");
        }
      }
    });
    // Remaining offenders: menus, other elements placed directly inside a list, items without a list.
    for (const element of problems.keys()) showError(element);
    return count;
  }

  function render() {
    removeOverlays();
    activeModalContext = findActiveModalContext();
    lastAxCounts = { headings: 0, buttons: 0, links: 0, informative: 0, decorative: 0, missing: 0, unordered: 0, ordered: 0 };
    walk(document, (root) => {
      root.querySelectorAll("[data-a11y-extension-outline]").forEach((element) => {
        element.style.removeProperty("outline");
        element.style.removeProperty("box-shadow");
        element.style.removeProperty("outline-offset");
        element.removeAttribute("data-a11y-extension-outline");
      });
    });
    const interactiveCounts = auditInteractive();
    const counts = {
      headings: auditHeadings(),
      buttons: interactiveCounts.buttons,
      links: interactiveCounts.links,
      "image.informative": 0,
      "image.decorative": 0,
      "image.missing": 0,
      "list.unordered": 0,
      "list.ordered": 0,
      "list.errors": 0
    };
    const imageCounts = auditImages();
    counts["image.informative"] = imageCounts.informative;
    counts["image.decorative"] = imageCounts.decorative;
    counts["image.missing"] = imageCounts.missing;
    const listCounts = auditLists();
    counts["list.unordered"] = listCounts.unordered;
    counts["list.ordered"] = listCounts.ordered;
    counts["list.errors"] = listCounts.errors;
    if (!state.extensionActive || !state.overlaysVisible) {
      removeOverlays();
      walk(document, (root) => {
        root.querySelectorAll("[data-a11y-extension-outline]").forEach((element) => {
          element.style.removeProperty("outline");
          element.style.removeProperty("box-shadow");
          element.style.removeProperty("outline-offset");
          element.removeAttribute("data-a11y-extension-outline");
        });
      });
    }
    sendToBackground({ type: "a11y-counts", counts });
    lastCounts = counts;
    if (window === window.top) {
      sendToBackground({
        type: "a11y-ax-scan",
        scanId: ++axScanId,
        checks: {
          extensionActive: state.extensionActive,
          overlaysVisible: state.overlaysVisible,
          headings: state.headings,
          buttons: state.buttons,
          links: state.links,
          image: state.image,
          list: state.list
        }
      });
    }
  }

  function removeOverlays() {
    removeVirtualAxOverlays();
    walk(document, (root) => {
      root.querySelectorAll("[data-a11y-extension-highlight-overlay]").forEach((highlight) => {
        const target = overlayTargets.get(highlight);
        if (target) {
          window.clearTimeout(target.hideLabelTimer);
          overlayTargetsByHoverTarget.get(target.hoverTarget)?.delete(target);
          overlayTargetsByElement.delete(target.element);
          target.visibilityObserver.disconnect();
          target.label.remove();
        }
        highlight.remove();
      });
    });
    walk(document, (root) => {
      root.querySelectorAll(`[${overlayAttribute}]`).forEach((overlay) => overlay.remove());
    });
  }

  let lastCounts = {
    headings: 0,
    buttons: 0,
    links: 0,
    "image.informative": 0,
    "image.decorative": 0,
    "image.missing": 0,
    "list.unordered": 0,
    "list.ordered": 0,
    "list.errors": 0
  };
  let lastAxCounts = { headings: 0, buttons: 0, links: 0, informative: 0, decorative: 0, missing: 0, unordered: 0, ordered: 0 };

  function toggleCheck(message) {
    if (message?.type !== "a11y-check-toggle" || typeof message.check !== "string") return;
    if (message.check.startsWith("image.")) {
      const category = message.check.slice("image.".length);
      if (!(category in state.image)) return;
      state.image[category] = message.enabled === true;
    } else if (message.check.startsWith("list.")) {
      const category = message.check.slice("list.".length);
      if (!(category in state.list)) return;
      state.list[category] = message.enabled === true;
    } else if (message.check in state) {
      state[message.check] = message.enabled === true;
    } else {
      return;
    }

    render();
  }

  function applyOperationalState(message) {
    if (typeof message.extensionActive === "boolean") state.extensionActive = message.extensionActive;
    if (typeof message.overlaysVisible === "boolean") state.overlaysVisible = message.overlaysVisible;
    if (typeof message.showLabelsOnHover === "boolean") state.showLabelsOnHover = message.showLabelsOnHover;
    render();
  }

  function forwardToChildFrames(message) {
    for (let index = 0; index < window.frames.length; index += 1) {
      window.frames[index].postMessage(message, "*");
    }
  }

  window.addEventListener("a11y-extension-toggle", (event) => {
    toggleCheck({
      type: "a11y-check-toggle",
      check: event.detail?.check,
      enabled: event.detail?.enabled
    });
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "a11y-ax-semantics") {
      applyAxSemantics(message.items || []);
      return;
    }
    if (message?.type === "a11y-operational-state") {
      applyOperationalState(message);
      forwardToChildFrames(message);
      return;
    }
    if (message?.type === "a11y-toggle-overlay-visibility") {
      state.overlaysVisible = !state.overlaysVisible;
      render();
      forwardToChildFrames({
        type: "a11y-operational-state",
        extensionActive: state.extensionActive,
        overlaysVisible: state.overlaysVisible
      });
      return;
    }
    toggleCheck(message);
    forwardToChildFrames({
      type: "a11y-extension-toggle",
      check: message?.check,
      enabled: message?.enabled
    });
  });
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "a11y-check-state") return;
    sendResponse({
      headings: state.headings,
      buttons: state.buttons,
      links: state.links,
      lists: state.list.unordered || state.list.ordered || state.list.errors,
      "list.unordered": state.list.unordered,
      "list.ordered": state.list.ordered,
      "list.errors": state.list.errors,
      "image.informative": state.image.informative,
      "image.decorative": state.image.decorative,
      "image.missing": state.image.missing
    });
  });
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "a11y-get-frame-counts") return;
    sendResponse(lastCounts);
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    if (event.data?.type === "a11y-extension-toggle") {
      toggleCheck({
        type: "a11y-check-toggle",
        check: event.data.check,
        enabled: event.data.enabled
      });
      forwardToChildFrames(event.data);
    }
    if (event.data?.type === "a11y-operational-state") {
      applyOperationalState(event.data);
      forwardToChildFrames(event.data);
    }
  });

  render();
})();
