---
readme: plugins/compute-hetzner/README.md
---

Compute provider `hetzner`: a Hetzner Cloud server per machine, booted with cloud-init that starts the fleet worker; release deletes the server. Off by default.

## Use cases

1. **Rent capacity by the hour**: provision a server for a heavy run and release it when idle.
2. **Workers far from this machine**: the server dials back to the coordinator URL.
3. **Size and place each machine**: `compute-hetzner.serverType` and `location` choose what a machine rents and where.

## Key settings

1. `compute-hetzner.token`: the API token, as a secret reference.
2. `compute-hetzner.serverType` and `location`: what to rent and where.
3. `compute-hetzner.coordinatorUrl`: the URL the worker dials.
