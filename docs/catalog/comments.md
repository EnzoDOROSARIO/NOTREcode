---
readme: plugins/comments/README.md
---

Comment on a message for the people sharing a thread: start a discussion, reply, resolve it when it is settled, and `@mention` someone to put it in their inbox. The agent never reads comments.

## Use cases

1. **Ask a teammate about a step without steering the agent**: comment on the message, `@Sam` gets an inbox row, and the agent's next turn is unchanged.
2. **A guest who may only comment**: an invitation for a named person is a commenter: they read the thread, comment and resolve, and never send to the agent.
3. **From the terminal**: `notre comments list <thread>` prints the discussions; `notre comments add <thread> --message <id> --text "…"` starts one.
