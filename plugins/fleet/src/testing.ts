import { type CoordinatorOptions, makeCoordinator } from './coordinator.ts'
import { hostedFleetPlugin, type HostedFleetOptions } from './plugin.ts'

/**
 * The free-disk floor a test coordinator applies: 1 MiB. A test worker reports the free disk of its temporary home,
 * and CI and agent hosts often mount `/tmp` as a tmpfs (a CI host: 7.8 GB, half of it used by other runs), under the
 * 8 GiB production default: every worker was refused with PlacementFailed and 30 cases went red on main (2026-12-09).
 * A case about the floor itself passes its own value, which wins.
 */
const testFloorMb = 1

/** `makeCoordinator` for tests: the test floor unless the case names its own. */
export const makeTestCoordinator = (options: CoordinatorOptions) => makeCoordinator({ minFreeDiskBytes: testFloorMb * 1024 * 1024, ...options })

/** `hostedFleetPlugin` for tests: the test floor unless the case names its own. */
export const hostedTestFleetPlugin = (options: HostedFleetOptions) => hostedFleetPlugin({ minFreeDiskMb: testFloorMb, ...options })
