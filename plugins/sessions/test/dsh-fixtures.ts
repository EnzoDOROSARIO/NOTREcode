import { Effect, FileSystem, Path, type Schema } from 'effect'

/**
 * A fake DSH home for the live view: one projection cache file per session and one event log, laid out as DSH lays them
 * (`.dsh/storages/session_projcache/sessions/<id>.json`, `.dsh/sessions/<folder slug>/<id>/session.v4.jsonl.zstd`).
 * Invented content only.
 */

/**
 * Three frames compressed by the zstd CLI (`zstd -19`, one per write, as DSH appends them): turn 1 of
 * `session-fixture-1` — an injected time line, the prompt (with a token to redact), a step with reasoning, text and a
 * `bash` call, its result, a job line and the closing answer.
 */
export const compressedLog = Uint8Array.from(
  atob(
    'KLUv/WQBAa0HAFKPLhlQeQM5UacCMBkjyC1FkRy6AODogVVU2VQIwHme3TCLkiCHURCXWxVlBS07nWveBzT7dq/Asw8+X+g4+0mhttVdzSscernpdHYRBFh3sf0cf4FvNxsDy7ePszlw7kZdaT/pL9X+zr/zKsMxm7NzA/YcnkVts7Z9axXO3W9a1AY9N+3H9vPQ4fCBs3P2Dtts0LA3DmPVlECUpaj9j+VvHVdNuxAch0/eS7BuU6RiF5t2592cPXdt/8pvMxYgcCYgoj0dBLjtB5mH0ktiFSaxXN0rrNgfEeuEUSrwdhVIQmak4ky7McZhpYKbNlfEeW/R1jQBE2r2mii1L/1kfQE9CADCzy0eQI9zHfAm2iDJU8K+1OALVYCksxTabdbgl3MZnq4JgBjjctNoHT4IGcyeEedwC3SRNyS6UbywgRgAYoyQ+HiH2511B3I6Te+5U32d2+1ESVCfl7BGru75JvB1iD3fmj6B9p7kWDPLeEEzZBEDF2ovYlbSTCszec/x9bZsPy855h7rwsd6u233nufbg5RtfjbrDlL9al1boWeBcEgomvWdWD8P65Xl51dS5p0G7bSZMevXl3LpVwEeIFBEUAJTO0IEQAIYJWlg5gDZ5xWCWoNwV9F5sgpemGBesSASzAIRL4UUgvtNV66J7QtWmSxrhFcBviflf/FBjwEAIEAg59UIF4ILBVrZ2JsotS/9ZIAAVQYA8kskGVBZB7miOSEm9Ff2OSXYMbdI7j9wRqacEALAvfcTN2ectkmfn6qFMZWHC90LUTBVGtgWaDAtZxYVbKAj7z/fIfflq2rVzVL2nvmu3HWTLp9t3sd5acxz3PaymK/e18jCFbWWtaErbWtZS4F7X0zNOE+bTpcHgSRKMc+a1ZfKfMf28hN73Naq2Bui7fo8c2J/DBUANgEknwGmlcuxOhyzQNVwOgvgngs2LSC0NH8UH4xTEIEI4BCY9xRvQaE6CIazss6F2wCUAcLfltk=',
  ),
  character => character.charCodeAt(0),
)

const encoder = new TextEncoder()

/**
 * One zstd frame holding `text` in raw (stored) blocks: what a writer that does not compress appends. A test builds the
 * frames DSH appends while the view follows the log, without a compressor.
 */
export const rawFrame = (text: string): Uint8Array => {
  const content = encoder.encode(text)
  const maxBlock = 128 * 1024
  const blocks: Array<Uint8Array> = []
  for (let at = 0; at < content.length || blocks.length === 0; at += maxBlock) {
    const chunk = content.subarray(at, at + maxBlock)
    const last = at + maxBlock >= content.length ? 1 : 0
    const header = last | (chunk.length << 3)
    blocks.push(Uint8Array.of(header & 0xff, (header >> 8) & 0xff, (header >> 16) & 0xff), chunk)
  }
  // Magic, a descriptor with no content size, a 2 MiB window, then the blocks.
  return concat([Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x58), ...blocks])
}

