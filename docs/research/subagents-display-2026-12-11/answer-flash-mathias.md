1. **Best products to adapt**
1. **Cursor background agents** *(seen in product/screens; exact mobile behavior inferred)* — helpers live in a **side-panel agent list**, with an opened agent in a **tab/session view**. Copy the persistent list, status, open transcript, stop/retry.
2. **GitHub Actions job list** *(seen)* — helpers live on a **separate run page** with a job list/graph, plus **inline commit checks**. Copy the row anatomy and state semantics, not the page weight.
3. **Slack threads** *(seen)* — replies live in a **side panel** attached to the parent thread; phone uses a full-screen sheet. Copy “open without losing the main thread” and unread behavior.
4. **Claude Code CLI/TUI subagents** *(seen inline Task calls/results; nested detail inferred)* — helper events appear **inline in the transcript under the Task step**. Copy the event timeline for helpers with no transcript of their own.

2. **What to copy, what to skip**
1. **Cursor:** copy pinned helper list, status chips, elapsed time, open in side pane, cancel/retry. Skip heavy dashboard/workspace framing; the chat turn is the main object.
2. **GitHub Actions:** copy one-row job status: icon, name, current step, elapsed, cancel/rerun, logs. Skip YAML/workflow DAG and full-page navigation.
3. **Slack:** copy side-panel thread, unread badge, back-to-main preservation, mobile sheet. Skip reactions, social chrome, decorative cards.
4. **Claude Code:** copy inline anchor under the starting step and collapsible event timeline: start → tool call → answer → text → result/failure. Skip terminal scrollback as the only status surface; add a persistent helper list.

3. **Usual way to make it good**
1. **States:** queued, running, waiting/steering, succeeded, failed, stopped; separately track **unread finished**. Show engine type and parent turn. Do not conflate “done” with “seen.”
2. **Inline anchor:** under the step that started helpers, show a compact summary: “3 helpers · 1 running · 2 done.” Expand to rows. Desktop rows 28–32 px, phone rows 44 px, 1 px borders, small radii, no decoration.
3. **One row shows:** status icon, helper name, live current step/tool call, elapsed duration, engine badge, overflow actions. For event-only helpers, current step is the latest event; for thread helpers, latest transcript step.
4. **Persistent dock/list:** keep a “Helpers” dock above the composer or a narrow side panel, plus a sidebar/global count for several threads. It survives scrolling and returning after a break. Phone: bottom dock above input.
5. **Opening one:** desktop side panel; phone full-screen sheet. Preserve main-thread scroll. Thread helper: show messages/tool calls. Event-only helper: show a compact timeline of start, tool call/result, text, result. Live tail has auto-follow, pauses on manual scroll, and a “Jump to live” control.
6. **Background finish:** quiet toast + unread badge + result preview attached to the parent turn/dock. Do not auto-navigate. Opening marks read; failed rows expose retry. Keep stop/send explicit human actions, keyboard reachable.
7. **Phone:** bottom dock, 44 px targets, list sheet, full-screen transcript, back returns to the same scroll position. No side columns.

4. **One idea not to overlook**
**A scrollbar “helper runway”:** tiny ticks on the main thread scrollbar mark where each helper started and finished—live pulse while running, unread dot when finished. Hovering or tapping jumps to the anchor or opens the result. This makes helpers started in far-up turns discoverable without adding another inbox.