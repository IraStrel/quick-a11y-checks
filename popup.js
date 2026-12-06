const checks = [...document.querySelectorAll("[data-check]")];
const imageMain = document.querySelector("[data-image-main]");
const imageChecks = checks.filter((input) => input.dataset.check.startsWith("image."));
const listMain = document.querySelector("[data-list-main]");
const listChecks = checks.filter((input) => input.dataset.check.startsWith("list."));
const status = document.querySelector("#status");
const activityToggle = document.querySelector("#activity-toggle");
const activityLabel = document.querySelector("#activity-label");
const overlayStatus = document.querySelector("#overlay-status");
const hoverLabelsSwitch = document.querySelector("#show-labels-on-hover");
// The HTML holds a fallback; the real version always comes from the manifest.
try {
  document.querySelector("#footer-version").textContent = `v${chrome.runtime.getManifest().version}`;
} catch {
  // Not running as an extension (for example a static preview): keep the fallback text.
}
const knownCounts = new Set();
let extensionActive = true;
let overlaysVisible = true;
let showLabelsOnHover = false;
let unsupported = false;

function isUnsupportedUrl(url = "") {
  return !url ||
    /^(chrome|edge):\/\//.test(url) ||
    url === "about:blank" ||
    url.startsWith("https://chrome.google.com/webstore") ||
    url.startsWith("https://chromewebstore.google.com");
}

function selectedFilters() {
  return checks
    .filter((input) => input.checked && !input.dataset.imageMain && !input.dataset.listMain)
    .map((input) => input.dataset.check);
}

async function saveState() {
  await chrome.storage.local.set({
    extensionActive,
    overlaysVisible,
    showLabelsOnHover,
    selectedFilters: selectedFilters()
  });
}

function updateFooterStatus() {
  const overlaysActive = extensionActive && overlaysVisible && !unsupported &&
    (checks.some((input) => input.checked) || window.internalsAudit.hasActiveOverlays());
  overlayStatus.classList.toggle("active", overlaysActive);
  overlayStatus.classList.toggle("paused", !overlaysActive);
  status.textContent = unsupported
    ? "Unsupported page"
    : window.internalsAudit.getError() ||
      (!extensionActive
        ? "Audit paused"
        : overlaysActive
          ? "Highlight overlays enabled"
          : "No overlays active");
}

window.addEventListener("internals-status-changed", updateFooterStatus);

function updateOperationalUi() {
  document.querySelector(".popup-card").classList.toggle("paused", !extensionActive && !unsupported);
  document.querySelector(".popup-card").classList.toggle("unsupported", unsupported);
  activityToggle.classList.toggle("paused", !extensionActive && !unsupported);
  activityToggle.classList.toggle("unsupported", unsupported);
  activityToggle.setAttribute("aria-pressed", String(extensionActive));
  activityLabel.textContent = unsupported ? "Unsupported" : extensionActive ? "Active" : "Paused";
  checks.forEach((input) => {
    input.disabled = unsupported || !extensionActive;
  });
  updateFooterStatus();
}

function setStatus(message) {
  status.textContent = message;
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error("No active tab");
  }
  return tab;
}

async function sendTabMessage(tab, message) {
  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (error) {
    if (!error?.message?.includes("Receiving end does not exist")) throw error;
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ["content.js"]
    });
    return chrome.tabs.sendMessage(tab.id, message);
  }
}

async function sendCheck(check, enabled) {
  const tab = await getActiveTab();
  await sendTabMessage(tab, {
    type: "a11y-check-toggle",
    check,
    enabled
  });
}

async function sendOperationalState() {
  const tab = await getActiveTab();
  await sendTabMessage(tab, {
    type: "a11y-operational-state",
    extensionActive,
    overlaysVisible,
    showLabelsOnHover
  });
}

async function syncSelectedFilters() {
  for (const input of checks) {
    if (input.checked && !input.dataset.imageMain && !input.dataset.listMain) {
      await sendCheck(input.dataset.check, true);
    }
  }
}

