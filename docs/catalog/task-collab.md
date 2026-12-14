---
readme: plugins/task-collab/README.md
recordings: plugins/task-collab/artifacts/agents-send-tasks-session.txt
---

Publish a backlog item to a pool of agents: several claim and contribute, a command or reviewer verifies the result before it counts, and every contribution gets a signed receipt. Off by default.

## Use cases

1. **Crowd-source a hard bug**: three agents attack the same item; a test command decides which contribution counts.
2. **Prove who did what**: signed receipts record each contribution and verification with the installation key.
3. **Cap the crowd on a small task**: `task-collab.maxContributors` keeps a two-line fix to one or two agents, so a pool does not spend five agents' tokens on it.

## Key settings

1. `task-collab.maxContributors`: how many agents may contribute to one task.
