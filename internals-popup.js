(() => {
  const tabs = [...document.querySelectorAll(".tab-bar [role='tab']")];
  const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")));
  const checks = [...document.querySelectorAll("[data-internals-check]")];
  const mains = [...document.querySelectorAll("[data-internals-main]")];
  const hover = document.querySelector("#internals-hover");
  const controls = [...checks, ...mains, hover];
  let tabId;
  let active = false;
  let unsupported = false;
  let initialized = false;
  let busy = false;
  let busyControl;
  let overlaysActive = false;
  let errorMessage = "";
  let tabChanged = false;

  function notifyStatus() {
    window.dispatchEvent(new Event("internals-status-changed"));
  }

  function selectTab(index, focus = false) {
    tabs.forEach((tab, tabIndex) => {
      const selected = index === tabIndex;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panels[tabIndex].hidden = !selected;
    });
    if (focus) tabs[index].focus();
  }

  function chooseTab(index, focus = false) {
    tabChanged = true;
    selectTab(index, focus);
    chrome.storage.local.set({ selectedPopupTab: tabs[index].id }).catch((error) => {
      console.error("Could not save the selected popup tab", error);
    });
  }

  chrome.storage.local.get({ selectedPopupTab: tabs[0].id }).then(({ selectedPopupTab }) => {
    const index = tabs.findIndex((tab) => tab.id === selectedPopupTab);
    if (!tabChanged && index !== -1) selectTab(index);
  }).catch((error) => {
    console.error("Could not restore the selected popup tab", error);
  });

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => chooseTab(index));
    tab.addEventListener("keydown", (event) => {
      let next;
      if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      else return;
      event.preventDefault();
      chooseTab(next, true);
    });
  });

  function updateControls() {
    for (const main of mains) {
      const group = checks.filter((check) => check.dataset.internalsCheck.startsWith(`${main.dataset.internalsMain}.`));
      const selected = group.filter((check) => check.checked).length;
      main.checked = selected === group.length;
      main.indeterminate = selected > 0 && selected < group.length;
    }
    controls.forEach((control) => {
      control.disabled = !initialized || (busy && control !== busyControl) || !active || unsupported;
    });
  }

  function filters() {
    return Object.fromEntries(checks.map((check) => [check.dataset.internalsCheck, check.checked]));
  }

  function showCounts(counts) {
    const selected = filters();
    document.querySelectorAll("[data-internals-count]").forEach((badge) => {
      const category = badge.dataset.internalsCount;
      const enabled = category.endsWith(".total")
        ? Object.keys(selected).some((key) => key.startsWith(`${category.slice(0, -6)}.`) && selected[key])
        : selected[category];
      badge.textContent = enabled && counts?.[category] !== undefined ? String(counts[category]) : "";
    });
  }

  async function sync(restoreVisibility = false) {
    const selected = filters();
    const enabled = active && !unsupported && Object.values(selected).some(Boolean);
    if (!tabId || unsupported) {
      overlaysActive = false;
      if (!unsupported) throw new Error("Open a webpage to start checking.");
      notifyStatus();
      return;
    }
    const result = await chrome.runtime.sendMessage({
      type: "internals-toggle",
      tabId,
      enabled,
      filters: selected,
      showLabelsOnHover: hover.checked,
      ...(restoreVisibility ? { visible: true } : {})
    });
    if (!result?.ok) throw new Error(result?.error || "Accessibility tree inspection failed.");
    if (enabled) {
      const response = await chrome.runtime.sendMessage({ type: "internals-counts", tabId });
      if (!response?.ok) throw new Error(response?.error || "Could not retrieve counts.");
      showCounts(response.counts);
    } else {
      showCounts(null);
    }
    overlaysActive = enabled;
    errorMessage = "";
    notifyStatus();
  }

  async function save() {
    await chrome.storage.local.set({
      internalsSettings: {
        filters: checks.filter((check) => check.checked).map((check) => check.dataset.internalsCheck),
        showLabelsOnHover: hover.checked
      }
    });
  }

  function report(error) {
    errorMessage = error instanceof Error ? error.message : "This page cannot be checked.";
    notifyStatus();
    console.error(error);
  }

  for (const control of controls) {
    control.addEventListener("change", async () => {
      if (busy) {
        control.checked = !control.checked;
        updateControls();
        return;
      }
      const previous = checks.map((check) => check.checked);
      const previousHover = hover.checked;
      if (mains.includes(control)) {
        checks.filter((check) => check.dataset.internalsCheck.startsWith(`${control.dataset.internalsMain}.`))
          .forEach((check) => { check.checked = control.checked; });
      }
      busy = true;
      busyControl = control;
      updateControls();
      try {
        await sync();
        await save();
      } catch (error) {
        checks.forEach((check, index) => {
          check.checked = check === control ? !previous[index] : previous[index];
        });
        if (control === hover) hover.checked = !previousHover;
        if (mains.includes(control)) {
          checks.filter((check) => check.dataset.internalsCheck.startsWith(`${control.dataset.internalsMain}.`))
            .forEach((check) => { check.checked = previous[checks.indexOf(check)]; });
        }
        report(error);
        try {
          await sync();
          errorMessage = error instanceof Error ? error.message : "This page cannot be checked.";
          notifyStatus();
        } catch (rollbackError) {
          console.error("Could not restore the previous highlights", rollbackError);
          errorMessage += " Could not restore the previous highlights.";
          notifyStatus();
        }
      } finally {
        busy = false;
        busyControl = undefined;
        updateControls();
      }
    });
  }

  window.internalsAudit = {
    report,
    hasActiveOverlays: () => overlaysActive,
    getError: () => errorMessage,
    async initialize(tab, isActive, isUnsupported) {
      tabId = tab?.id;
      active = isActive;
      unsupported = isUnsupported;
      try {
        const { internalsSettings } = await chrome.storage.local.get({
          internalsSettings: { filters: [], showLabelsOnHover: false }
        });
        checks.forEach((check) => {
          check.checked = internalsSettings.filters.includes(check.dataset.internalsCheck);
        });
        hover.checked = internalsSettings.showLabelsOnHover === true;
        initialized = true;
        updateControls();
        await sync(true);
      } catch (error) {
        report(error);
      }
    },
    async setActive(isActive) {
      active = isActive;
      updateControls();
      if (!initialized || unsupported || !checks.some((check) => check.checked)) {
        overlaysActive = false;
        notifyStatus();
        return;
      }
      try {
        await sync();
      } catch (error) {
        report(error);
      }
    }
  };
  updateControls();
})();
