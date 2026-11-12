# Accessibility Page Checks

A Manifest V3 Chrome extension that highlights accessibility-relevant headings,
buttons, links, images, and lists.

Chrome 125 or later is required for computed accessibility-tree inspection in
iframes.

## Load in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Choose this folder.

Open a webpage, select the extension, and turn on any of the checks. Images
can be filtered with the Informative, Decorative, and Missing accessible name
subchecks. The Images checkbox is checked when all three are selected and
indeterminate when only some are selected. Turning a check off removes its
labels and outlines. The popup shows counts for headings, buttons, links, each image category,
and unordered lists, ordered lists, and list items across all frames.

## Highlight labels

Heading labels include the heading level and its text (for example, `H2:
Section title`). Button and link labels show the role, accessible name, and any
states that apply, for example `BUTTON: Submit · disabled`, `LINK: Contact us ·
current page`, or `ARIA BUTTON: Menu · collapsed, has popup`. The `ARIA` prefix
marks elements whose role comes from a `role` attribute or a custom element.
Supported states are disabled, expanded or collapsed, pressed, has popup,
checked, selected, and current. Labels for other checks describe the image or
list result. Long label text wraps so the full label remains readable.

The **Incorrect semantics** subcheck under Lists marks invalid list structures
with a red `❌` label that names the problem, and shows its own count. It flags a
list with no list items, a list item with no list parent, a list item that is
not a direct child of `ul`, `ol` or `menu`, a list item inside another list item
without a nested list, a list placed directly inside a list, and any other
element placed directly inside a native `ul`, `ol` or `menu` (such as a wrapper
`div`). `role="list"` containers may use neutral wrappers (`div`, `span`,
`role="none"`) around their items. A `menu` is accepted as a parent for list
items and its content is checked against the HTML rules, but it is not
highlighted or counted as a list itself. Lists with `role="none"`, `tablist`
and similar roles are not treated as lists. A list with no size on screen
cannot be highlighted, so it is not reported.

Buttons are `<button>`, `input` buttons (button, submit, reset, image), and
elements with `role="button"`. Links are `<a href>`, `<area href>`, and elements
with `role="link"`. Custom elements that expose these roles are labelled from
Chrome's computed accessibility tree. A button inside a host that already has
`role="button"` is counted once.

Labels are placed just above the highlighted area when there is room, otherwise
below it, aligned with its left edge. They move with the highlighted element
when the page scrolls, and overlays are hidden when their target is outside the
visible area or clipped by a collapsed container.

## Show labels on hover

Use the "Show labels on hover" switch in the popup to keep the highlight
rectangles visible while hiding the text labels until you hover over the
highlighted element or its interactive ancestor, or focus it with the keyboard.
This also works for interactive components implemented with custom elements or
open shadow roots. This is useful when the page already has its own visible
tooltips or dialogs and you want the extension overlays to stay subtle.

The extension runs its content script in every frame, including cross-origin
iframes permitted by the active tab, and recursively checks open shadow roots.
Closed shadow roots cannot be traversed by content scripts, but headings exposed
in Chrome's accessibility tree can still be labelled using their computed name
and bounds.

## Chrome Web Store listing

Version in the manifest: 1.2.0 (the previous upload was 1.1.0).

### Description

Short description (the manifest `description`, 132 characters maximum):

> Spot accessibility issues as you browse: highlight headings, buttons, links, images, and lists with labels, counts, and errors.

Detailed description (plain text; line breaks are kept by the store):

```
Quick accessibility checks helps you spot common accessibility issues while you browse or build a webpage, without leaving the page or digging through its markup.

WHAT YOU CAN CHECK
▸ Headings: heading levels and text
▸ Buttons and links: role, accessible name, and state (disabled, expanded, pressed, current page, and more)
▸ Images: text alternatives, decorative images, and images with no accessible name
▸ Lists: ordered and unordered lists, plus incorrect list semantics such as lists without items or items outside a list

HOW IT HELPS
✔ Turn on a check to highlight elements directly on the page, with clear labels and counts
✔ Problems are marked in red with a ❌ in the label, not by color alone
✔ Labels reflect Chrome's computed accessibility tree, so they show what assistive technologies receive, including custom elements and ElementInternals
✔ Highlights follow elements as you scroll, including content in open shadow roots, frames, and dialogs
✔ Hover-only labels keep the view uncluttered

PRIVACY
✔ Checks run locally in Chrome
✔ Page content is not sent to a server and browsing history is not collected
✔ Webpages are not permanently modified

GOOD TO KNOW
ⓘ While a check is active, Chrome may show its "debugging this browser" indicator, which the extension uses to read the accessibility tree
ⓘ Press Ctrl+Shift+H (MacCtrl+Shift+H on Mac) to hide or show the overlays
ⓘ Requires Chrome 125 or later
```

