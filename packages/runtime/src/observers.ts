import { type Contribution, type EachContribution } from '@notrecode/kernel/contribution'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { type Duration, Effect, Latch, Ref } from 'effect'

const quietTurns = 32

/**
 * The kernel detaches `observe` taps from the call they observe, so a one-shot command can close SQLite while a tap
 * still writes (the inbox's row for the run that just finished is then lost, with a warning on stderr). This wrapper
 * counts the plugin's running taps and, when its generation scope closes (before the storage the runtime provides),
 * waits for them to settle, bounded by `timeout`. The plugin itself is unchanged.
 */
export const drainObserversOnClose = <R>(plugin: Plugin<R>, options: { readonly timeout: Duration.Input }): Plugin<R> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.gen(function* () {
      const running = yield* Ref.make(0)
      const idle = yield* Latch.make(true)
      const tracked = <E, Requirements>(tap: Effect.Effect<void, E, Requirements>) =>
        Effect.acquireUseRelease(
          Ref.updateAndGet(running, count => count + 1).pipe(Effect.tap(count => (count === 1 ? idle.close : Effect.void))),
          () => tap,
          () => Ref.updateAndGet(running, count => count - 1).pipe(Effect.tap(count => (count === 0 ? idle.open : Effect.void))),
        )
      // A tap is forked when the observed call returns; a call still finishing while the runtime closes forks its tap a
      // few scheduler turns later. Settled means no tap ran across `quietTurns` consecutive turns, bounded by `timeout`.
      const settled = Effect.gen(function* () {
        let quiet = 0
        while (quiet < quietTurns) {
          yield* idle.await
          yield* Effect.yieldNow
          quiet = (yield* Ref.get(running)) === 0 ? quiet + 1 : 0
        }
      })
      const contributions = yield* plugin.setup
      // Registered after the plugin's own setup, so it runs before the plugin's finalizers release what the taps use.
      yield* Effect.addFinalizer(() => settled.pipe(Effect.timeoutOption(options.timeout), Effect.asVoid))

      return contributions.map((contribution): Contribution | EachContribution => {
        if (!('spec' in contribution) || contribution.spec.phase !== 'observe') return contribution
        const tap = contribution.spec.tap
        return { operationId: contribution.operationId, spec: { ...contribution.spec, tap: event => tracked(tap(event)) } }
      })
    }),
  })
