---
readme: plugins/prompt-stash/README.md
recommended: yes
---

A library of reusable prompt snippets, saved and listed from any channel. Off by default.

## Use cases

1. **Reuse your review prompt**: save it once with `prompts.save`, insert it in any thread later.
2. **Share prompts with the team**: the library lives in the installation database, so everyone on a shared server sees it.
3. **Stop retyping the same bug-report template**: save it once, then insert it in a new thread from any channel (web, CLI or an agent tool) whenever a bug comes in.

## Key settings

1. `prompt-stash.maxPrompts`: how many snippets the library keeps.
