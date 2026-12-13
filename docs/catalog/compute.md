---
readme: plugins/compute/README.md
---

On-demand workers for the fleet: provision, list, fork and release machines through the provider adapters you enable, with idle release and the spawned capacity's cost recorded for budgets. Off by default.

## Use cases

1. **Workers when the fleet has none**: `fleet.run { labels }` provisions a matching machine when no connected worker carries the labels.
2. **Bounded cost**: an idle machine is released after `idleTtlMs`, and its cost counts against budgets.
3. **One lifecycle for every provider**: local, ssh, docker, Hetzner and microVM machines share the same operations.

## Key settings

1. `compute.idleTtlMs`: how long an idle machine lives before release.
2. `compute.enrollTimeoutMs`: how long a new machine may take to enroll its worker.
3. `compute.onDemand`: when `fleet.run` may provision a machine.
