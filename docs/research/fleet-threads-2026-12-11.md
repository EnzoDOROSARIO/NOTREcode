# How should a thread list show threads that live on another machine of the same owner?

Plan: [plans/work/fleet-threads-web.md](../../plans/work/fleet-threads-web.md). Captures: two scratch installations on
127.0.0.1, A (web, scripted model) paired with B (headless kernel, threads and runs), 1280×800 and 390×844.

## References

| Product                                                                                                                                                                                                                            | What it shows                                                                 | Taken                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------- |
| Tailscale Machines ([docs, fetched 2026-12-11](https://tailscale.com/docs/features/access-control/device-management/how-to/filter)), [refs/tailscale-machines.png](artifacts/fleet-threads-2026-12-11/refs/tailscale-machines.png) | One row per machine; a green dot + "Connected" or a grey dot + last-seen date | the dot, the word, "last seen" wording         |
| Linear "group by" ([capture](artifacts/workstream-panel-2026-12-08/refs/linear-my-issues.png))                                                                                                                                     | Collapsible group header with an icon, a label and a count                    | the header shape (chevron, icon, label, count) |
| DSH remote threads _(recall)_                                                                                                                                                                                                      | The machine's name on the row                                                 | the machine chip on the row's second line      |

Rejected: a separate "Remote" page (the owner wants one list), federation's per-thread share step, copying threads into
this server's store.

## What maocode shows

| State                           | Desktop                                                                                                  | Phone                                                                                                      |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Merged list, machine on the row | [fleet-list-desktop](artifacts/fleet-threads-2026-12-11/captures/fleet-list-desktop.png)                 | [fleet-list-phone](artifacts/fleet-threads-2026-12-11/captures/fleet-list-phone.png)                       |
| Group by machine                | [fleet-grouped-desktop](artifacts/fleet-threads-2026-12-11/captures/fleet-grouped-desktop.png)           | [fleet-grouped-phone](artifacts/fleet-threads-2026-12-11/captures/fleet-grouped-phone.png)                 |
| Opened, message sent from A     | [fleet-open-desktop](artifacts/fleet-threads-2026-12-11/captures/fleet-open-desktop.png)                 | [fleet-open-phone](artifacts/fleet-threads-2026-12-11/captures/fleet-open-phone.png)                       |
| Opened while the machine is off | [fleet-open-offline-desktop](artifacts/fleet-threads-2026-12-11/captures/fleet-open-offline-desktop.png) | [fleet-open-offline-phone](artifacts/fleet-threads-2026-12-11/captures/fleet-open-offline-phone.png)       |
| B stopped: rows kept, offline   | [fleet-offline-desktop](artifacts/fleet-threads-2026-12-11/captures/fleet-offline-desktop.png)           | [fleet-offline-grouped-phone](artifacts/fleet-threads-2026-12-11/captures/fleet-offline-grouped-phone.png) |

An open fleet thread's folder chip names its machine (no "Pick a folder"); while the machine is off the composer's
place says "cachyos is offline · last answered …" and the thread keeps its last screen. The ✓ and ⋯ row icons measure 44 × 44 at 390 px (`apps/web/test/thread-row-targets.system.test.ts`).

## Visual council

Seats see the pictures (flash-seat `--visual`, "pixels 6" each); sides shuffled per round. Answers in
[council/](artifacts/fleet-threads-2026-12-11/council/).

| Round | Flash (mathias) | Flash (alex) | Opus | Fixed after the round                                                                                                                                                                                |
| ----- | --------------- | ------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | 7.4             | 7            | —    | status dot on the machine header; no creator label on fleet rows; machine chip from the id                                                                                                           |
| 2     | 8.0             | 7.5          | —    | "offline · last seen just now / 4m ago" wording; offline titles muted                                                                                                                                |
| 3     | 7.75            | 8.25         | 7.5  | offline state once on the header with the real last answer time ("offline · last answered 1m ago"), grouped rows only muted; second line starts at the title; 4 px count badge on the machine header |

Left on purpose: the 300 px dock truncates titles (the dock's width, not this change); Linear's tinted full-width
group band (no other maocode list header uses one).
