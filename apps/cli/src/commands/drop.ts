import {
  type Drop,
  type TargetCandidate,
  type OpenedDrop,
  type Payload,
  type Target,
  dropAccept,
  dropDecline,
  dropKeysGet,
  dropList,
  dropOpen,
  dropRevoke,
  dropSend,
  dropTargets,
  dropWatch,
} from '@maocode/drop/contracts'
import { DropCryptoLayer, seal } from '@maocode/drop/seal'
import { DropOptions } from '@maocode/drop/settings'
import { artifactsGet } from '@maocode/artifacts/contracts'
import { Effect, FileSystem, Path, Redacted, Result, Schema, Stdio, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import { Prompt } from 'effect/cli'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { Output, render, renderElement } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

/** Drop is a runtime built-in, so a core profile serves it: `mao plugins enable drop` turns it on, nothing to install. */
const core = { capabilities: [] } as const

/** The defaults a send is refused against before any call; the server enforces the installation's own on top. */
const defaults = Schema.decodeUnknownSync(DropOptions)({})

/** A drop id's base32 alphabet, byte for byte as the plugin encodes it: a sealing client picks its own row id. */
const dropIdAlphabet = '0123456789abcdefghjkmnpqrstvwxyz'

const dropsBase32 = (bytes: Uint8Array): string => [...bytes].map(byte => dropIdAlphabet[byte & 31] ?? '0').join('')

const fileNameOf = (name: string) => name.split(/[\\/]/u).pop() ?? name

const mediaTypeOf = (name: string): string | undefined => {
  const extension = name.toLowerCase().split('.').pop() ?? ''
  switch (extension) {
    case 'txt':
    case 'log':
      return 'text/plain'
    case 'json':
      return 'application/json'
    case 'md':
      return 'text/markdown'
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'pdf':
      return 'application/pdf'
    default:
      return undefined
  }
}

const describeTarget = (target: Target): string => {
  switch (target.kind) {
    case 'participant':
      return `${target.participant} (in ${target.thread})`
    case 'device':
      return target.deviceId
    case 'peer':
      return target.participant === undefined ? target.installation : `${target.participant} (on ${target.installation})`
  }
}

const candidateLine = (candidate: TargetCandidate, ids: ReadonlyArray<string>): string =>
  [
    String(ids.indexOf(describeTarget(candidate.target)) + 1),
    candidate.label,
    candidate.target.kind,
    candidate.online ? 'online' : 'away',
    candidate.secretCapable ? 'secret' : 'no-secret',
  ].join('\t')

/**
 * The target a name picks: an exact label or kind-qualified name, then a unique case-insensitive match. A name that
 * matches several candidates is a refusal listing them, never a guess.
 */
const pickTarget = (targets: ReadonlyArray<TargetCandidate>, name: string, thread: string | undefined) => {
  const inThread = thread === undefined ? targets : targets.filter(candidate => candidate.target.kind === 'participant' && candidate.target.thread === thread)
  const lowered = name.toLowerCase()
  const exact = inThread.filter(candidate => candidate.label === name || describeTarget(candidate.target) === name)
  const matches = exact.length > 0 ? exact : inThread.filter(candidate => candidate.label.toLowerCase() === lowered)
  const chosen = matches[0]
  if (matches.length > 1 || chosen === undefined) {
    const ids = inThread.map(each => describeTarget(each.target))
    const lines = inThread.map(candidate => candidateLine(candidate, ids))
    return Effect.fail(
      cliErrors.failure(
        chosen === undefined ? `no target named "${name}"` : `"${name}" names ${matches.length} targets`,
        inThread.length === 0
          ? 'No target is reachable yet: pair a phone or a laptop with `mao pair`, or drop into a thread you can queue on.'
          : `Name one of:\n${lines.join('\n')}`,
        'invalid_value',
      ),
    )
  }
  return Effect.succeed(chosen)
}

/** The whole of stdin: a text drop, a secret typed into a pipe, or a file's bytes with `-`. `--` ends the options only. */
const readStdin = (takeAll: boolean) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    const text = yield* Stream.mkString(Stream.decodeText(stdio.stdin)).pipe(
      Effect.mapError(() => cliErrors.failure('stdin could not be read', 'Pipe the text in (`printf %s /etc/hosts | mao drop phone -`).')),
    )
    if (takeAll) return text
    return text.endsWith('\n') ? (text.endsWith('\r\n') ? text.slice(0, -2) : text.slice(0, -1)) : text
  })

