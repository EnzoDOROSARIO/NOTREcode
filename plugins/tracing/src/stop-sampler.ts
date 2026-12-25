// oxlint-disable-next-line no-restricted-imports -- a thread started from text, to look at the server's one thread while that thread is held; no Effect service does that
import { Worker } from 'node:worker_threads'
import { Effect, Option, Schema } from 'effect'
import type { StopSeen } from './stops-contracts.ts'

/** The program that takes the picture: the process id goes before `args`. */
export interface SamplerCommand {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

/**
 * One picture of every thread, on standard output, so no file is ever written. Only macOS has this program, and it needs no
 * rights beyond the server's own. Duration 0 is one single picture; one second of them would hold the server for longer.
 */
const macSampler: SamplerCommand = { command: '/usr/bin/sample', args: ['0', '10', '-file', '/dev/stdout'] }

export const samplerFor = (platform: string): SamplerCommand | null => (platform === 'darwin' ? macSampler : null)

/** What the thread says of one stop. */
const Answer = Schema.Struct({
  key: Schema.Int,
  lateMs: Schema.Finite,
  limited: Schema.Boolean,
  picture: Schema.NullOr(Schema.Struct({ afterMs: Schema.Finite, tookMs: Schema.Finite, text: Schema.String })),
})
const decodeAnswer = Schema.decodeUnknownOption(Answer)

/**
 * The thread's whole program, as text: a bundle has no second file to find. It loads nothing but Node's own modules.
 *
 * The server writes the time of its last look into shared memory. The thread wakes every `every` ms; when the last look is
 * `silence` ms old it has the picture taken, once per stop. It also notes each time it woke late itself: if the whole
 * machine stood still, both were late, and the stop is not the server's doing. After waking late it waits one more turn
 * before it looks, so that a stop that is over is not taken for one that goes on.
 */
const program = `
const { spawn } = require('node:child_process')
const { parentPort, workerData } = require('node:worker_threads')
const { every, silence, tick, pid, sampler, perHour } = workerData
const looked = new BigInt64Array(workerData.looked)
const now = () => Number(process.hrtime.bigint()) / 1e6
const hour = 3600000
let started = workerData.ages.map(age => now() - age)
let late = []
let asked = []
let child
let picture
let handled = 0
let limited = 0
let last = now()
const take = (look, at) => {
  let text = ''
  let taken
  let over = false
  const running = spawn(sampler.command, [String(pid), ...sampler.args], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000, killSignal: 'SIGKILL' })
  child = running
  running.stdout.setEncoding('utf8')
  running.stdout.on('data', part => { if (text.length < 400000) text += part })
  // It says so once the picture is taken; reading the names comes after, and the server runs again by then.
  running.stderr.on('data', part => { if (String(part).includes('completed')) taken ??= now() })
  const end = () => {
    if (over) return
    over = true
    child = undefined
    picture = { look, afterMs: at - look - tick, tookMs: (taken ?? now()) - at, text }
  }
  running.on('error', end)
  running.on('close', end)
}
const timer = setInterval(() => {
  const at = now()
  const gap = at - last
  if (gap >= 2 * every) late = [...late.slice(-200), { from: last + every, to: at }]
  last = at
  const look = Number(Atomics.load(looked, 0)) / 1e6
  if (sampler !== null && child === undefined && look !== 0 && look !== handled && gap < 2 * every && at - look >= silence) {
    handled = look
    started = started.filter(one => at - one < hour)
    if (started.length < perHour) {
      started.push(at)
      take(look, at)
    } else limited = look
  }
  if (child !== undefined) return
  for (const { key, from, to } of asked.splice(0)) {
    const lateMs = late.reduce((sum, one) => sum + Math.max(0, Math.min(to, one.to) - Math.max(from + tick, one.from)), 0)
    const seen = picture !== undefined && picture.look === from ? { afterMs: picture.afterMs, tookMs: picture.tookMs, text: picture.text } : null
    parentPort.postMessage({ key, lateMs, limited: limited === from, picture: seen })
  }
}, every)
parentPort.on('message', message => {
  if ('key' in message) return void asked.push(message)
  clearInterval(timer)
  if (child === undefined) process.exit()
  // Waited for: a child nobody collects stays in the system's list until the server ends.
  child.on('close', () => process.exit())
  child.on('error', () => process.exit())
  child.kill('SIGKILL')
})
`

const maxNames = 12
const maxThreads = 8
const maxNameLength = 120
/** What a thread with nothing to do stands in. */
const idle = /^(?:kevent\d*|kevent_\w+|__psynch_cvwait|__workq_kernreturn|mach_msg\w*|semaphore_\w+|__semwait_signal|start_wqthread|thread_start)$/u

/** A function without its arguments, and the library it is in: `sqlite3_step (libsqlite3.dylib)`. */
const nameOf = (name: string, library: string) => {
  const [bare = ''] = name.replaceAll('(anonymous namespace)', 'anonymous').split('(')

  return { bare: bare.trim(), full: `${bare.trim()} (${library})`.slice(0, maxNameLength) }
}

/**
 * The names in one picture, innermost first: those of the server's one thread, and one line for each other thread that was
 * doing something. Nothing else of the text is kept: no addresses, no paths, no names of threads. `null` where there are none.
 */
export const namesIn = (text: string): Pick<NonNullable<StopSeen['sample']>, 'inside' | 'others'> | null => {
  const threads: Array<{ readonly main: boolean; readonly names: Array<ReturnType<typeof nameOf>> }> = []
  for (const line of text.split('\n')) {
    // The part after the call graph repeats the names, sorted another way.
    if (line.startsWith('Total number in stack')) break
    const thread = /^ {4}\d+ Thread_\w+(.*)$/u.exec(line)
    if (thread !== null) {
      threads.push({ main: thread[1]?.includes('com.apple.main-thread') === true, names: [] })
      continue
    }
    const call = /^ {4}[ +!:|]+\d+ (.+?) {2}\(in ([^)]+)\)/u.exec(line)
    if (call?.[1] !== undefined && call[2] !== undefined) threads.at(-1)?.names.unshift(nameOf(call[1], call[2]))
  }
  const own = threads.find(thread => thread.main)?.names ?? []
  if (own.length === 0) return null
  const busy = threads.filter(({ main, names }) => !main && names[0] !== undefined && !idle.test(names[0].bare))

