(() => {
  const recordKey = "__a11yExtensionInternalsRecord";
  const records = new WeakMap();
  const stateRecords = new WeakMap();
  if (typeof ElementInternals !== "function") return;
  const internalsProperties = [
    "role",
    "ariaAtomic",
    "ariaAutoComplete",
    "ariaBrailleLabel",
    "ariaBrailleRoleDescription",
    "ariaBusy",
    "ariaChecked",
    "ariaColCount",
    "ariaColIndex",
    "ariaColIndexText",
    "ariaColSpan",
    "ariaCurrent",
    "ariaDescription",
    "ariaDisabled",
    "ariaExpanded",
    "ariaHasPopup",
    "ariaHidden",
    "ariaInvalid",
    "ariaKeyShortcuts",
    "ariaLabel",
    "ariaLabelledByElements",
    "ariaLevel",
    "ariaLive",
    "ariaModal",
    "ariaMultiLine",
    "ariaMultiSelectable",
    "ariaOrientation",
    "ariaPlaceholder",
    "ariaPosInSet",
    "ariaPressed",
    "ariaReadOnly",
    "ariaRelevant",
    "ariaRequired",
    "ariaRoleDescription",
    "ariaRowCount",
    "ariaRowIndex",
    "ariaRowIndexText",
    "ariaRowSpan",
    "ariaSelected",
    "ariaSetSize",
    "ariaSort",
    "ariaValueMax",
    "ariaValueMin",
    "ariaValueNow",
    "ariaValueText"
  ];

  function serialise(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === "object") return "[Element reference]";
    return String(value);
  }

  function recordValue(target, property, value) {
    if (value === null) delete target[property];
    else target[property] = value;
  }

  function patchInternalsProperty(property) {
    const descriptor = Object.getOwnPropertyDescriptor(ElementInternals.prototype, property);
    if (!descriptor?.set || descriptor.set.__a11yExtensionWrapped) return;
    const setter = descriptor.set;
    const wrappedSetter = function (value) {
      setter.call(this, value);
      const record = records.get(this) || this[recordKey];
      if (record) {
        const serialised = serialise(value);
        if (property === "role") record.role = serialised || "";
        else if (property === "ariaLabel" || property === "ariaLabelledByElements") {
          recordValue(record.name, property, serialised);
        } else if (property.startsWith("ariaValue")) {
          recordValue(record.value, property, serialised);
        } else {
          recordValue(record.properties, property, serialised);
        }
      }
    };
    wrappedSetter.__a11yExtensionWrapped = true;
    try {
      Object.defineProperty(ElementInternals.prototype, property, {
        ...descriptor,
        set: wrappedSetter
      });
    } catch {
      return;
    }
  }

  function patchStateMethod(method) {
    if (typeof CustomStateSet !== "function") return;
    const descriptor = Object.getOwnPropertyDescriptor(CustomStateSet.prototype, method);
    if (!descriptor?.value || descriptor.value.__a11yExtensionWrapped) return;
    const original = descriptor.value;
    const wrapped = function (state) {
      const result = original.apply(this, arguments);
      const record = stateRecords.get(this) || this[recordKey];
      if (record && method !== "clear") {
        if (method === "add") record.states.add(String(state));
        if (method === "delete") record.states.delete(String(state));
      }
      if (record && method === "clear") record.states.clear();
      return result;
    };
    wrapped.__a11yExtensionWrapped = true;
    try {
      Object.defineProperty(CustomStateSet.prototype, method, {
        ...descriptor,
        value: wrapped
      });
    } catch {
      return;
    }
  }

  for (const property of internalsProperties) patchInternalsProperty(property);
  for (const method of ["add", "delete", "clear"]) patchStateMethod(method);

  const attachInternals = HTMLElement.prototype.attachInternals;
  if (typeof attachInternals !== "function" || attachInternals.__a11yExtensionWrapped) return;
  const wrappedAttachInternals = function () {
    const internals = attachInternals.call(this);
    const record = {
      role: "",
      name: {},
      value: {},
      properties: {},
      states: new Set()
    };
    Object.defineProperty(this, recordKey, {
      configurable: true,
      value: record
    });
    records.set(internals, record);
    try {
      Object.defineProperty(internals, recordKey, {
        configurable: true,
        value: record
      });
      Object.defineProperty(internals.states, recordKey, {
        configurable: true,
        value: record
      });
    } catch {
      // Native internals may reject expandos; the WeakMaps still provide tracking.
    }
    stateRecords.set(internals.states, record);
    return internals;
  };
  wrappedAttachInternals.__a11yExtensionWrapped = true;
  HTMLElement.prototype.attachInternals = wrappedAttachInternals;
})();