function updateImageMain() {
  const selected = imageChecks.filter((input) => input.checked).length;
  imageMain.checked = selected === imageChecks.length;
  imageMain.indeterminate = selected > 0 && selected < imageChecks.length;
}

function updateListMain() {
  const selected = listChecks.filter((input) => input.checked).length;
  listMain.checked = selected === listChecks.length;
  listMain.indeterminate = selected > 0 && selected < listChecks.length;
}

function updateCounts(counts) {
  const totals = {
    ...counts,
    "image.total": (counts?.["image.informative"] || 0) +
      (counts?.["image.decorative"] || 0) + (counts?.["image.missing"] || 0),
    "list.total": (counts?.["list.unordered"] || 0) +
      (counts?.["list.ordered"] || 0)
  };
  document.querySelectorAll("[data-count]").forEach((element) => {
    const category = element.dataset.count;
    const isEnabled = category === "headings" || category === "buttons" || category === "links"
      ? document.querySelector(`[data-check='${category}']`)?.checked
      : category === "image.total"
        ? imageChecks.some((input) => input.checked)
      : category.startsWith("image.")
        ? document.querySelector(`[data-check='${category}']`)?.checked
          : category === "list.total"
            ? listChecks.some((input) => input.checked)
        : category.startsWith("list.")
            ? document.querySelector(`[data-check='${category}']`)?.checked
          : false;
    if (isEnabled) knownCounts.add(category);
    element.textContent = knownCounts.has(category) ? String(totals[category] ?? 0) : "";
  });
}

function clearCounts() {
  document.querySelectorAll("[data-count]").forEach((element) => {
    if (!knownCounts.has(element.dataset.count)) element.textContent = "";
  });
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "a11y-ax-unavailable") {
    setStatus("Computed accessibility semantics unavailable on this page.");
  }
});

async function refreshCounts() {
  const tab = await getActiveTab();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const counts = await chrome.runtime.sendMessage({
    type: "a11y-get-counts",
    tabId: tab.id
  });
  updateCounts(counts);
}

async function loadState() {
  try {
    const tab = await getActiveTab();
    unsupported = isUnsupportedUrl(tab.url);
    if (unsupported) {
      updateOperationalUi();
      await window.internalsAudit.initialize(tab, false, true);
      return;
    }
    const stored = await chrome.storage.local.get({
      extensionActive: true,
      overlaysVisible: true,
      showLabelsOnHover: false,
      selectedFilters: []
    });
    extensionActive = stored.extensionActive !== false;
    // The popup no longer has a control for hiding overlays (the Ctrl+Shift+H shortcut still does),
    // so a "hidden" value saved by an earlier version must not keep overlays off.
    overlaysVisible = true;
    if (stored.overlaysVisible === false) await chrome.storage.local.set({ overlaysVisible: true });
    showLabelsOnHover = stored.showLabelsOnHover === true;
    const currentState = await sendTabMessage(tab, { type: "a11y-check-state" });
    const savedFilters = stored.selectedFilters.filter((filter) =>
      filter !== "images" && filter !== "lists"
    );
    const filtersNeedRestore = savedFilters.some((filter) => currentState?.[filter] !== true);
    for (const input of checks) {
      input.checked = savedFilters.length
        ? savedFilters.includes(input.dataset.check)
        : currentState?.[input.dataset.check] === true;
    }
    if (filtersNeedRestore) extensionActive = false;
    if (filtersNeedRestore) await saveState();
    updateImageMain();
    updateListMain();
    if (hoverLabelsSwitch) {
      hoverLabelsSwitch.checked = showLabelsOnHover;
    }
    await sendOperationalState();
    updateOperationalUi();
    await window.internalsAudit.initialize(tab, extensionActive && overlaysVisible, false);
    if (!unsupported && checks.some((input) => input.checked)) {
      await refreshCounts();
    } else {
      clearCounts();
    }
  } catch (error) {
    setStatus("Open a webpage to start checking.");
    window.internalsAudit.report(error);
    console.error(error);
  }
}

activityToggle.addEventListener("click", async () => {
  if (unsupported) return;
  extensionActive = !extensionActive;
  await saveState();
  await sendOperationalState();
  if (extensionActive) await syncSelectedFilters();
  await window.internalsAudit.setActive(extensionActive && overlaysVisible);
  updateOperationalUi();
});

