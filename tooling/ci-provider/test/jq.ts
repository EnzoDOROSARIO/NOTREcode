import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * Whether this host's PATH can run `jq`, read once at collection time. The lane picker shells every JSON reading through
 * `jq` and its own guard names the install step (exit 2) on an image without it; the GitHub and CircleCI images ship it,
 * while a fleet shard host may not (emi-wsl has none), where the lane tests say so and skip instead of turning a whole
 * unit project red. `false` keeps the tests running, a string is the reason `describe.skipIf` prints.
 */
export const jqAbsent = await Effect.runPromise(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make('bash', ['-c', 'command -v jq'], {
        stdin: 'ignore',
        // The same PATH the lane script gets from the tests: the caller's own, nothing added.
        extendEnv: false,
        env: { PATH: process.env.PATH ?? '' },
      }),
    )
    const found = yield* Stream.mkString(Stream.decodeText(handle.stdout))
    const answered = (yield* handle.exitCode) === 0 && found.trim() !== ''

    return answered ? false : 'the ci lane picker reads its allowances through jq and this host has none on PATH; install it (nix shell nixpkgs#jq)'
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
