import { Deferred, Effect, Exit, Option, Scope, SynchronizedRef } from 'effect'
import type { ChildProcessHandle } from 'effect/process/ChildProcessSpawner'
import type { SandboxUnavailable } from './contracts.ts'

/** One child that is started but has not been given a program yet, and the scope that owns it. */
export interface IdleChild {
  readonly handle: ChildProcessHandle
  readonly scope: Scope.Closeable
}

type State =
  | { readonly _tag: 'empty' }
  | { readonly _tag: 'starting'; readonly ready: Deferred.Deferred<Option.Option<IdleChild>> }
  | { readonly _tag: 'ready'; readonly child: IdleChild }

export interface Prestart {
  /** The idle child's pid: waits for a spawn already under way, `None` while the slot is empty or its spawn failed. */
  readonly pid: Effect.Effect<Option.Option<number>>
  /** Takes the ready child when it still runs, and starts its replacement; `None` means the caller spawns cold. */
  readonly claim: Effect.Effect<Option.Option<IdleChild>>
}

/**
 * Keeps at most one sandbox child started. A claimed child runs exactly one program: the program's scope closes the
 * child's little scope and kills it, and a replacement starts in the background, so two programs never share a process.
 * The slot lives in the caller's scope (the plugin setup scope): unload, reload or dispose kills an unclaimed child.
 *
 * Not `effect/Pool`: a pool blocks a second caller until an item is free and recycles items, while this must be a
 * non-blocking "take it if ready, else spawn cold" and every child is used once.
 */
export const makePrestart: (options: {
  readonly spawn: Effect.Effect<ChildProcessHandle, SandboxUnavailable, Scope.Scope>
}) => Effect.Effect<Prestart, never, Scope.Scope> = Effect.fn('prestart setup')(function* (options) {
  const owner = yield* Effect.scope
  const state = yield* SynchronizedRef.make<State>({ _tag: 'empty' })
  const alive = (handle: ChildProcessHandle) => handle.isRunning.pipe(Effect.orElseSucceed(() => false))
  const empty: State = { _tag: 'empty' }

  /** Moves the slot to `starting` and hands back its ready signal, unless a child is already there or on its way. */
  const begin = Effect.gen(function* () {
    const ready = yield* Deferred.make<Option.Option<IdleChild>>()
    return yield* SynchronizedRef.modify(state, current =>
      current._tag === 'empty' ? [Option.some(ready), { _tag: 'starting', ready } as const] : [Option.none(), current],
    )
  })

  /**
   * The spawn half: forked into the owner scope, it owns a child scope forked from it. A failed spawn resets the slot
   * to `empty` and records its error on the `sandbox prestart` span; the next claim tries cold instead.
   */
  const settle = (ready: Deferred.Deferred<Option.Option<IdleChild>>) =>
    Effect.gen(function* () {
      const child = yield* Effect.gen(function* () {
        const scope = yield* Scope.fork(owner)
        const handle = yield* options.spawn.pipe(
          Effect.provideService(Scope.Scope, scope),
          Effect.onError(() => Scope.close(scope, Exit.void).pipe(Effect.ignore)),
        )

        return { handle, scope }
      }).pipe(
        Effect.tap(child => Effect.annotateCurrentSpan({ 'sandbox.pid': Number(child.handle.pid) })),
        Effect.withSpan('sandbox prestart'),
      )
      yield* SynchronizedRef.set(state, { _tag: 'ready', child })
      yield* Deferred.succeed(ready, Option.some(child))
    }).pipe(
      Effect.onExit(exit =>
        Exit.isSuccess(exit)
          ? Effect.void
          : Effect.gen(function* () {
              yield* SynchronizedRef.update(state, (current): State => (current._tag === 'starting' && current.ready === ready ? { _tag: 'empty' } : current))
              yield* Deferred.succeed(ready, Option.none())
            }),
      ),
    )

  const refill = Effect.gen(function* () {
    const ready = yield* begin
    if (Option.isSome(ready)) yield* settle(ready.value).pipe(Effect.forkIn(owner))
  })

  const pid = Effect.gen(function* () {
    const current = yield* SynchronizedRef.get(state)
    if (current._tag === 'ready') return Option.some(Number(current.child.handle.pid))
    if (current._tag === 'empty') return Option.none<number>()
    const settled = yield* Deferred.await(current.ready)

    return Option.map(settled, child => Number(child.handle.pid))
  })

  const claim = Effect.gen(function* () {
    const taken = yield* SynchronizedRef.modifyEffect(state, current => {
      if (current._tag !== 'ready') return Effect.succeed([Option.none<IdleChild>(), current])
      return alive(current.child.handle).pipe(
        Effect.flatMap(running =>
          running
            ? Effect.succeed([Option.some(current.child), empty] as const)
            : Scope.close(current.child.scope, Exit.void).pipe(Effect.ignore, Effect.as([Option.none<IdleChild>(), empty] as const)),
        ),
      )
    })
    // Also refills after a dead child was dropped: the slot stays warm with one idle process, no retry loop.
    yield* refill

    return taken
  })

  // Eager start: setup starts the first child now, so not even the first program pays the process start.
  yield* refill

  return { pid, claim }
})
