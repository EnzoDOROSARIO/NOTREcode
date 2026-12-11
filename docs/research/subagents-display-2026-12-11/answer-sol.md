OUGABOUGA

## SHOWCASE

1. **Four products worth borrowing from.** ⚠ Placements are recalled public behavior. No firsthand observations for this comparison. Copy and skip are design judgments.

   1. **Claude Code terminal.** The Agent call sits inline in the parent transcript. Background work also appears in the terminal’s task view. **Copy** the link between the launch and the work it started. **Skip** relying on terminal shortcuts for discovery. The entry point needs to be visible on a phone.
   2. **OpenCode.** Helpers get child sessions with full transcripts, opened in the same terminal view with navigation back to the parent. **Copy** the child transcript and clear route back. **Skip** cycling through sessions as the main navigation. A named list lets you open the right helper directly.
   3. **Cursor Background Agents.** A dedicated Agents view lists runs and opens individual conversations outside the originating editor chat. **Copy** the persistent list for picking up work later. **Skip** requiring a separate page for a quick status check. Keep that one glance away from the composer.
   4. **GitHub Actions.** The run page puts jobs in a side list, with steps and logs in the selected job’s detail. **Copy** scannable job states and expandable step output. **Skip** the graph for ordinary parallel helpers. A list fits the phone and leaves room for the current step.

2. **Design it in this order.**

   1. **Give each run its own lifecycle.** Use `Queued`, `Running`, `Waiting for input`, `Stopping`, `Stopped`, `Succeeded`, and `Failed`. Keep the run alive after its parent reply ends. Measure elapsed time from actual start and freeze it at completion. Derive the current step from observed activity. If updates go quiet, show when the last one arrived.
   2. **Put the same run in two places.** Show compact rows under the step that launched them. Keep one persistent **Agents** control above the composer, such as `Agents · 2 running · 1 new result`. It opens runs grouped by thread, current thread first, with active runs and unread results easy to find. A row shows the task name, text state, elapsed time, and one line for the current step or result. Use thin separators and small radii. At 390 px, wrap the step to a second line and keep targets at least 44 × 44 px.
   3. **Open detail without moving the parent.** At 1280 px, use a roughly 360 px side panel alongside the 600 px chat. On the phone, use a full-screen detail view with Back. Both restore the parent’s scroll position, draft, and focus. Show the native transcript when available. For stream-only helpers, show an ordered event log with tool calls and outputs paired and expandable. Put the result at the top once available.
   4. **Follow live while the reader is at the bottom.** Open a running helper at its latest event on first visit. Scrolling up pauses following and preserves the viewport. A button like **7 new events · Jump to live** catches up and resumes. Keep rows and controls keyboard reachable. Announce completions politely and keep ticking timers silent.
   5. **Deliver the result where the developer already is.** Add a compact result item to the parent timeline when the helper finishes, even minutes after the reply. Include the helper name, outcome, and a direct link to detail. Surface the same one-line result from the persistent Agents control across threads. Keep it unread until viewed, including after a break. Completion leaves focus and scroll where they are.
   6. **Put actions in the selected run’s detail.** Show **Stop**, **Retry**, and **Send to helper** only where supported for that run. Stop and Send require explicit activation. Show `Stopping` while the engine confirms the outcome. Retry creates a linked attempt and keeps the failed transcript available.

3. **One extra idea.** Label late results **Arrived after reply** and offer **Add to draft**. It inserts the result and a link into the parent thread’s unsent draft. The developer can see which finding came in late and decide whether to ask the main agent to revisit its answer.
