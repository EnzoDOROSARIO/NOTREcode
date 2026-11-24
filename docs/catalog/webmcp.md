---
readme: plugins/webmcp/README.md
---

WebMCP: an agent running in your browser calls maocode's exposed operations and the web UI's own actions (open, split or close a panel, open a thread, settings or the palette, switch the theme) as tools of the page. On by default; a browser without WebMCP pays one feature check.

## Use cases

1. **Let a browser agent drive the web UI**: an in-browser assistant (Chrome with WebMCP, or the MCP-B extension) opens the thread you mean, arranges the panels and runs the operation you asked for, through the same exposure, guards and approvals as a click.
2. **Test the real app through tools instead of selectors**: a browser test or a DevTools script calls `page.layout.open`, `page.palette.open` or `threads.create` with `@maocode/webmcp/driver` and reads `page.state`, so a redesign does not break it.
3. **Allow another origin**: a LAN or hosted web UI registers tools only once its origin is added to `webmcp.origins`.