/**
 * A secret: a masked prompt on a terminal, stdin otherwise. Never a flag, which would put it in `ps` and the shell history.
 */
const noSecret = cliErrors.failure(
  'no secret was given',
  'Run it on a terminal and type the secret at the hidden prompt, or pipe it (`printf %s "$KEY" | mao drop phone --secret`).',
)

const readSecret = () =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    const terminal = yield* stdio.stdinIsTerminal
    if (!terminal) {
      const typed = yield* readStdin(false)
      if (typed.length === 0) return yield* noSecret
      return Redacted.make(typed)
    }
    const typed = yield* Prompt.run(Prompt.Password({ message: 'Secret (hidden):' })).pipe(Effect.catchTag('QuitError', () => Effect.fail(noSecret)))
    if (Redacted.value(typed).length === 0) return yield* noSecret
    return typed
  })

export interface DropSendOptions {
  readonly target: string
  /** A file path, or `-` for stdin. */
  readonly source: string | undefined
  readonly secret: boolean
  readonly note: string | undefined
  readonly ttlSeconds: number | undefined
  readonly thread: string | undefined
}

/** Refuses an oversize file from its metadata alone: the check costs no read and happens before any call. */
const checkSize = (source: string | undefined, maxBytes: number) =>
  Effect.gen(function* () {
    if (source === undefined || source === '-') return
    const fs = yield* FileSystem.FileSystem
    const info = yield* fs
      .stat(source)
      .pipe(Effect.mapError(() => cliErrors.failure(`cannot read ${source}`, 'Check the path and its permissions, then retry with an existing file.')))
    if (Number(info.size) > maxBytes)
      return yield* cliErrors.failure(
        `${source} is ${info.size} bytes, above this installation’s ${maxBytes}-byte drop limit`,
        'Send a smaller file, or raise `drop.maxBytes` in Settings › Plugins › Drop.',
        'invalid_value',
      )
  })

/** The payload the source names: stdin text, a file read here (so `--remote-url` works), or the typed secret. */
const payloadOf = (options: DropSendOptions, maxBytes: number) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    if (options.secret) return { kind: 'secret' as const, value: yield* readSecret() }
    if (options.source === undefined) {
      const terminal = yield* stdio.stdinIsTerminal
      if (terminal)
        return yield* cliErrors.failure(
          'nothing to send',
          'Name a file or `-` for stdin (`mao drop phone ./build.log`, `git log | mao drop phone -`), or `--secret` for a secret.',
          'missing_required',
        )
      const text = yield* readStdin(false)
      if (text.length === 0) return yield* cliErrors.failure('stdin was empty, so nothing was sent', 'Pipe the text in, or name a file to send.')
      return { kind: 'text' as const, text }
    }
    if (options.source === '-') return { kind: 'text' as const, text: yield* readStdin(false) }
    // The bytes are read here, before any call, so an oversize file never reaches the wire.
    const fs = yield* FileSystem.FileSystem
    const bytes = yield* fs
      .readFile(options.source)
      .pipe(
        Effect.mapError(() =>
          cliErrors.failure(
            `cannot read ${options.source}`,
            'Check the path and its permissions, then retry; the target can also take a file name with `--file`.',
          ),
        ),
      )
    if (bytes.length > maxBytes)
      return yield* cliErrors.failure(
        `${options.source} is ${bytes.length} bytes, above this installation’s ${maxBytes}-byte drop limit`,
        'Send a smaller file, or raise `drop.maxBytes` in Settings › Plugins › Drop.',
        'invalid_value',
      )
    const name = fileNameOf(options.source)
    return { kind: 'file' as const, base64: Base64.encode(bytes), name, mediaType: mediaTypeOf(name) }
  })

