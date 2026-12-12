# Host panel machine picker and fleet host rename/forget (2026-12-06)

The r28 fleet gaps ([fleet-and-clients-2026-12-05.md](fleet-and-clients-2026-12-05.md#gaps-left) items 1 and 3, and
[plans/31](../../plans/31-deferred.md) "Host panel: pick a paired host"): the Host panel read this machine only, a fleet
host could not be renamed or removed, and a `notre op run --remote fleet.run` from a turn showed "Busy" with no thread.
Method: the `replicate-best` skill. Anything recalled rather than seen is marked _(recall)_.

## References

### Grafana node dashboards: the instance variable

Seen: [Node Exporter Full](https://grafana.com/grafana/dashboards/1860-node-exporter-full/) and its hostname fork
[10242](https://grafana.com/grafana/dashboards/10242-node-exporter-full/) ("Change list of host from instance (IP
address) to hostname. So more readable."); a self-hoster's description of the same "host dropdown on the top that allows
me to filter all of the visualizations to a specific host"
([r/selfhosted](https://www.reddit.com/r/selfhosted/comments/1c8uhde/grafana_how_to_change_the_host_a_visualization_is/)).

1. One dropdown at the top right of the dashboard picks the machine; every panel below reads it.
2. The list names machines by hostname, not address (the fork exists for that alone).
3. The pick is a URL parameter (`var-instance=`), so a link opens that machine _(recall)_.

### Netdata Cloud: the node filter and node states

Seen: [Node filter](https://learn.netdata.cloud/docs/dashboards-and-charts/node-filter),
[Node states](https://learn.netdata.cloud/docs/netdata-cloud/node-states-and-transitions).

1. Nodes are grouped Live, Stale and Offline; an offline node "is disconnected and has no data available".
2. An offline node is still listed and can be removed by hand; it is never silently dropped.
3. Selecting an unreachable node shows that state instead of empty charts _(recall)_.

### Tailscale admin console: rename and remove a machine

Seen: [the Machines filter docs](https://tailscale.com/docs/features/access-control/device-management/how-to/filter) (from
the fleet research); the `⋯` menu's Edit machine name and Remove, the remove dialog naming what goes _(recall)_.

## Element by element

| Element                  | Best at it         | notrecode before               | Verdict                                                                                 |
| ------------------------ | ------------------ | ------------------------------ | --------------------------------------------------------------------------------------- |
| Machine picker in header | Grafana            | none (this machine only)       | Copy: the kit Select at the header's right, beside Pause; hidden when only one machine  |
| Named by hostname        | Grafana fork 10242 | ids                            | Copy: the paired grant's host name; a fleet host's own name when set                    |
| Pick in the URL          | Grafana            | none                           | Copy: `p.host-monitor.host`, pushed on a pick, read on Back/Forward                     |
| Unreachable is a state   | Netdata            | a red error with a server hint | Copy: "<name> is not reachable: <error>" with the step and Retry; polling stops         |
| A machine with no data   | Netdata offline    | n/a                            | Adapt: a fleet worker says it is not readable, what it last reported and how to pair it |
| Rename                   | Tailscale          | id only                        | Copy: a Name field in the row's disclosure; the id stays beside the name in mono        |
| Remove with what goes    | Tailscale          | none                           | Copy: Forget host… previews inline (note, weight, pause, join tokens), Forget or Cancel |

## What none of them do that notrecode needs

1. Forget is an operation every channel shares (`fleet.hostForget`, `notre fleet host-forget`), previewing without
   `confirm` (golden rule 17), refusing a connected host with the drain command, revoking the join tokens bound to it.
2. The thread a CLI fleet run works for is a label on `fleet.run`, filled from `$NOTRE_THREAD_ID` by `notre fleet run` and
   `notre ops run`, never a header-supplied invocation scope (which would also pick thread-scoped contributions).

## Gaps left

1. A fleet worker answers no reading: it would need the worker to sample and report, or the machine to be paired.
2. `host.kill` on a paired host and a `host` grant issued by pairing stay open (plans/31).
3. The picker has no grouping (Live / Offline) yet; with a handful of machines a flat list reads fine.
