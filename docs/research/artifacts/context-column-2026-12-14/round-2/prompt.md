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

Round 2. Our default after round 1 (three seats agreed on most of it):

1. Order, fixed: Needs you (approvals, open questions, a review waiting; the only accent colour) · Plan (step 3/7 · current step) · Running (helper agents, background commands, dev servers/processes with their URLs; kept as three small sections of one card) · Linked work (ticket, PR + CI rollup, backlog item, work stream) · Changes · Where (machine, folder; static, last).
2. Not cards: usage/cost/context fill/account/quota stay in the conversation footer and app status bar; memory notes stay an inline chip on the step that saved them.
3. Rules: an empty card is not drawn; order never changes with activity; fixed row heights, live text updates in place, finished items fold after ~60 s; at most ~6 rows then scroll inside the card.
4. Shell: the column is resizable by a drag handle (clamped 240–520 px, remembered per device; dragged below the minimum it collapses). Collapsed, it is a 40 px strip with one icon per non-empty card in the same order, a badge only for Needs you and failures; hovering an icon for ~250 ms floats that card (the same component) beside the strip without moving anything, Escape closes it, clicking pins the column open on that card. On a phone the strip becomes the existing one-line bar above the composer and a card opens as a sheet.
5. "Since you last looked": a small dot on rows that changed while the person was away.

Questions:
1. What would you change in this default, ranked by impact?
2. What in your own round-1 answer do you now drop, and what do you still insist on?
3. Any interaction detail of the strip/hover/pin we got wrong?
4. Score the default /10.