export const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** One DSH event as its log line: what DSH writes, with the fields this view reads. */
interface DshEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: Schema.Json
}

export const line = (event: DshEvent): string => `${JSON.stringify(event)}\n`

/** Turn 2 of `session-fixture-1`: a relayed message, the prompt, an answer with an image part it does not draw, a compaction. */
export const turnTwo = [
  line({ type: 'turn/start', seq: 10, time: 1_764_000_010_000, data: { turn: 2 } }),
  line({
    type: 'user/message',
    seq: 11,
    time: 1_764_000_010_000,
    data: { content: [{ type: 'text', text: 'Agent reviewer sent a message: looks good' }], source: { kind: 'agent-message' } },
  }),
  line({ type: 'user/message', seq: 12, time: 1_764_000_011_000, data: { content: [{ type: 'text', text: 'Now run the tests' }], source: { kind: 'user' } } }),
  line({
    type: 'assistant/message',
    seq: 13,
    time: 1_764_000_012_000,
    data: {
      turn: 2,
      step: 1,
      message: {
        role: 'assistant',
        content: [
          { type: 'image', mediaType: 'image/png' },
          { type: 'text', text: 'All green.' },
        ],
      },
    },
  }),
  line({ type: 'compaction/summary', seq: 14, time: 1_764_000_013_000, data: { summary: 'earlier turns' } }),
]

const projCache = (input: { readonly createdAt: number; readonly cwd: string; readonly title: string | null; readonly open: number | null }) =>
  JSON.stringify({
    version: 7,
    record: {
      identity: { formatVersion: 4, createdAt: input.createdAt, cwd: input.cwd, isSeeded: false, inheritedEventCount: 0 },
      rows: {
        title: { ver: 1, seq: 9, val: input.title },
        workingDirectory: { ver: 1, seq: 9, val: input.cwd },
        turnBoundary: { ver: 2, seq: 9, val: { openTurnStartSeq: input.open, lastTurn: 1 } },
        turnOutline: { ver: 2, seq: 9, val: { turns: [{ turn: 1, seq: 3, prompt: 'List the files…', response: '' }], draft: '' } },
      },
    },
  })

/**
 * Writes a DSH home: `session-fixture-1` (working, the compressed log), `session-fixture-2` (idle, older, no title, no
 * log) and a subagent's session `0f0e…` (not a thread of DSH's list). Returns the log path a test appends to.
 */
export const writeDshHome = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const proj = path.join(home, '.dsh', 'storages', 'session_projcache', 'sessions')
    yield* fs.makeDirectory(proj, { recursive: true })
    const one = path.join(proj, 'session-fixture-1.json')
    const two = path.join(proj, 'session-fixture-2.json')
    const sub = path.join(proj, '0f0e0d0c-0000-4000-8000-000000000001.json')
    yield* fs.writeFileString(two, projCache({ createdAt: 1_763_000_000_000, cwd: '/work/docs', title: null, open: null }))
    yield* fs.writeFileString(sub, projCache({ createdAt: 1_764_000_000_000, cwd: '/work/harness', title: 'a subagent', open: null }))
    yield* fs.writeFileString(one, projCache({ createdAt: 1_764_000_000_000, cwd: '/work/harness', title: 'List the files', open: 3 }))
    yield* fs.utimes(two, new Date(1_763_000_000_000), new Date(1_763_000_000_000))
    yield* fs.utimes(sub, new Date(1_764_000_000_000), new Date(1_764_000_000_000))
    yield* fs.utimes(one, new Date(1_764_000_100_000), new Date(1_764_000_100_000))
    const log = path.join(home, '.dsh', 'sessions', '--work-harness--', 'session-fixture-1', 'session.v4.jsonl.zstd')
    yield* fs.makeDirectory(path.dirname(log), { recursive: true })
    yield* fs.writeFile(log, compressedLog)

    return { log }
  })
