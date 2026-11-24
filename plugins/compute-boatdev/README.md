# @maocode/compute-boatdev

Compute provider `boatdev` (boat.dev-style hosted microVMs) for [@maocode/compute](../compute/README.md). **A stub:**
no vendor API client exists yet, so `compute.providers` lists it as not configured and `compute.provision` fails with
`ComputeNotConfigured` and a hint (use compute-ssh against a VM created there, or compute-docker).

Implementing it means filling `ComputeAdapter` (create a VM from an image carrying the worker, start it with the token in
its environment, delete it) against the vendor API. Enable with `fleet.compute.boatdev.enabled`. Test:
`test/stubs.test.ts` (also covers compute-firecracker). Tracked as plans/17 CP3.