### Category and language

- Category: Developer Tools
- Language: English

### Single purpose

Highlights and labels headings, buttons, links, images and lists on the current
webpage, with roles, accessible names, states and errors, so developers,
designers and testers can inspect its accessibility semantics.

### Permission justifications

**debugger** (994 characters; the field allows 1000):

```
The extension reads Chrome's computed accessibility tree (roles, accessible names, states, heading levels) to label headings, buttons, links, images and lists correctly, including custom elements, shadow DOM, iframes and semantics set through ElementInternals. Content scripts cannot access this data, so the debugger permission is essential to the extension's single purpose.

It uses only read-oriented DevTools Protocol calls: Accessibility.getFullAXTree, DOM node lookup/describe/box-model, Page.getFrameTree and Target.setAutoAttach (for iframes), plus a temporary marker attribute on matched nodes that is removed after each scan. It does not run page scripts, read cookies, storage or network traffic, or modify page content.

The debugger attaches only while a check is turned on and overlays are visible, and detaches when checks are off, the tab navigates or closes. Chrome's debugging indicator stays visible meanwhile. All processing is local; no data is collected or sent anywhere.
```

**Host permissions (`<all_urls>`)**:

```
The extension must run on whichever page the user chooses to audit, so it needs access to all sites. A content script reads the page's DOM, ARIA attributes, styles and open shadow roots locally to draw highlights and labels over headings, buttons, links, images and lists. Nothing is sent off the device, and the page is not permanently modified.
```

**scripting**:

```
Used to inject the extension's content script into the frames of the active tab when it has not loaded yet, and to find the temporary marker attributes in all frames so results from the accessibility tree are matched to the right page elements.
```

**storage**:

```
Stores the user's preferences locally (active or paused, selected checks, hover-label setting, which popup sections are expanded) and temporary per-tab element counts in session storage for the popup. No page content, URLs or personal data are stored.
```

**Remote code**: No. All code is in the package; nothing is loaded or evaluated
from the network.

### Privacy practices

- Privacy policy URL: the published `privacy-policy/index.html` page (last
  updated November 12, 2026). Republish it before submitting so the public copy
  matches this version.
- Data usage: the extension reads page content locally but does not collect or
  transmit any user data, so no data type needs to be declared as collected.
  Confirm this against the questions shown in the dashboard when you submit.
- Certifications: the data is not sold, not used for unrelated purposes, and
  not used for creditworthiness or lending.

The extension stores only:

- User preferences in local extension storage: active or paused state, overlay
  visibility, hover-label setting, which popup sections are expanded, and
  selected checks.
- Temporary numeric counts in session storage: headings, buttons, links, image
  categories, lists, list items, and list errors for the current tabs and
  frames.

The extension does not store page text, image content, accessible labels, URLs,
personal information, or browsing history. DOM markers used to map computed
accessibility semantics to page elements are temporary and removed after each
scan. Data is processed locally and is not transmitted outside the browser.

### Screenshots

Upload at least one 1280x800 (or 640x400) screenshot, up to five. A good set:

1. The popup with the checks and counts, on a page with real content.
2. Headings, buttons and links highlighted with their labels.
3. Images highlighted, including one red "no accessible name" error.
4. Lists highlighted, including a red "Incorrect semantics" error.
5. A dialog open with highlights on the page behind it.

Do not include real personal data, private URLs, or confidential webpage
content in screenshots.

### Support and contact information

- Support contact: irastrel1788+a11y@gmail.com
- Issue tracker: https://github.com/IraStrel/quick-a11y-checks/issues
