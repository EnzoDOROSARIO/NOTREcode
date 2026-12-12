---
readme: plugins/diagrams/README.md
---

A Mermaid fence in an answer, a backlog note or a plugin's anatomy card drawn as its diagram, in a sandboxed frame with no script and no network. The block keeps its bar and its Copy. On by default; it adds no operation and loads the renderer with the first diagram a page draws.

## Use cases

1. **Read the flow an agent drew**: a ` ```mermaid ` fence in an answer shows as the diagram once its closing fence arrives; while it streams it reads as code.
2. **Copy the source**: the block's Copy hands over the Mermaid source, not the picture, so it pastes into a document or another tool.
3. **Plain code instead**: turn the plugin off in Settings › Plugins (`notre plugins disable diagrams`) and every Mermaid fence reads as code, as any other language does.
