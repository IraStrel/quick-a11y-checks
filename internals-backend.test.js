// JavaScriptCore async rejections do not set an exit code; check for the success line.
function event() {
  const listeners = [];
  return { listeners, addListener(listener) { listeners.push(listener); } };
}
const console = { warn() {} };

const controls = {
  tabOneVisible: true, attached: false, nodeIds: [2], frameFailure: null,
  frameTreeFailure: null, childFrameFailure: null, sourceFailure: null,
  overlayFailure: null, overlayException: null, cleanupFailure: null, childSessionFailure: null
};
const runtimeMessage = event(), onEvent = event(), onDetach = event(), onCommand = event();
const onRemoved = event(), onUpdated = event();
const chrome = {
  runtime: { onMessage: runtimeMessage, sendMessage: async () => {} },
  debugger: {
    onEvent, onDetach,
    attach: async () => {
      if (controls.attached) throw new Error("Already attached");
      controls.attached = true;
    },
    detach: async ({ tabId }) => {
      controls.attached = false;
      await Promise.resolve();
      for (const listener of onDetach.listeners) listener({ tabId });
    },
    sendCommand: async (_session, method, params) => {
      if (_session.sessionId && method === "DOM.enable" && controls.childSessionFailure) {
        throw new Error(controls.childSessionFailure);
      }
      if (method === "DOM.getDocument") return { root: {
        nodeId: 1,
        children: controls.nodeIds.map((id) => ({
          nodeType: 1, nodeId: id, nodeName: "X-TEST", backendNodeId: id
        }))
      } };
      if (method === "Page.getFrameTree") {
        if (controls.frameTreeFailure) throw new Error(controls.frameTreeFailure);
        const frameTree = { frame: { id: "root" } };
        if (controls.childFrameFailure) frameTree.childFrames = [{ frame: { id: "child" } }];
        return { frameTree };
      }
      if (method === "Accessibility.getFullAXTree") {
        const failure = params.frameId === "child" ? controls.childFrameFailure : controls.frameFailure;
        if (failure) throw new Error(failure);
        return { nodes: controls.nodeIds.map((id) => ({
          backendDOMNodeId: id, role: { value: "button" }, properties: []
        })) };
      }
      if (method === "DOM.resolveNode") return { object: { objectId: String(params.backendNodeId) } };
      if (method === "Runtime.callFunctionOn") {
        const source = params.functionDeclaration.includes("nativeRole =");
        const failure = source ? controls.sourceFailure : controls.overlayFailure;
        if (failure && (!failure.onlyId || failure.onlyId === Number(params.objectId))) {
          throw new Error(failure.message);
        }
        if (!source && controls.overlayException) {
          return { exceptionDetails: { text: "Uncaught", exception: { description: controls.overlayException } } };
        }
        return { result: { value: source ? {
          isCustomElement: true, hasARIA: true, nativeRole: "(none)", ariaHidden: false,
          record: { role: "button", name: {}, value: {}, properties: {}, states: [] }
        } : true } };
      }
      return {};
    }
  },
  scripting: { executeScript: async () => {
    if (controls.cleanupFailure) throw new Error(controls.cleanupFailure);
    return [];
  } },
  tabs: {
    onRemoved, onUpdated,
    query: async () => [{ id: 1 }],
    sendMessage: async (_tabId, message) => {
      if (message.type === "a11y-toggle-overlay-visibility") controls.tabOneVisible = !controls.tabOneVisible;
      if (message.type === "a11y-operational-state") controls.tabOneVisible = message.overlaysVisible;
      return {};
    }
  },
  commands: { onCommand },
  storage: { session: { get: async () => ({}), set: async () => {}, remove: async () => {} } }
};
function importScripts(path) { load(path); }
load("background.js");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function send(message) {
  return new Promise((resolve) => {
    for (const listener of runtimeMessage.listeners) listener(message, {}, resolve);
  });
}
const filters = { "elementInternals.meaningful": true };
function toggle(extra = {}) {
  return send({ type: "internals-toggle", tabId: 1, enabled: true, filters, ...extra });
}
function counts() {
  return send({ type: "internals-counts", tabId: 1 });
}
async function expectFailure(message) {
  const response = await toggle();
  assert(!response.ok && response.error.includes(message), `toggle must report ${message}`);
  const result = await counts();
  assert(!result.ok && result.error.includes(message), `counts must report ${message}`);
}