/** The sealed envelope a secret becomes for this recipient, or the refusal that says why it cannot be sealed. */
const sealedPayloadOf = (options: {
  readonly secret: string
  readonly recipient: string
  readonly key: string
  readonly dropId: string
  readonly expiresAt: number
}) =>
  seal({
    recipientKey: options.key,
    header: { v: 1, dropId: options.dropId, recipient: options.recipient, kind: 'secret', expiresAt: options.expiresAt },
    plaintext: new TextEncoder().encode(options.secret),
  }).pipe(
    Effect.provide(DropCryptoLayer),
    Effect.mapError(error => cliErrors.renderError(error)),
  )

/** The bare form: `mao drop <target> [file|-]`. The `send` verb is the same command, so `--help` lists both once. */
const send = (target: RemoteTarget, options: DropSendOptions) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const limit = defaults.maxBytes ?? 20 * 1024 * 1024
      // A secret has no file form, and that refusal comes before anything is read or called.
      if (options.secret && options.source !== undefined)
        return yield* cliErrors.failure(
          'a secret is typed, never read from a file',
          'Run `mao drop <target> --secret` with the secret at the prompt or on stdin; a file becomes a `file` drop.',
          'invalid_value',
        )
      yield* checkSize(options.source, limit)
      // The target next: a name that matches nothing fails before stdin is taken.
      const candidates = yield* caller
        .invoke(dropTargets, options.thread === undefined ? {} : { thread: options.thread })
        .pipe(Effect.mapError(cliErrors.renderError))
      const chosen = yield* pickTarget(candidates.targets, options.target, options.thread)
      const read = yield* payloadOf(options, limit)
      let payload: Payload
      if (read.kind === 'text') payload = { kind: 'text', text: read.text }
      else if (read.kind === 'secret') payload = { kind: 'secret', ref: 'secret:UNSEALED' }
      else if (read.mediaType === undefined) payload = { kind: 'file', base64: read.base64, name: read.name }
      else payload = { kind: 'file', base64: read.base64, name: read.name, mediaType: read.mediaType }
      let dropId: string | undefined
      let expiresAt: number | undefined
      if (read.kind === 'secret') {
        const found = yield* caller.invoke(dropKeysGet, { target: chosen.target }).pipe(Effect.mapError(cliErrors.renderError))
        if (found.key === null)
          return yield* cliErrors.failure(
            `${chosen.label} has no key for a secret`,
            'Open maocode once on that device so it registers a key, then retry; a text or a file always goes through.',
          )
        // The row id and expiry are chosen here so the sealed header carries them: the server keeps a box it cannot open.
        dropId = `drp_${dropsBase32(crypto.getRandomValues(new Uint8Array(16)))}`
        const ttl = options.ttlSeconds ?? defaults.ttlSeconds ?? 86_400
        expiresAt = Date.now() + ttl * 1_000
        payload = {
          kind: 'secret',
          envelope: yield* sealedPayloadOf({ secret: Redacted.value(read.value), recipient: found.participant, key: found.key, dropId, expiresAt }),
        }
      }
      const present = Object.fromEntries(
        Object.entries({ note: options.note, ttlSeconds: options.ttlSeconds, id: dropId, expiresAt, thread: options.thread }).filter(
          ([, value]) => value !== undefined,
        ),
      )
      const result = yield* caller.invoke(dropSend, { target: chosen.target, payload, ...present }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        result,
        out.line(`${result.drop.id}\t${result.drop.kind}\t${chosen.label}\t${result.drop.status}\t${new Date(result.drop.expiresAt).toISOString()}`),
      )
    }),
  )

const formatDrop = (drop: Drop) =>
  [drop.id, drop.kind, drop.status, drop.name ?? '-', drop.size, drop.from, drop.risky ? 'risky' : '-', new Date(drop.expiresAt).toISOString()].join('\t')

const list = (target: RemoteTarget, options: { readonly box: 'inbox' | 'outbox'; readonly limit: number | undefined }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const input = options.limit === undefined ? { box: options.box } : { box: options.box, limit: options.limit }
      const page = yield* caller.invoke(dropList, input).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        page,
        page.drops.length === 0
          ? out.line(`the ${options.box} holds no drops.`)
          : Effect.forEach(page.drops, drop => out.line(formatDrop(drop)), { discard: true }),
      )
    }),
  )

