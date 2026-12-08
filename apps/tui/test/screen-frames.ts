import { Effect, Ref } from 'effect'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { maskFrameText } from '../src/replay/frames.ts'
import { Canvas } from '../src/render/screen.ts'
import { foldMachine, type Seen } from './harness.ts'

/**
 * The frame drawn again with a temp root written `<scratch>`. The root's length depends on TMPDIR, so it is folded in the
 * model, before layout, where it can no longer move a wrap or a truncation: the snapshot is the same text on every machine.
 */
export const atScratch = (seen: Seen, root: string): string => {
  const fold = (text: string) => text.replaceAll(root, '<scratch>')
  const overlay = seen.model.overlay
  const redraw = (model: Seen['model']) => maskFrameText(Canvas.toPlainText(view(foldMachine(model) ?? model, darkTheme).screen))
  if (overlay._tag === 'OpResult') return redraw({ ...seen.model, overlay: { ...overlay, text: fold(overlay.text) } })
  if (overlay._tag === 'Screen')
    return redraw({ ...seen.model, overlay: { ...overlay, rows: overlay.rows.map(row => ({ ...row, label: fold(row.label), detail: fold(row.detail) })) } })
  return seen.text
}

/** Just what a wait needs: the newest frame the TUI drew, and the event the app code first answered an operation. */
interface Frames {
  readonly latest: Effect.Effect<Seen | null>
  readonly live: Effect.Effect<void>
}

const attempts = 400
const interval = '25 millis'

/**
 * Waits for the app code's first answer, then for a frame matching `predicate`. The first wait is the loop scheduling the
 * message it was handed and drawing what the answer changed; it is bounded by the test's own timeout, since a loop that
 * never answers never comes back. Only frames drawn after that answer are read, so a case never inspects the first frame
 * the built-in shell drew before `connect` and the kernel contracts loaded.
 */
export const liveFrameMatching = (frames: Frames, predicate: (seen: Seen) => boolean, what: string): Effect.Effect<Seen> =>
  Effect.andThen(
    frames.live,
    // The answer schedules the loop and a frame: one yield lets that fiber draw it before the first read.
    Effect.forEach(
      Array.from({ length: 400 }, () => Effect.yieldNow),
      () => Effect.void,
    ).pipe(Effect.andThen(frameMatching(frames, predicate, what))),
  )

/**
 * Waits for a frame matching `predicate` by reading the newest one, and dies with the last frame drawn after ten seconds.
 * `frames.until` subscribes to the frame ref instead, and a subscription that cannot be interrupted never times out: a
 * failing wait then hangs until the test's own timeout, without the frame that would explain it.
 */
export const frameMatching = (frames: Frames, predicate: (seen: Seen) => boolean, what: string): Effect.Effect<Seen> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const seen = yield* frames.latest
      if (seen !== null && predicate(seen)) return seen
      yield* Effect.sleep(interval)
    }
    const seen = yield* frames.latest
    return yield* Effect.die(new Error(`no frame showing ${what} after ${(attempts * 25) / 1000} s; last frame:\n${seen?.text ?? '(none)'}`))
  })

/**
 * Waits until the operations the TUI really called number at least `count`, and dies naming the last one it saw: an action
 * whose reload draws the same frame (a list that did not change) still proves its kernel call this way.
 */
export const callsUntil = <A>(calls: Ref.Ref<ReadonlyArray<A>>, count: number, what: string): Effect.Effect<ReadonlyArray<A>> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const all = yield* Ref.get(calls)
      if (all.length >= count) return all
      yield* Effect.sleep(interval)
    }
    const all = yield* Ref.get(calls)
    return yield* Effect.die(new Error(`no ${what} after ${(attempts * 25) / 1000} s; the calls were:\n${all.map(call => JSON.stringify(call)).join('\n')}`))
  })
