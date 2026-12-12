---
readme: plugins/launcher/README.md
---

A new tab opens a list of the views this page can open: the shell's and every enabled plugin's, with a search. On by default; turn it off (`notre plugins disable launcher`) and a new tab opens a new thread.

## Use cases

1. **Open a view without the palette**: press a tab strip's `+`, type a few letters of the view, press Enter.
2. **Offer your plugin's view**: declare its `PanelKind` with a `description`; the launcher lists it with no code of its own.
3. **Find a view you forgot the name of**: a new tab lists every view the enabled plugins offer, so browsing it shows what this installation can do without reading the docs.
