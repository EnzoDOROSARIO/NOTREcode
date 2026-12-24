/**
 * The TUI's frame cost on a long transcript: what one `view(model, theme)` and one `Paint.frame` diff cost while a reply
 * streams, and what a keystroke costs when it lands mid-stream.
 *
 *   node --expose-gc verification/bench/tui-frame/frame.ts [--messages 500] [--width 120] [--height 40] [--frames 40]
 *
 * Seeds a model with `messages` messages in the shape of a long real history (each an agent step: a paragraph, a tool
 * call and its result; every eighth a human turn), then measures, per frame:
 *
 * - `viewMs`: `view()` alone — derive the timeline items, wrap every row, build the screen, collect the hits.
 * - `paintMs`: the diff against the previous screen (`Paint.frame`), which is what the terminal is written with.
 * - `frameMs`: both, which is the loop's render().
 * - `heapPerFrameBytes`: heap a frame keeps after a collection, so garbage a frame leaves behind shows up.
 * - `keystrokeMs`: one typed character through `Update.apply` (a plain key) plus a whole frame, while a reply streams.
 * - `deltaMs`: one streamed delta more of `live.text` plus a whole frame — the cost of streaming while the reader types.
 *
 * JSON one line, no timing assertion. Pin the CPU (`taskset -c 12-15`) and compare medians of several runs.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Stdio } from 'effect'
import type { Message } from '../../../plugins/threads/src/contracts.ts'
import { step } from '../../../apps/tui/src/app/loop.ts'
import { TuiModel, type Model } from '../../../apps/tui/src/app/model.ts'
import { darkTheme } from '../../../apps/tui/src/app/theme.ts'
import { view } from '../../../apps/tui/src/app/view.ts'
import { Paint } from '../../../apps/tui/src/render/paint.ts'
import type { Screen } from '../../../apps/tui/src/render/screen.ts'

interface Options {
  readonly messages: number
  readonly width: number
  readonly height: number
  readonly frames: number
  readonly json: boolean
}

const parse = (args: ReadonlyArray<string>): Options => {
  const value = (flag: string, fallback: number) => {
    const index = args.indexOf(flag)
    const parsed = Number(index === -1 ? undefined : args[index + 1])
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
  }
  return {
    messages: value('--messages', 500),
    width: value('--width', 120),
    height: value('--height', 40),
    frames: value('--frames', 40),
    json: args.includes('--json'),
  }
}

const at = (index: number) => 1_700_000_000_000 + index

const human = (index: number): Message => ({
  id: `m${index}`,
  thread: 't',
  seq: index,
  author: { id: 'you', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: `c${index}`,
  at: at(index),
  parts: [{ _tag: 'Text', text: `look at ${index % 7} and tell me what breaks when the queue drains under load` }],
})

const agent = (index: number): Message => ({
  id: `m${index}`,
  thread: 't',
  seq: index,
  author: { id: 'agent:demo', kind: 'agent', installation: null },
  onBehalfOf: null,
  correlationId: `c${index}`,
  at: at(index),
  parts: [
    {
      _tag: 'Text',
      text: Array.from(
        { length: 6 },
        (_, line) =>
          `Paragraph ${line} of step ${index}: the queue drains here, one row at a time, and this sentence is long enough to wrap at a narrow width.`,
      ).join('\n\n'),
    },
    { _tag: 'ToolCall', callId: `call-${index}`, tool: 'read_file', input: { path: `apps/tui/src/app/step-${index}.ts` } },
    { _tag: 'ToolResult', callId: `call-${index}`, output: `export const step = ${index}\n`, isError: false },
  ],
})

/** A thread of `count` messages: an agent step each, a human turn every eighth. */
const history = (count: number): ReadonlyArray<Message> => Array.from({ length: count }, (_, index) => (index % 8 === 0 ? human(index) : agent(index)))

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((left, right) => left - right)
  return Math.round((sorted[Math.floor(sorted.length / 2)] ?? 0) * 100) / 100
}

const heap = () => {
  globalThis.gc?.()
  return Number(globalThis.process.memoryUsage().heapUsed)
}

const program = Effect.gen(function* () {
  const options = parse(yield* (yield* Stdio.Stdio).args)
  const messages = history(options.messages)
  const base: Model = {
    ...TuiModel.initial({ width: options.width, height: options.height, channel: 'local' }),
    connection: 'ready',
    me: 'you',
    selected: 't',
    messages,
    run: { runId: 'run-1', state: 'running', step: 1 },
    live: { runId: 'run-1', step: 1, text: '', calls: [] },
  }

  // Stream the tail in one delta at a time, the way a reply arrives, and type between deltas.
  const words = Array.from({ length: 400 }, (_, index) => `w${index} `)
  let model = base
  const views: Array<number> = []
  const paints: Array<number> = []
  const deltas: Array<number> = []
  const keystrokes: Array<number> = []
  const heaps: Array<number> = []
  let previous: Screen | undefined
  let cursor: { readonly x: number; readonly y: number } | null = null

  // One frame before the measuring starts, so the first sample pays no warm-up.
  const first = view(model, darkTheme)
  previous = first.screen
  cursor = first.cursor

  const before = heap()
  for (let frame = 0; frame < options.frames; frame++) {
    model = { ...model, live: { ...model.live, text: model.live.text + (words[frame % words.length] ?? '') } }

    const viewStarted = performance.now()
    const drawn = view(model, darkTheme)
    views.push(performance.now() - viewStarted)

    const paintStarted = performance.now()
    Paint.frame({ previous, next: drawn.screen, depth: '256', cursor: drawn.cursor, previousCursor: cursor })
    paints.push(performance.now() - paintStarted)
    previous = drawn.screen
    cursor = drawn.cursor

    const deltaCount = frame + 1
    deltas.push(views[views.length - 1] ?? 0)

    // A keystroke that lands mid-stream: one update for a printable key, then the frame it causes.
    const keyStarted = performance.now()
    const next = step(model, { _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text: 'x' } } }, [])
    model = next.model
    view(model, darkTheme)
    keystrokes.push(performance.now() - keyStarted)

    heaps.push(heap())
    if (deltaCount === options.frames) break
  }
  const after = heaps.at(-1) ?? before
  const perFrame = Math.round((after - before) / Math.max(1, options.frames))

  const result = {
    messages: options.messages,
    width: options.width,
    height: options.height,
    frames: options.frames,
    viewMs: median(views),
    paintMs: median(paints),
    frameMs: Math.round((median(views) + median(paints)) * 100) / 100,
    deltaMs: median(deltas),
    keystrokeMs: median(keystrokes),
    heapPerFrameBytes: perFrame,
  }
  if (options.json) yield* Console.log(JSON.stringify(result))
  else
    yield* Console.log(
      [
        `${options.messages} messages at ${options.width}×${options.height}: ${result.frameMs} ms a frame (view ${result.viewMs}, paint ${result.paintMs})`,
        `streamed delta ${result.deltaMs} ms · keystroke mid-stream ${result.keystrokeMs} ms · ${result.heapPerFrameBytes} B of heap kept per frame`,
      ].join('\n'),
    )

  return result
})

program.pipe(Effect.provide(NodeServices.layer), Effect.runPromise).catch(error => {
  console.error(error)
  globalThis.process.exitCode = 1
})
