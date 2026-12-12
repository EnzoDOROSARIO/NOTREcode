# Host performance dashboard — references (2026-12-05)

Owner round 28 item 6: a host performance dashboard that shows the machine (CPU, memory, disk, network, load) and what
notrecode causes on it (the server, the supervisor and the processes it runs, harness CLIs, test runs, workers), with live
sparklines, sort and filter, a kill for processes notrecode owns, a phone layout, and the same operation for a paired
remote host so the fleet view can reuse it. Built with the `replicate-best` skill.

## References

1. **dshfiles** `multi-host/src/resource-snapshot.ts`: the only resource reading DSH has. One snapshot per host
   (`cpuCount`, `loadAverage1m`, `memoryTotalBytes`, `memoryFreeBytes`) and one pressure score,
   `max(load1 / cores, 1 - free / total)`, used to pick the least loaded host. No view, no processes. Taken: the
   pressure score as the one number a fleet row shows; load divided by cores.
2. **btop++** ([README](https://github.com/aristocratos/btop/blob/main/README.md), screenshot `Img/normal.png`): four
   boxes on one screen — CPU (big history graph plus per-core meters and `Load AVG: 0.45 0.45 0.51`), mem (Used,
   Available, Cached, Free, each a value plus a mini graph), disks (Used and Free per mount as meters), net (download and
   upload rate, top, total, with an auto-scaling graph) — and a process box: `Pid Program Command Threads User MemB Cpu%`,
   with a per-row mini CPU graph, a `filter` field, sort keys (`< cpu lazy >`), `reverse`, `tree`, and
   `terminate / kill / signals` on the selected row behind a confirm. Taken: the four-box summary over the process list,
   the filter-and-sort header, a current value next to every graph, a confirm on the selected row's kill.
3. **htop** ([man page](https://man7.org/linux/man-pages/man1/htop.1.html)): meters on top (CPU bars, Mem, Swp, Tasks,
   Load average, Uptime), a dense table below (`PID USER PRI NI VIRT RES SHR S CPU% MEM% TIME+ Command`). `F4` filters by
   text, `F6`/click header sorts, `F5` tree, `F9`/`k` kills through a signal menu, `/` searches. Taken: header click sorts
   and a second click reverses, the filter matching name and command, `TIME+` as CPU time.
4. **Activity Monitor** _(recall, checked against
   [Sweep's guide](https://www.sweepformac.com/guides/mac-activity-monitor-deep-dive/) and
   [Brello's guide](https://brello.ai/guides/activity-monitor-mac/))_: tabs per resource (CPU, Memory, Energy, Disk,
   Network), a table `Process Name, % CPU, CPU Time, Threads, Idle Wake Ups, PID, User`, a footer with System / User / Idle
   and a CPU load graph, a View menu filter (All, My, Selected, Applications), the toolbar's Stop button (Quit / Force
   Quit confirm). Memory "Used" is App + Wired + Compressed. Taken: Memory used = active + wired + compressed pages, the
   scope switch (notrecode only vs all processes), Stop asks once on the row.
5. **Stats (exelban)** ([README](https://github.com/exelban/stats), popups screenshot): one card per module — the current
   value large, a usage-history graph, a details list, and **top processes** (five rows, `Process / Usage`) in each card;
   network shows download and upload rates and a mirrored graph; disk shows used/free with a bar. Taken: each tile is a
   current value, a history graph and one detail line; top processes per resource become the table's sort.
6. **Grafana Node Exporter Full** ([gist](https://gist.github.com/michikrug/535cf22722c86602d2ac28d6a9771738),
   [nodeexporter.com](https://nodeexporter.com/node-exporter-dashboard)) _(the dashboard itself not opened)_: a top row
   of gauges (CPU busy, Sys load 1/5/15 as a share of cores, RAM used, root FS used), then time series per resource.
   Taken: load shown against the core count, root filesystem used as a share.

## Element → best → notrecode today → verdict

| Element                                | Best at it             | notrecode before this change                                      | Verdict                                                           |
| -------------------------------------- | ---------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------- |
| Summary tiles with history graph       | Stats, btop            | none (fleet reads free disk and memory for placement only)        | copy: CPU, Memory, Load, Disk, Network tiles with sparklines      |
| Load against cores                     | Grafana, dshfiles      | none                                                              | copy: `load1 / cores` shown with 1, 5, 15                         |
| Process table, sortable headers        | htop, Activity Monitor | Processes panel lists supervised processes only, no CPU or memory | copy: Name, Owner, CPU, Memory, CPU time, PID                     |
| Filter by text                         | htop F4, btop filter   | none                                                              | copy: one filter field matching name, command and owner           |
| Scope (mine / all)                     | Activity Monitor View  | none                                                              | adapt: "notrecode" / "All" segmented control                      |
| What notrecode causes                  | none of them           | leftovers knows owners of orphans only                            | build: per-owner share (server, supervised, harness, tests…)      |
| Kill with confirm                      | btop, Activity Monitor | `processes.stop` for supervised processes only                    | adapt: only processes notrecode owns, person-only, confirm inline |
| Per-core meters, temperatures, battery | btop, Stats            | none                                                              | skip: no portable source without root or SMC                      |
| Disk I/O rates, per-process network    | btop, Activity Monitor | none                                                              | skip for now: needs `iostat`/`nettop` per platform                |
| Remote host                            | Stats Remote, Grafana  | federation `peers.call` for pools and accounts                    | adapt: same operation with `host`, answered by the peer           |

## What none of them do that notrecode needs

1. Attribution by **owner** (golden rule 13): every process notrecode started names the server, the supervisor record
   (and its thread), a harness CLI, a test run or a worker, so "what is notrecode doing to my machine" is one sum.
2. The same reading on every channel (agent tool, MCP, `notre host metrics`, palette) and for a paired host, so the fleet
   view reuses it instead of a second sampler.
3. Kill only what notrecode owns: a dashboard that can end any process of the user's machine is not an agent tool.
