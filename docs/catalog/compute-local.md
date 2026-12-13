---
readme: plugins/compute-local/README.md
---

Compute provider `local`: each machine is a directory on this machine and a fleet worker process, for tests and a single-machine setup. Off by default.

## Use cases

1. **Try compute without a cloud**: provision and release workers on this machine.
2. **Test the fleet end to end**: a local machine runs the same worker a remote one does.

## Key settings

1. `compute-local.homeRoot`: where each machine's directory goes.
2. `compute-local.nodePath`: the Node that runs the worker (default this one).