function testPopoverFailureCleanup() {
  class FakeElement {
    constructor() { this.style = { setProperty() {} }; this.removed = false; }
    setAttribute() {}
    addEventListener() {}
    removeEventListener() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }; }
    matches() { return false; }
    remove() { this.removed = true; }
  }
  globalThis.Element = FakeElement;
  const win = { addEventListener() {}, removeEventListener() {} };
  const created = [];
  const doc = { defaultView: win, documentElement: { clientWidth: 800, clientHeight: 600 }, body: { append() {} }, createElement() {
    const element = new FakeElement();
    element.showPopover = () => { throw new Error("Popover blocked"); };
    created.push(element);
    return element;
  } };
  const target = new FakeElement();
  target.ownerDocument = doc;
  let error;
  try { internalsCreateOverlay.call(target, "label", ["black", "white"], 0, false); } catch (caught) { error = caught; }
  assert(error?.message === "Popover blocked" && created.every((node) => node.removed) &&
    win.__qacInternalsOverlays.size === 0, "popover errors propagate without orphaned overlays");
}

async function run() {
  testPopoverFailureCleanup();
  let response = await toggle();
  assert(response.ok && response.counts["elementInternals.total"] === 1, "initial internals visible");
  await onCommand.listeners[0]("toggle-overlays");
  response = await counts();
  assert(!controls.tabOneVisible && response.ok && response.counts["elementInternals.total"] === 0,
    "shortcut hides both audits");

  await chrome.tabs.sendMessage(1, { type: "a11y-operational-state", overlaysVisible: true });
  response = await toggle({ enabled: false, filters: {}, visible: true });
  assert(response.ok && internalsTabs.get(1).visible, "popup resets internals visibility with no filters");
  response = await toggle();
  assert(controls.tabOneVisible && response.ok && response.counts["elementInternals.total"] === 1,
    "both audits visible after popup reset and filter selection");
  await toggle({ visible: false });
  response = await toggle();
  assert(response.ok && response.counts["elementInternals.total"] === 0,
    "ordinary filter changes preserve hidden visibility");
  response = await toggle({ visible: true });
  assert(response.ok && response.counts["elementInternals.total"] === 1, "explicit visibility restores labels");

  controls.frameFailure = "AX domain unavailable";
  await expectFailure("AX domain unavailable");
  controls.frameFailure = null;
  assert((await toggle()).ok && (await counts()).ok, "successful retry clears error");
  controls.frameTreeFailure = "Frame tree failed";
  await expectFailure("Frame tree failed");
  controls.frameTreeFailure = null;
  controls.childFrameFailure = "Frame with the given id was not found";
  assert((await toggle()).ok, "missing cross-process child frame is tolerated");
  controls.childFrameFailure = "AX child failure";
  await expectFailure("AX child failure");
  controls.childFrameFailure = null;
  controls.sourceFailure = { message: "Runtime domain unavailable" };
  await expectFailure("Runtime domain unavailable");
  controls.sourceFailure = { message: "No node with given id" };
  await expectFailure("No node with given id");
  controls.nodeIds = [2, 3];
  controls.sourceFailure.onlyId = 2;
  response = await toggle();
  assert(response.ok && response.counts["elementInternals.total"] === 1,
    "individual stale node is tolerated");
  controls.nodeIds = [2];
  controls.sourceFailure = null;
  controls.overlayFailure = { message: "Overlay evaluation failed" };
  await expectFailure("Overlay evaluation failed");
  controls.overlayFailure = { message: "No node with given id" };
  await expectFailure("No node with given id");
  controls.overlayFailure = null;
  controls.overlayException = "Popover exception";
  await expectFailure("Popover exception");
  controls.overlayException = null;
  assert((await toggle()).ok, "recovery before iframe initialization test");
  controls.childSessionFailure = "Child session initialization failed";
  onEvent.listeners[0]({ tabId: 1 }, "Target.attachedToTarget", { sessionId: "child-session" });
  await debuggerStates.get(1).sessionReady.get("child-session").catch(() => {});
  await Promise.resolve();
  response = await counts();
  assert(!response.ok && response.error.includes("Child session initialization failed"),
    "iframe initialization failure is reported");
  controls.childSessionFailure = null;
  onEvent.listeners[1]({ tabId: 1 }, "Target.detachedFromTarget", { sessionId: "child-session" });
  assert((await counts()).ok, "detached iframe triggers successful rescan");
  controls.cleanupFailure = "Script injection denied";
  await expectFailure("Script injection denied");
  controls.cleanupFailure = null;
  response = await toggle({ enabled: false });
  assert(response.ok && (await counts()).ok, "successful disable clears failure");
  print("Shortcut, reset, scan failures, stale nodes, and cleanup: passed");
}

run().then(() => print("Test262:AsyncTestComplete"), (error) => {
  print(`${error}\n${error.stack || ""}`);
});
