---
readme: plugins/drafts/README.md
recordings: apps/cli/artifacts/drafts-session.txt
---

Shared drafts: several people and agents co-edit one prompt, plan or note at once through a CRDT, with a resumable live feed. Off by default.

## Use cases

1. **Write a plan with an agent**: you and the agent edit the same draft; nobody overwrites the other.
2. **Prepare a prompt as a team**: two people refine one prompt live before sending it.

## Key settings

1. `drafts.maxCharacters`: the largest draft accepted.
