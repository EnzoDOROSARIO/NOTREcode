---
readme: plugins/webmcp/README.md
screenshots: apps/web/artifacts/page-actions-desktop-01-palette.png, apps/web/artifacts/page-actions-desktop-06-polyfill-switch.png, apps/web/artifacts/page-actions-phone-01-palette.png
recordings: apps/cli/artifacts/page-cli.txt, apps/cli/artifacts/page-cli-refusal.txt
---

WebMCP: an agent running in your browser calls maocode's exposed operations and the web UI's own actions (open, split or close a panel, open a thread, settings or the palette, switch the theme) as tools of the page; an agent outside the browser reaches the same tools with `mao page tools` / `mao page call` or the `page.tools` / `page.call` operations. On by default; a browser without WebMCP pays one feature check.

## Use cases

1. **Let a browser agent drive the web UI**: an in-browser assistant (Chrome with WebMCP, or the MCP-B extension) opens the thread you mean, arranges the panels and runs the operation you asked for, through the same exposure, guards and approvals as a click.
2. **Drive the open app from an agent or a shell**: `mao page tools` lists what the open page registered and `mao page call page.state` (or `page.layout.open`, or any exposed operation) reads and changes it, over the Chrome DevTools protocol, with `--launch <url>` opening its own Chromium when no browser is attached.
3. **Test the real app through tools instead of selectors**: a browser test or a DevTools script calls `page.layout.open`, `page.palette.open` or `threads.create` with `@maocode/webmcp/driver` and reads `page.state`, so a redesign does not break it.
4. **A page this installation serves needs no setup**: loopback and every origin this installation itself serves (`mao serve`'s address, a wildcard bind's LAN addresses, `federation.publicUrl`) register tools; another origin is added to `webmcp.origins`.

## Key settings

1. `webmcp.origins`: the origins whose page registers tools, each `scheme://host[:port]` (`:*` for any port). It replaces the defaults, so include the loopback entries a local UI still needs.
2. `webmcp.devtools`: the Chrome DevTools endpoint `mao page tools` / `mao page call` attach to when no `--devtools` is passed (`http://127.0.0.1:9222` for a Chrome started with `--remote-debugging-port=9222`).
3. `webmcp.operations`, `webmcp.pageActions`: withhold the exposed operations or the page actions (and `page.state`) from the page's tool list.
