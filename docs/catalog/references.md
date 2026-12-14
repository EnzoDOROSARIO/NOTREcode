---
readme: plugins/references/README.md
recordings: plugins/references/artifacts/references-save.txt, plugins/references/artifacts/references-attach.txt, plugins/references/artifacts/references-list.txt
---

Named outside directories and git clones attached to a thread as read-only reference material in its instructions. Off by default.

## Use cases

1. **Let the agent read upstream source**: attach a clone of the library; the agent reads it without working there.
2. **Share docs across projects**: save a reference once, attach it to any thread.
3. **Pin the version you build against**: attach a clone of the exact tag your project depends on, so the agent reads that version's code and not the latest one on the web.

## Key settings

1. `references.clonesDirectory`: where git references are shallow-cloned (default `<home>/references`).
2. `references.instructions`: add attached references to the thread's instructions (default on); off keeps them saved but out of the prompt.
3. `references.cloneTimeoutMs`: how long one clone may take (default 5 minutes).