hoverLabelsSwitch?.addEventListener("change", async () => {
  if (unsupported) return;
  showLabelsOnHover = hoverLabelsSwitch.checked;
  await saveState();
  await sendOperationalState();
  updateOperationalUi();
});

for (const input of checks) {
  input.addEventListener("change", async () => {
    if (input === imageMain) {
      const enabled = input.checked;
      for (const imageCheck of imageChecks) imageCheck.checked = enabled;
      input.indeterminate = false;
      for (const imageCheck of imageChecks) {
        await sendCheck(imageCheck.dataset.check, enabled);
      }
      await refreshCounts();
      await saveState();
      updateOperationalUi();
      return;
    }
    if (input === listMain) {
      const enabled = input.checked;
      for (const listCheck of listChecks) listCheck.checked = enabled;
      input.indeterminate = false;
      for (const listCheck of listChecks) {
        await sendCheck(listCheck.dataset.check, enabled);
      }
      await refreshCounts();
      await saveState();
      updateOperationalUi();
      return;
    }
    input.disabled = true;
    try {
      await sendCheck(input.dataset.check, input.checked);
      if (imageChecks.includes(input)) updateImageMain();
      if (listChecks.includes(input)) updateListMain();
      await refreshCounts();
      await saveState();
      updateOperationalUi();
    } catch (error) {
      input.checked = !input.checked;
      setStatus("This page cannot be checked.");
      console.error(error);
    } finally {
      input.disabled = false;
    }
  });
}

// ---- Collapsible sections (UI only; checks and overlays are not affected) ----

const auditorToggle = document.querySelector("#auditor-toggle-btn");
const collapsibleContent = document.querySelector("#collapsible-content");
const disclosureButtons = [...document.querySelectorAll(".disclosure-toggle-btn")];
const defaultSectionState = {
  "images-subchecks": true,
  "lists-subchecks": false,
  "internals-subchecks": true,
  "wai-aria-subchecks": true
};

function setAuditorExpanded(expanded) {
  auditorToggle.setAttribute("aria-expanded", String(expanded));
  collapsibleContent.classList.toggle("open", expanded);
  collapsibleContent.classList.toggle("collapsed", !expanded);
  collapsibleContent.inert = !expanded;
}

function setSectionExpanded(button, expanded) {
  const section = document.getElementById(button.dataset.target);
  if (!section) return;
  button.setAttribute("aria-expanded", String(expanded));
  section.classList.toggle("open", expanded);
  section.classList.toggle("collapsed", !expanded);
}

function currentSectionState() {
  return Object.fromEntries(disclosureButtons.map((button) =>
    [button.dataset.target, button.getAttribute("aria-expanded") === "true"]
  ));
}

async function loadDisclosureState() {
  try {
    const stored = await chrome.storage.local.get({
      auditorExpanded: true,
      expandedSections: defaultSectionState
    });
    setAuditorExpanded(stored.auditorExpanded !== false);
    for (const button of disclosureButtons) {
      const expanded = stored.expandedSections?.[button.dataset.target];
      setSectionExpanded(button, expanded ?? defaultSectionState[button.dataset.target] ?? false);
    }
  } catch (error) {
    console.error(error);
  }
}

auditorToggle.addEventListener("click", async () => {
  const expanded = auditorToggle.getAttribute("aria-expanded") !== "true";
  setAuditorExpanded(expanded);
  await chrome.storage.local.set({ auditorExpanded: expanded });
});

for (const button of disclosureButtons) {
  button.addEventListener("click", async (event) => {
    // The button sits inside the row's <label>; don't toggle the row's checkbox.
    event.preventDefault();
    event.stopPropagation();
    setSectionExpanded(button, button.getAttribute("aria-expanded") !== "true");
    await chrome.storage.local.set({ expandedSections: currentSectionState() });
  });
}

loadDisclosureState();

loadState().catch((error) => {
  setStatus("Open a webpage to start checking.");
  console.error(error);
});
