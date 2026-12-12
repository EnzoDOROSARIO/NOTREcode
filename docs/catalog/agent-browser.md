---
readme: plugins/agent-browser/README.md
recommended: yes
---

A browser per thread: one Chromium process this installation starts, in a fresh profile it made, that an agent reads as roles, names and refs and drives with `navigate`, `click` and `fill`, and that closes with the thread. Off by default, because a browser is a process and machine time, and because the isolation the plan owes (OS sandbox, egress and portal grants) is not proven yet.

## Use cases

1. **Check what the page really shows**: `notre browser navigate <thread> http://127.0.0.1:3000/` then `notre browser snapshot <thread>` reads the dev server's page as `button "Say hello"`, `textbox "Name"`, so the agent clicks the element it saw rather than a selector it guessed.
2. **Read the browser's own evidence**: `notre browser console <thread>` and `notre browser network <thread>` show the bounded console lines and request metadata (never a body) behind a failing page, next to `notre browser screenshot <thread>`.
3. **Leave nothing running**: `notre browser close <thread>` ends the browser and removes its profile; archiving or purging the thread does the same, so a day of browsing leaves no Chromium and no profile on the machine.
4. **Turn it on where a browser may run**: `notre plugins enable agent-browser`. Every `browser.*` operation then reaches agents, MCP, the CLI and the web palette from the same declaration, and navigating off loopback asks a person first.

## Key settings

1. `agent-browser.adapter`: the engine the sidecar drives. One adapter today: `playwright`.
2. `agent-browser.profileRoot`: the directory the per-thread profiles are made in. System temp by default, and a directory of a browser people sign in to is refused: a worker browser never borrows your profile.
