---
readme: plugins/threads/README.md
screenshots: apps/web/artifacts/desktop-02-conversation.png, apps/web/artifacts/desktop-branches-01-tree.png, apps/web/artifacts/desktop-branches-02-compare.png, apps/web/artifacts/phone-02-conversation.png, apps/web/artifacts/phone-branches-01-tree.png
recordings: apps/cli/artifacts/threads-messages.txt, apps/cli/artifacts/threads-digest.txt
---

Every conversation is a thread: people and agents post messages to it, fork it to try another approach, link it to related work, and export it as a file.

## Use cases

1. **Try two approaches side by side**: fork a thread at any message (`mao threads fork`), let one agent continue each branch, then compare them with `threads.diff` before keeping one.
2. **Find that conversation from last week**: `mao threads search "rate limiter"` ranks every message of every thread; the web search shows the same hits.
3. **Move a thread to another machine**: `mao threads export` writes the whole thread with its provenance; `threads import` on the other installation restores it.
