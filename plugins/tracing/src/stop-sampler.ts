// oxlint-disable-next-line no-restricted-imports -- a thread started from text, to look at the server's one thread while that thread is held; no Effect service does that
import { Worker } from 'node:worker_threads'
import { Effect, Option, Schema } from 'effect'
import { millisPerWait } from './stop-causes.ts'
import { type StopSeen, StopSkipped } from './stops-contracts.ts'

/** The program that takes the picture: the process id goes before `args`. */
export interface SamplerCommand {
  readonly command: string
  readonly args: ReadonlyArray<string>
  /**
   * How long one counted wait may explain. Default: the `millisPerWait` of the causes. Linux counts each wake of the second thread
   * as a wait too, macOS does not, so a program that runs on both sets 0: then waits explain nothing.
   */
  readonly millisPerWait?: number
}

/**
 * One picture of every thread, on standard output, so no file is ever written. Only macOS has this program, and it needs no
 * rights beyond the server's own. Duration 0 is one single picture; one second of them would hold the server for longer.
 */
const macSampler: SamplerCommand = { command: '/usr/bin/sample', args: ['0', '10', '-file', '/dev/stdout'] }

export const samplerFor = (platform: string): SamplerCommand | null => (platform === 'darwin' ? macSampler : null)

/** Why the watching ended for good: the pictures or the time are used up, or the thread fell behind after it asked for one. */
export const WatchEnd = Schema.Literals(['pictures', 'time', 'late'])
export type WatchEnd = typeof WatchEnd.Type

/** What the thread says: of one stop, that it asks for a picture now, or that it is done. */
const Said = Schema.Union([
  Schema.Struct({
    key: Schema.Int,
    lateMs: Schema.Finite,
    skipped: Schema.NullOr(StopSkipped),
    picture: Schema.NullOr(Schema.Struct({ afterMs: Schema.Finite, tookMs: Schema.Finite, lateMs: Schema.Finite, text: Schema.String })),
  }),
  Schema.Struct({ asked: Schema.Literal(true) }),
  Schema.Struct({ ended: WatchEnd }),
])
const decodeSaid = Schema.decodeUnknownOption(Said)

/**
 * The thread's whole program, as text: a bundle has no second file to find. It loads nothing but Node's own modules.
 *
 * The server writes the time of its last look into shared memory. The thread wakes every `every` ms; when the last look is
 * `silence` ms old it decides once whether this stop gets a picture. It gets none when the thread itself woke late since the
 * stop began (then the machine stood still, not the server alone), when the process computed for half of the time, or when it
 * waited as often as one that reads the disk: those causes are known without a picture. If the thread is late for more than
 * `lateLimit` ms after it asked for a picture, the picture may have held the whole process, and it takes no other one.
 */
