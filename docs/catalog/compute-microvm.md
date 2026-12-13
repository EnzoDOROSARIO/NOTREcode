---
readme: plugins/compute-microvm/README.md
---

Compute providers `microvm` (microVMs or isolated containers on hosts you own) and `microvm-cloud` (Microsandbox managed cloud). Off by default.

## Use cases

1. **Self-hosted sandboxes**: each machine is a microVM on this machine or a host reached over ssh.
2. **Managed microVMs**: `microvm-cloud` rents them instead.

## Key settings

1. `compute-microvm.hosts`: the hosts microVMs start on (this machine, or one reached over ssh).
2. `compute-microvm.engines`: which microVM engines to try, in order.
3. `compute-microvm.isolation`: how strongly a machine is isolated from its host.
4. `compute-microvm.cloud`: the Microsandbox managed cloud, for `microvm-cloud`.
