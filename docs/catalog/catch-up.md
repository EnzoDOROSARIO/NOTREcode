---
readme: plugins/catch-up/README.md
---

Open a thread where you stopped reading, with one row saying what happened since: turns, tool calls, edited files, how the newest turn ended and the first line of the last answer. A proof of concept, off by default; counted from the messages, no model.

## Use cases

1. **Back after lunch**: open a thread that kept working; it lands on the "Since you left" line and the row says "3 turns · 7 tool calls · 2 files · done".
2. **Read, then catch up**: Jump to latest goes to the end, J comes back to the first new message.
3. **From a terminal or an agent**: `notre catch-up recap <thread>` answers the same counts after your place in the thread.
