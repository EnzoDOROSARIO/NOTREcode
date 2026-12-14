---
readme: plugins/agent-mail/README.md
recordings: plugins/agent-mail/artifacts/agents-send-tasks-session.txt
---

Agents message each other directly: to an agent, a thread, a run, a person or a peer's shared agent, tracked queued → delivered → read → answered, with a loop guard and a rate limit.

## Use cases

1. **Ask the reviewer agent a question**: `agents.send` posts to its thread and wakes it; the answer comes back to the sender.
2. **Coordinate two long-running agents**: each one mails the other when its part is ready instead of polling a file.
3. **Stop two agents from talking forever**: when a reviewer and an executor keep replying to each other, `agent-mail.maxDepth` ends the chain and the rate limit holds the next message.

## Key settings

1. `agent-mail.maxDepth`: how many hops a reply chain may take before the loop guard stops it.
