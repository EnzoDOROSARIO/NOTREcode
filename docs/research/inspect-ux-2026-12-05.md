# Inspect UX: how element pickers and inspectors work (2026-12-05)

The owner liked the Inspect PoC's idea ([poc-inspect.md](poc-inspect.md)) and disliked its floating card: it appeared
next to the pointer, covered what it described, had no sense of where the item sits on the page, and mixed facts and
actions in one dense block. This note looks at how tools that answer "what is this, and where does it come from?" do
it, and what the redesign takes from each.

## What each tool does

### Chrome DevTools: inspect mode and the Elements panel

1. A picker button (and ⌘⇧C) turns on **inspect mode**. Hovering the page highlights the element under the pointer with
   a box overlay (content, padding, margin tinted) and a small **tooltip infobar**: tag, id and classes, then the size,
   then a few properties (colour, font, contrast, accessible name and role).
   ([Inspect mode](https://developer.chrome.com/docs/devtools/inspect-mode))
2. **Click selects** the element and ends the mode; the **docked Elements panel** shows the DOM tree with the node
   selected and its ancestors expanded, and side panes (Styles, Computed, Layout, Event listeners, Properties,
   Accessibility). The overlay stays on the selected node while the pointer rests on its row.
   ([Elements panel](https://developer.chrome.com/docs/devtools/dom))
3. The tree is fully keyboard-driven: ↑/↓ move between visible rows, ← collapses or goes to the parent, → expands or
   goes to the first child. A breadcrumb of ancestors sits at the bottom.
4. Esc cancels the picker without selecting.

### Firefox Page Inspector

1. Same picker; the **highlighter** draws the box model and an **infobar** (tag#id.class and size) pinned above or
   below the element, flipping when it would leave the viewport.
   ([UI tour](https://firefox-source-docs.mozilla.org/devtools-user/page_inspector/ui_tour/index.html))
2. A **breadcrumbs toolbar** below the markup lists the selected node's ancestors; hovering a crumb highlights that
   element on the page, clicking selects it, and the bar has its own arrow-key navigation.
   ([Examine and edit HTML](https://firefox-source-docs.mozilla.org/devtools-user/page_inspector/how_to/examine_and_edit_html/index.html))
3. The sidebar holds tabbed panes (Rules, Layout, Computed, Changes, Fonts); the panel docks bottom, right or in a
   separate window. ([Keyboard shortcuts](https://firefox-source-docs.mozilla.org/devtools-user/keyboard_shortcuts/index.html))

### React DevTools: component picker

1. "Select an element in the page to inspect it" hovers **components, not DOM nodes**: the overlay labels the
   component's name. Click selects it in the Components tree.
   ([React Developer Tools](https://react.dev/learn/react-developer-tools))
2. The right pane lists **props, hooks and state** (editable), then **"rendered by"**: the chain of owners that
   rendered this component, each clickable to jump up. ([Thinkmill, "React Dev Tools"](https://medium.com/the-thinkmill/react-dev-tools-debug-like-a-ninja-c3a5d09895c6))
3. Actions sit in the pane's header as icons: suspend, inspect the matching DOM element, log to console, view source.

### Vue devtools

1. "Select component in the page" works like React's: hover labels the component name and size, click selects it in
   the component tree; the inspector pane lists props, data, computed and the store it reads.
   ([Vue devtools features](https://devtools.vuejs.org/guide/features))

### Figma Dev Mode inspect panel

1. Hovering the canvas outlines layers and shows red **measurements**; **clicking selects** and fills the **docked
   right panel** with grouped sections (Layout, Typography, Colours, Code, Assets), each a short list of name/value
   rows. ([Guide to inspecting](https://help.figma.com/hc/en-us/articles/22012921621015-Guide-to-inspecting),
   [Dev Mode](https://help.figma.com/hc/en-us/articles/15023124644247-Guide-to-Dev-Mode))
2. A breadcrumb of parent frames at the top of the panel; selecting a parent is one click.
3. Selection stays while you keep clicking other layers: the panel follows the selection.

### VS Code: Inspect Editor Tokens and Inspect Context Keys

1. **Inspect Editor Tokens and Scopes** (palette command) shows a hover card at the cursor: the token, the TextMate
   scopes from inner to outer, and **the theme rule that set the colour**.
   ([Syntax highlight guide](https://code.visualstudio.com/api/language-extensions/syntax-highlight-guide#scope-inspector))
2. **Inspect Context Keys** turns on a picker: the next click on any part of the workbench logs every context key
   active there, then the mode ends; Esc cancels.
   ([when clause contexts](https://code.visualstudio.com/api/references/when-clause-contexts#inspect-context-keys-utility))

### Storybook: Measure and Outline

1. Two toolbar toggles: **Outline** draws a thin outline around every element, **Measure** shows size and spacing of
   the hovered one. Both are modes you switch on, never on by default.
   ([Measure and outline](https://storybook.js.org/docs/essentials/measure-and-outline))

## What the PoC did wrong, by these standards

1. Hover showed nothing: you had to guess what Alt+click would pick (every tool shows hover feedback first).
2. The card floated at the pointer and covered the item (every tool docks the details away from the page).
3. No position in the tree: no parent, no siblings, no way up (DevTools' breadcrumbs and tree, React's "rendered by").
4. Dashed outlines on every item at once (Storybook's Outline mode) made the page noisy; the picker tools outline only
   the hovered and the selected thing.
5. Facts in one dense block, actions wrapped under them (Figma and DevTools group facts into named sections).

## What notrecode takes

| Take                                                      | From                                | How                                                                                              |
| --------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------ |
| Hover box + small infobar while the mode is on            | Chrome, Firefox, React              | Outline of the hovered slot item, label `plugin · slot`, flips below when it would leave the top |
| Click pins, details in a docked panel, not at the pointer | Chrome Elements, Figma Dev Mode     | Right-edge Inspect panel (desktop), bottom sheet (phone, DESIGN.md's sheet rule)                 |
| Breadcrumbs of ancestors, each selectable                 | Firefox breadcrumbs, Figma, React   | Slot path `region › item › region › item`, a crumb selects that ancestor                         |
| Keyboard tree: ↑/↓ visible rows, ← parent, → first child  | Chrome / Firefox markup view        | `role="tree"` of the page's slot items, only the selected path expanded                          |
| Grouped sections of short name/value rows                 | Figma Dev Mode, React props pane    | Plugin · Contribution · Data · Settings layer · Actions                                          |
| The rule that set it                                      | VS Code token inspector             | The config layer that turned the plugin on and arranged the region                               |
| Selection follows further clicks while the mode is on     | Figma                               | Clicking another item re-pins; the panel follows                                                 |
| Esc leaves                                                | Chrome picker, VS Code context keys | Esc closes the panel and turns inspect mode off                                                  |
| Mode is an explicit toggle, off by default                | Storybook Outline / Measure         | `page.inspect.mode`, and the panel's picker button                                               |

## Rejected

1. **Box-model tints and measurements** (Chrome, Figma): slot items are plugin contributions, not boxes to lay out;
   the size is noise here.
2. **Editing values in place** (React props, Chrome styles): the actions are operations with Undo (hide, disable,
   settings); editing a setting stays in Settings.
3. **A dock panel kind in the layout** (truly docked, like DevTools docked to the side): it would move the page under
   the item being inspected and, on a phone, replace the view. The panel overlays the right edge instead; revisit if
   the owner wants it in the dock tabs.
4. **Picker ends after one click** (Chrome, VS Code): notrecode's mode is a persisted setting, and Figma's "selection
   follows" fits exploring a page better; Esc is the one exit.