const targets = (
  target: RemoteTarget,
  options: { readonly query: string | undefined; readonly thread: string | undefined; readonly limit: number | undefined },
) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const query = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined))
      const page = yield* caller.invoke(dropTargets, query).pipe(Effect.mapError(cliErrors.renderError))
      const ids = page.targets.map(candidate => describeTarget(candidate.target))
      yield* render(
        page,
        page.targets.length === 0
          ? out.line('no targets yet: pair a device with `mao pair`, or send into a thread you can queue on.')
          : Effect.forEach(page.targets, candidate => out.line(candidateLine(candidate, ids)), { discard: true }),
      )
    }),
  )

const open = (target: RemoteTarget, options: { readonly id: string; readonly save: string | undefined; readonly force: boolean }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const opened: OpenedDrop = yield* caller.invoke(dropOpen, { id: options.id }).pipe(Effect.mapError(cliErrors.renderError))
      if (opened.payload.kind === 'text') {
        yield* render(opened, out.line(opened.payload.text))
        return
      }
      if (opened.payload.kind === 'secret') {
        // The envelope goes to stdout so a script can decrypt it locally; the value is never printed here.
        yield* render(opened, out.line(JSON.stringify(opened.payload.envelope)))
        return
      }
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = options.save ?? '.'
      const file = path.join(directory, opened.payload.name)
      if (!options.force && (yield* fs.exists(file)))
        return yield* cliErrors.failure(
          `${file} already exists`,
          'Re-run with `--force` to overwrite it, or `--save <dir>` to write it elsewhere.',
          'invalid_value',
        )
      const stored = yield* caller
        .invoke(artifactsGet, { id: opened.payload.artifact, include: 'base64' })
        .pipe(Effect.mapError(error => cliErrors.renderError(error)))
      if (stored.base64 === null)
        return yield* cliErrors.failure(
          `the bytes of ${opened.payload.artifact} could not be read`,
          'The artifact store may have pruned them; `mao drop list --box inbox` shows the drop’s expiry.',
        )
      yield* fs
        .writeFile(file, Base64.decode(stored.base64).pipe(Result.getOrThrow))
        .pipe(Effect.mapError(() => cliErrors.failure(`cannot write ${file}`, 'Check the directory exists and is writable, or pass `--save <dir>`.')))
      yield* render(opened, out.line(`${file}\t${opened.payload.size} bytes${opened.payload.risky ? '\trisky: do not open it by itself' : ''}`))
    }),
  )

/** `mao drop watch`: the pending inbox, then one line per arrival. */
const watch = (target: RemoteTarget) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      yield* caller.stream(dropWatch, {}).pipe(
        Stream.runForEach(event =>
          renderElement(
            event,
            Effect.forEach(event.drops, drop => out.line(`${event.kind}\t${formatDrop(drop)}`), { discard: true }),
          ),
        ),
      )
    }),
  )

const accept = (target: RemoteTarget, options: { readonly id: string; readonly alias: string | undefined }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const input = options.alias === undefined ? { id: options.id, confirm: true as const } : { id: options.id, confirm: true as const, alias: options.alias }
      const result = yield* caller.invoke(dropAccept, input).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(result, out.line(`${result.reference}\t${result.store}\t${result.location}`))
    }),
  )

const decline = (target: RemoteTarget, options: { readonly id: string }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* caller.invoke(dropDecline, { id: options.id }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(result, out.line(`${result.drop.id}\t${result.drop.status}`))
    }),
  )

const revoke = (target: RemoteTarget, options: { readonly id: string }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* caller.invoke(dropRevoke, { id: options.id, confirm: true as const }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(result, out.line(`${result.drop.id}\t${result.drop.status}`))
    }),
  )

/** What `mao drop` with no verb does: send, with every target argument still to be named. */
const overview = (target: RemoteTarget) =>
  send(target, { target: '', source: undefined, secret: false, note: undefined, ttlSeconds: undefined, thread: undefined })

/** The drop commands, grouped so the module has one export. */
export const drop = { send, overview, list, targets, open, watch, accept, decline, revoke }
