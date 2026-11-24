# @maocode/compute-firecracker

Compute provider `firecracker` (local Firecracker microVMs) for [@maocode/compute](../compute/README.md). **A stub:**
listed as not configured; provisioning fails with `ComputeNotConfigured` and a hint. Firecracker needs Linux with KVM;
an implementation would boot a rootfs carrying the worker, pass the token through the VM's MMDS or a vsock, and tear
the VM down on destroy. Enable with `fleet.compute.firecracker.enabled`. Tested by
`plugins/compute-boatdev/test/stubs.test.ts`. Tracked as plans/17 CP3.
