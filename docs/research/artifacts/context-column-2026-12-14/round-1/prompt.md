Answer from knowledge only; do not run commands or edit files. Keep the answer under 450 words.

Product need (a tool that does not exist yet):

A person supervises coding agents through a desktop/web app. The main area shows one agent conversation (the person's messages, the agent's answers, its tool calls folded into steps). To the right of the conversation there is a narrow column of small stacked cards about that conversation. Today it only says where the work runs (machine, folder) and what changed (files, revisions to land), and now lists helper agents and background commands. The app knows much more per conversation, but none of it is surfaced there:
- helper agents the main agent started, and long-running background commands (with live time, state, last line);
- the agent's current plan/todo list and which step it is on;
- linked work: a tracker ticket (Linear/GitHub issue), a PR and its CI checks, a backlog item, the larger work stream it belongs to;
- a code review waiting for the person, approvals waiting, open questions the agent asked;
- token usage, cost, context-window fill, which subscription account and model it runs on and that account's remaining quota;
- files touched, dev servers or processes it started and their URLs;
- notes the agent saved to its long-term memory during this conversation.

Constraints: the column must stay calm and glanceable; the person reads it while the agent works, on a laptop screen and sometimes a phone. It must be resizable by dragging, like the other panes. Collapsed, it becomes a narrow strip with one icon per card; hovering an icon shows that card's content floating, and clicking pins the column open. Nothing in the column should duplicate what the conversation already shows in full. The person hates noise, empty cards and layout shift.

Questions:
1. Which 2-4 products solve a side panel like this best (agent tools, issue trackers, code review, IDEs)? Why those?
2. Which of the candidate cards above belong in such a column, in what order, and which should not (and where they go instead)? What exactly should each card show collapsed vs expanded?
3. The usual way to make such a column good: rules for empty states, ordering, live updates, density, the collapsed icon strip and hover cards.
4. One idea we would not think of.
