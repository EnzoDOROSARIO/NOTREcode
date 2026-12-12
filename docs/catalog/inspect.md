---
readme: plugins/inspect/README.md
---

"Why is this here?": Alt+click any item of the web UI to see the plugin, version, contribution and config layer behind it, then hide the item, disable the plugin (with Undo) or open its settings. The same answer is one query, `ui.provenance`, for the CLI, the TUI and agents. Off by default.

## Use cases

1. **Which plugin drew this?**: Alt+click a chip or button; the card names its plugin, version hash and the layer that turned it on.
2. **Make it go away**: Hide this item writes `web.regions`; Disable plugin opens Settings › Plugins, which turns it off through its impact dialog and offers Undo.
3. **Ask from an agent**: `notre ui provenance thread.composer.dock` lists every plugin item of the composer's dock with its origin.
