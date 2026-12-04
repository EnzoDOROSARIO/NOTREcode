---
readme: plugins/web-app/README.md
---

A server serves the whole maocode web UI itself: `mao serve` answers `/` with the build it carries, and the page talks to
the same server over the same port, with the same exposure as any other client. Signing a browser in is `web-auth`.

## Use cases

1. **Use the web UI on the machine that runs the agent**: start `mao serve` and open the address it prints.
2. **Sign into another machine**: list the servers this installation knows (`mao web servers`) and mint a link from the
   remote one (`mao web open worker-a`). The stored token never reaches the browser.

## Key settings

1. `web-app.servers`: `{ name, url, token: "secret:ALIAS" }` entries for the servers `mao web open <name>` reaches.