  return {
    inside: own
      .filter(({ bare }) => !bare.startsWith('Builtins_'))
      .slice(0, maxNames)
      .map(({ full }) => full),
    others: busy.slice(0, maxThreads).map(({ names }) =>
      names
        .slice(0, 4)
        .map(({ bare }) => bare.slice(0, maxNameLength))
        .join(' < '),
    ),
  }
}

export interface StopSamplerOptions {
  readonly pid: number
  /** `null` where the system has no such program: then only the thread's own lateness is told. */
  readonly sampler: SamplerCommand | null
  /** The recorder looks this often; a stop begins when the next look is overdue. */
  readonly tickMillis: number
  /** How old the last look is when the picture is taken. */
  readonly silenceMillis: number
  /** How long ago each picture of the last hour was taken: a restart must not start the count again. */
  readonly agesMillis: ReadonlyArray<number>
  readonly perHour: number
  /** How often the thread wakes. Default 50. */
  readonly everyMillis?: number
}

export interface StopSampler {
  /** The server is alive now. With `seen`, the time since the last call was a stop, and what the thread saw of it is told there. */
  readonly look: (seen?: (what: StopSeen) => void) => void
}

/**
 * Watches the server's one thread from a thread of its own until the scope closes, which also ends a picture being taken.
 * If the thread fails, stops are recorded as before, without what it would have seen.
 */
export const makeStopSampler = Effect.fn('stop sampler make')(function* (options: StopSamplerOptions) {
  const looked = new BigInt64Array(new SharedArrayBuffer(8))
  const waiting = new Map<number, (what: StopSeen) => void>()
  let key = 0
  let alive = true
  const { worker } = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const thread = new Worker(program, {
        eval: true,
        name: 'stop-sampler',
        workerData: {
          looked: looked.buffer,
          pid: options.pid,
          sampler: options.sampler,
          tick: options.tickMillis,
          silence: options.silenceMillis,
          ages: options.agesMillis,
          perHour: options.perHour,
          every: options.everyMillis ?? 50,
        },
        // No preload of the server's: it only needs Node itself.
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 16, maxYoungGenerationSizeMb: 2 },
      })
      const { promise: ended, resolve } = Promise.withResolvers<void>()
      const end = () => {
        alive = false
        waiting.clear()
        resolve()
      }
      thread.on('error', end)
      thread.on('exit', end)
      thread.on('message', message => {
        const answer = Option.getOrUndefined(decodeAnswer(message))
        if (answer === undefined) return
        const tell = waiting.get(answer.key)
        waiting.delete(answer.key)
        const { picture } = answer
        const names = picture === null ? null : namesIn(picture.text)
        tell?.({
          lateMs: Math.round(answer.lateMs),
          limited: answer.limited,
          sample:
            picture === null || names === null
              ? null
              : { afterMs: Math.max(0, Math.round(picture.afterMs)), tookMs: Math.max(0, Math.round(picture.tookMs)), ...names },
        })
      })
      thread.unref()

      return { worker: thread, ended }
    }),
    ({ worker: thread, ended }) =>
      Effect.promise(() => {
        thread.ref()
        thread.postMessage({ end: true })

        return ended
      }),
  )
  const sampler: StopSampler = {
    look: seen => {
      const at = process.hrtime.bigint()
      const from = Atomics.exchange(looked, 0, at)
      if (seen === undefined || from === 0n || !alive) return
      key += 1
      waiting.set(key, seen)
      worker.postMessage({ key, from: Number(from) / 1e6, to: Number(at) / 1e6 })
    },
  }

  return sampler
})
