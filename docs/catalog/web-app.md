---
readme: plugins/web-app/README.md
---

A server serves the whole NOTREcode web UI itself: `notre serve` answers `/` with the build it carries, and the page talks to
the same server over the same port, with the same exposure as any other client. Signing a browser in is `web-auth`.

## Use cases

1. **Use the web UI on the machine that runs the agent**: start `notre serve` and open the address it prints.
2. **Sign into another machine**: list the servers this installation knows (`notre web servers`) and mint a link from the
   remote one (`notre web open worker-a`). The stored token never reaches the browser.
3. **Check on agents from your phone**: open the address `notre serve` prints from the phone on the same network, sign it in once, and follow the threads from the couch.

## Key settings

1. `web-app.servers`: `{ name, url, token: "secret:ALIAS" }` entries for the servers `notre web open <name>` reaches.