export const samplerProgram = `
const { spawn } = require('node:child_process')
const { parentPort, workerData } = require('node:worker_threads')
const { every, silence, tick, pid, sampler, perHour, left, endsIn, millisPerWait, lateLimit } = workerData
const looked = new BigInt64Array(workerData.looked)
const now = () => Number(process.hrtime.bigint()) / 1e6
const hour = 3600000
const born = now()
let started = workerData.ages.map(age => born - age)
let remaining = left
let late = []
let asked = []
let child
let picture
let ended
let begun = { look: 0 }
let decided = { look: 0, skipped: null }
let last = born
const lateWithin = (from, to) => late.reduce((sum, one) => sum + Math.max(0, Math.min(to, one.to) - Math.max(from, one.from)), 0)
const end = why => {
  if (ended !== undefined) return
  ended = why
  parentPort.postMessage({ ended: why })
}
const take = (look, at) => {
  let text = ''
  let taken
  let over = false
  started.push(at)
  remaining -= 1
  picture = undefined
  parentPort.postMessage({ asked: true })
  const running = spawn(sampler.command, [String(pid), ...sampler.args], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000, killSignal: 'SIGKILL' })
  child = running
  running.stdout.setEncoding('utf8')
  running.stdout.on('data', part => { if (text.length < 400000) text += part })
  // It says so once the picture is taken; reading the names comes after, and the server runs again by then.
  running.stderr.on('data', part => { if (String(part).includes('completed')) taken ??= now() })
  const close = () => {
    if (over) return
    over = true
    child = undefined
    picture = { look, at, closed: now(), took: (taken ?? now()) - at, text }
  }
  running.on('error', close)
  running.on('close', close)
}
const skip = (look, at) => {
  if (lateWithin(look, at) > 0) return 'late'
  const passed = at - begun.at
  const used = process.resourceUsage()
  const cpu = (used.userCPUTime + used.systemCPUTime - begun.used.userCPUTime - begun.used.systemCPUTime) / 1000
  if (cpu * 2 >= passed) return 'known'
  if ((used.voluntaryContextSwitches - begun.used.voluntaryContextSwitches) * millisPerWait >= passed - cpu) return 'known'
  started = started.filter(one => at - one < hour)
  return started.length < perHour ? null : 'limit'
}
const timer = setInterval(() => {
  const at = now()
  if (at - last >= 2 * every) late = [...late.slice(-200), { from: last + every, to: at }]
  last = at
  const look = Number(Atomics.load(looked, 0)) / 1e6
  if (look !== begun.look) begun = { look, at, used: process.resourceUsage() }
  if (at - born >= endsIn) end('time')
  const askedAt = child === undefined ? picture?.at : started.at(-1)
  // Until it ended, and a turn longer: a thread that was held to the end is late only on its next turn.
  if (askedAt !== undefined && lateWithin(askedAt, child === undefined ? picture.closed + every : at) > lateLimit) end('late')
  if (ended === undefined && sampler !== null && child === undefined && look !== 0 && look !== decided.look && at - look >= silence) {
    decided = { look, skipped: skip(look, at) }
    if (decided.skipped === null) take(look, at)
  }
  if (child !== undefined) return
  for (const { key, from, to } of asked.splice(0)) {
    const own = picture !== undefined && picture.look === from
    parentPort.postMessage({
      key,
      lateMs: lateWithin(from + tick, to),
      skipped: decided.look === from ? decided.skipped : null,
      picture: own ? { afterMs: picture.at - from - tick, tookMs: picture.took, lateMs: lateWithin(picture.at, picture.closed + every), text: picture.text } : null,
    })
    if (own) picture = undefined
  }
  if (remaining <= 0) end('pictures')
  // The last picture waits for the server to look again; if that was no stop, nobody asks for it.
  if (ended === undefined || (picture !== undefined && at - picture.closed < 10000)) return
  clearInterval(timer)
  parentPort.close()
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

/** More than this and the picture may have held the whole process: the worst one measured held it 40.5 ms (m1, 2026-12-25). */
const lateLimitMillis = 100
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
  /** Pictures it may still take, whatever the hour. */
  readonly left: number
  /** After this long it takes none any more and ends. */
  readonly endsInMillis: number
  /** The server's one thread is told, as soon as it answers again, of each picture asked for and of the end of the watching. */
  readonly onAsked?: () => void
  readonly onEnd?: (why: WatchEnd) => void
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
      const thread = new Worker(samplerProgram, {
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
          left: options.left,
          endsIn: options.endsInMillis,
          millisPerWait: options.sampler?.millisPerWait ?? millisPerWait,
          lateLimit: lateLimitMillis,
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
        const answer = Option.getOrUndefined(decodeSaid(message))
        if (answer === undefined) return
        if ('asked' in answer) return options.onAsked?.()
        if ('ended' in answer) return options.onEnd?.(answer.ended)
        const tell = waiting.get(answer.key)
        waiting.delete(answer.key)
        const { picture } = answer
        const names = picture === null ? null : namesIn(picture.text)
        tell?.({
          lateMs: Math.round(answer.lateMs),
          skipped: answer.skipped,
          sample:
            picture === null || names === null
              ? null
              : {
                  afterMs: Math.max(0, Math.round(picture.afterMs)),
                  tookMs: Math.max(0, Math.round(picture.tookMs)),
                  lateMs: Math.round(picture.lateMs),
                  ...names,
                },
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
