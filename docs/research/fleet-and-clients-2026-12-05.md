# Fleet view and the remote clients list (2026-12-05)

Owner round 28, items 7 and 10: a view of the machines notrecode runs work on (known and connected hosts, resources, the
work each holds, priority, a pause, notes, health, add a machine), and a better "Connected · N remote clients" popover.
Method: the `replicate-best` skill. Anything recalled rather than seen is marked _(recall)_.

## References

### dshfiles Hosts page (first: the owner uses it daily)

Seen: `~/dev/dshfiles/plugins/@dshfiles/multi-host/README.md` and its screenshots `host-management.png`,
`host-settings.png`.

1. Anatomy: page title "Hosts" with grey count chips beside it ("3 registered · 1 hidden", "Auto destination
   unavailable"); actions on the right, one primary (black "Add host"), the others outlined ("Update hosts", "Link this
   machine"). One bordered list, rows divided by hairlines; a row is a drag handle, a status dot, the name in semibold,
   monospace and grey badges ("this machine", "Hidden", "Stale"), a red second line when unreachable, a muted third line
   ("Load and memory are unavailable…"), "Diagnose" and a `⋯` menu on the right.
2. Edit host (a dialog): SSH destination, name, remote home, **Auto weight ×1 ×2 ×4** as a segmented control ("Auto
   divides each host's resource pressure by its weight"), a switch, Cancel / Test connection / Save.
3. States: connected (green dot with round trip), not connected yet (grey), last error (red); "Reconnecting…" for a
   10 s blip instead of red. Hidden hosts keep their records but leave the picker.
4. Scale: ~44 px rows, 13–14 px text, 4–6 px radii, 8 px list radius _(measured from the 1440 px screenshot)_.

### Tailscale admin console, Machines

Seen: [Filter devices in the admin console](https://tailscale.com/docs/features/access-control/device-management/how-to/filter)
("Last seen: whether a device is connected, not connected, last seen before…").

1. Every machine ever added stays listed, connected or not; "Last seen" is a column and a filter.
2. Columns: machine name with owner, addresses, version, last seen; a `⋯` menu per row (edit name, disable key expiry,
   remove) _(recall)_.
3. The menu-bar app counts machines and lists them by status _(recall)_.

### Buildkite agents

Seen: [Pause and resume an agent](https://buildkite.com/docs/agent/self-hosted/pausing-and-resuming).

1. Pausing an agent stops new jobs being dispatched to it; jobs it already started keep running. "A useful alternative
   to stopping an agent… investigate problems in its environment… maintenance."
2. Every pause has a timeout (default 5 minutes, at most 7 days) and an optional note shown on the agent page; resume
   is one button.
3. Agents also have a priority that decides which agent a job goes to first _(recall: `--priority`)_.

### Fly.io Machines, Coder, Docker Desktop, Vercel

1. Fly.io: a Machine can be **cordoned** (no traffic) and uncordoned
   ([Machines resource](https://docs.fly.io/machines/api/machines-resource)); state column (started, stopped, …).
2. Coder workspaces list: status, health, last used, template version, "outdated" ([coder list](https://coder.com/docs/reference/cli/list)).
3. Docker Desktop containers: a status dot, name, image, CPU %, memory, ports, start/stop/delete inline _(recall)_.
4. Vercel: deployments list with a status dot, age on the right, one primary "Add New…" _(recall)_.

### Presence lists (for item 10)

1. Figma: the faces in the top-right are the people on the file; clicking one follows their view
   ([Observation mode](https://www.figma.com/blog/figma-feature-highlight-observation-mode/)).
2. VS Code Live Share: the participants list; selecting a participant follows them in the editor
   ([Live Share docs](https://learn.microsoft.com/en-us/visualstudio/liveshare/use/coedit-follow-focus-visual-studio-code)).
3. Google Docs: avatars named by person, the colour of their cursor, "viewing" vs "editing" _(recall)_.

## What notrecode had

1. `fleet.workers`: only the workers connected right now; a machine vanished from every surface once it disconnected.
2. `fleet.drain` and the drain controls (`move-exposures.ts`): stopping a worker for good, not "keep work off it for an
   hour". No weight, no note.
3. No web panel for the fleet; a read-only TUI screen; `runs.elsewhere` lists servers and workers by name only.
4. The clients popover: each in-flight call's thread as "Watching · thread 6d23cd3a" with an "Open" link (r28-img9).

## Element by element

| Element                    | Best at it           | notrecode before                    | Verdict                                                                               |
| -------------------------- | -------------------- | ----------------------------------- | ------------------------------------------------------------------------------------- |
| Known and connected in one | Tailscale            | connected only                      | Copy: a roster keeps every host that joined, persisted beside the rejoin tokens       |
| Last seen                  | Tailscale            | none                                | Copy: "now" while connected, "3h ago" after                                           |
| Page anatomy               | dshfiles Hosts       | none                                | Copy: title + count chip, one primary action, one bordered list, dot + name + badges  |
| Weight / priority          | dshfiles Auto weight | ranking by load, slots, id          | Copy ×1 ×2 ×4; placement ranks by load per weight, heavier host breaks ties           |
| Pause with a timeout       | Buildkite            | drain (final)                       | Copy: 1 h, 8 h, 1 day or until resumed, ceiling 7 days; held work finishes            |
| Note                       | Buildkite pause note | none                                | Adapt: a standing note per host, not tied to a pause (emi's limits outlive any pause) |
| Resources                  | Docker Desktop       | free disk/memory in `fleet.workers` | Adapt: cpus, slots, free disk, free memory on one line; `host.metrics` will add load  |
| Work it holds              | Coder (who uses it)  | outstanding count                   | Adapt: "Busy · 1/4" and the titles of the threads whose admitted work it holds        |
| Add a machine              | dshfiles "Add host"  | `notre fleet enroll` only           | Copy: one button, a ten-minute token, the command to paste                            |
| Edit in a dialog           | dshfiles             | —                                   | Adapt: inline disclosure under the row, so a phone needs no modal                     |
| Diagnose, `⋯` menu         | dshfiles, Tailscale  | —                                   | Skip for now: no fleet probe operation yet; forget/rename need a roster removal op    |
| Status-bar summary         | Tailscale menu bar   | none                                | Copy: "2/3 hosts · 1 paused", opens the panel                                         |
| Presence names the place   | Figma, Live Share    | thread short id                     | Copy: each row is the thread's title, pressing it opens the thread                    |
| Group by person            | Figma, Google Docs   | one block per session               | Skip: one person rarely has more than two sessions; the Clients panel lists all       |

## What none of them do that notrecode needs

1. The pause and weight are placement policy every channel obeys (`fleet.hostSet` from the panel, `notre fleet host-set`,
   an agent tool), not a UI flag.
2. A refused placement names the paused host and the command that resumes it.

## Gaps left

Items 1 and 3 closed on 2026-12-06 (`fleet.run` takes a thread label the CLI fills from `$NOTRE_THREAD_ID`; `fleet.hostSet` renames, `fleet.hostForget` forgets): [host-picker-2026-12-06.md](host-picker-2026-12-06.md).

1. Thread attribution reaches a host only when the caller's invocation carries a thread scope (an agent tool call); a
   `notre op run --remote` with `NOTRE_THREAD_ID` set does not, so the CLI's own runs show as "Busy" with no title.
2. No `host.metrics` (CPU load, notrecode's own share) yet: the perf work owns it; the row shows what workers report.
3. No forget/rename of a roster host, no Diagnose; a host named by mistake stays listed (never connected).
4. The clients popover still names a CLI session by its participant ("local") when the client sends no name.
5. The Fleet panel exists only where the fleet coordinator is on (`fleet.enabled`, server profile); elsewhere the
   palette has no Fleet entry rather than a guided off state.
