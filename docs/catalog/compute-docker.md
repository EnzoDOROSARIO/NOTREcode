---
readme: plugins/compute-docker/README.md
---

Compute provider `docker`: a fleet worker in a container per machine on the local daemon (Docker, OrbStack). Off by default.

## Use cases

1. **Isolated workers on one machine**: each machine is its own container, removed on release.
2. **A pinned toolchain**: the image carries the tools a run needs.
3. **Give the container what a run needs**: `compute-docker.runArgs` adds `docker run` arguments, such as a mounted cache or a resource limit.

## Key settings

1. `compute-docker.dockerPath`: the absolute path of the docker CLI.
2. `compute-docker.image`: the image each container runs.
3. `compute-docker.runArgs`: extra `docker run` arguments.
