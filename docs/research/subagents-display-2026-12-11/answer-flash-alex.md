**Legend:** **S** = seen in shipped UI/docs/screens; **I** = inferred/adapted.

**1. Best products to adapt**
1. **Claude Code (terminal; desktop inferred)** — **S:** subagent/Task calls appear inline under the parent tool step, expandable to the helper’s event stream; background shells live in a `/bashes`-style list/footer. **I:** desktop likely similar. Placement: **inline under spawn step + small command/status list**.
2. **Cursor Background Agents** — **S:** separate agents list/sidebar, each opens in its own tab/panel with status, logs/transcript, diff, follow-up, stop/retry. Placement: **side panel/list + separate detail tab**. Best model for background, full-thread helpers.
3. **OpenAI Codex cloud tasks** — **S/I:** sidebar task list plus a separate task page with live logs, status, result/diff, deep link. Placement: **side list + separate page**. Best for durable background work.
4. **GitHub Actions job list** — **S:** parallel job rows with status icon, duration, current step; job page with live logs, cancel/retry, deep links. Placement: **list + separate job page**. Best outside-coding model for event-only helpers.

**2. Copy / skip**
1. **Claude Code:** Copy inline anchoring under the exact step, compact event-stream rows, elapsed time, background process list. Skip terminal-only burial in scrollback and raw-log density; add a persistent cross-turn dock.
2. **Cursor:** Copy the status list, unread markers, open-in-side/tab without losing main scroll, stop/retry/follow-up, result summary. Skip making every helper look like a full top-level agent; preserve parent-turn context.
3. **Codex:** Copy durable task identity, deep links, “running/done/failed” filters, live tail. Skip treating all helpers as independent tasks when they are nested; show parent and spawn step.
4. **GitHub Actions:** Copy row anatomy: icon + name + current step + duration + actions; live follow/pause; cancel/retry; deep link to job. Skip CI chrome and huge log viewer.

**3. Usual way to make this good**
1. **Model each helper as an object:** id, parent turn/step, engine type, capabilities, status, current step, started time, elapsed, result/failure, unread flag. State machine: `queued → running → succeeded | failed | stopped`, plus `stopping`, `retrying`. Background completion flips to unread/done.
2. **Placement:** inline “helper chips” under the spawning step **and** a persistent **Helpers dock above the composer**. Desktop: dock opens a side panel or tab; optional side column. Phone: dock collapses to one row, opens a bottom sheet; detail is full-screen. Group by turn/thread, active first, then needs-attention, then recent finished.
3. **One row:** small status icon, name, engine badge, one-line current step (“Running tests”), elapsed, unread dot, overflow actions. Desktop 32–36 px; phone 44 px min. Done rows show a one-line result snippet and “Open”.
4. **Opening one:** preserve main-thread scroll; back returns exactly. Full-thread helpers show transcript; event-only helpers show a timestamped event timeline with tool call/answer pairs. Same header and actions for both.
5. **Follow live:** auto-tail while open, with a visible “Following” toggle. If the user scrolls up, pause and show “N new events”; do not yank position. Row current step updates live. Stop/Retry/Message are explicit buttons; message composer only appears if the engine supports steering.
6. **Finished background helper:** update inline chip and dock row, add unread badge, show result snippet with “Open”; optional quiet notification, never steal focus. On return after a break, group “since your last visit” and show unread/failed first. Provide “jump to parent turn”.
7. **Phone:** 44 px rows/buttons, no hover-only actions, bottom-sheet list, full-screen detail, sticky action footer, keyboard order: row → open → actions.

**4. One idea we would not think of**
**Pin a helper as “picture-in-picture” above the composer:** a tiny live strip showing its last event and elapsed time while you keep working in the main thread. It expands to the full helper view; if it fails, the pin turns into the first actionable failure line. This gives “follow one live” without leaving the main thread.