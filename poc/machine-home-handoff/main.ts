#!/usr/bin/env node
/**
 * `poc/machine-home-handoff` — one installation, two machines, one authority at a time.
 *
 * Three processes, three roles, all real:
 *
 * - `anchor` is the separately hosted authority. It keeps one row per installation in its own SQLite file:
 *   `generation`, `epoch`, `holder` and the route the stable owner endpoint points at. It is not part of either home, so
 *   a partition between two homes cannot make either one believe it is the installation.
 * - `home` is one copy of the installation. A home may only write while the anchor says its `(generation, epoch)` is
 *   the current one; every write asks the anchor, so an unreachable anchor pauses both homes instead of letting a
 *   timeout elect a writer.
 * - the driver (the test, or a person) runs the move: `park` → `checkpoint` → `restore` on the target → `release` on
 *   the source → `open` on the target.
 *
 * The home state is one SQLite database (`data/notrecode.sqlite`: events and both cursors, threads, runs and approvals,
 * placement, artifacts, ACLs, worker sessions, pins) plus the files the rows point at (`artifacts/`, `staging/`). A
 * checkpoint is a `VACUUM INTO` snapshot of that database — consistent while the home writes, no `-wal` copied — with
 * every file it references and a SHA-256 manifest, exactly the seam `installation.backup` uses. The identity key is
 * never in the checkpoint: the destination has its own, delivered out of band, and a checkpoint to a destination that
 * is not enrolled, or a restore into a home whose pins or identity are missing, is refused.
 *
 * Run it:
 *
 *   node poc/machine-home-handoff/main.ts anchor --state /tmp/a/anchor.sqlite
 *   node poc/machine-home-handoff/main.ts home --home /tmp/a/homeA --installation inst --generation 1 \
 *     --instance a --anchor http://127.0.0.1:PORT --boot acquire
 */
import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as SqliteModule from '@effect/sql-sqlite-node'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Cause, Clock, Console, Effect, Exit, FileSystem, Layer, Option, Path, Ref, Schema, Scope, Stdio } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import * as Reactivity from 'effect/reactivity/Reactivity'
import type * as Sql from 'effect/sql'

const platform = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, NodeCrypto.layerDigest, Reactivity.layer)

// ---------------------------------------------------------------------------------------------------------------------
// The wire: every request and reply is an Effect Schema, so the two homes, the anchor and the test read one contract.
// ---------------------------------------------------------------------------------------------------------------------

export const Cursors = Schema.Struct({ bus: Schema.Int, journal: Schema.Int })
export type Cursors = typeof Cursors.Type

const Hashed = Schema.Struct({ path: Schema.String, sha256: Schema.String })

/** One installation's authority, as the anchor stores it. `holder` is the instance that may write, `route` its URL. */
export const Authority = Schema.Struct({
  installation: Schema.String,
  generation: Schema.Int,
  epoch: Schema.Int,
  holder: Schema.NullOr(Schema.String),
  route: Schema.NullOr(Schema.String),
})
export type Authority = typeof Authority.Type

export const AcquireRequest = Schema.Struct({
  installation: Schema.String,
  generation: Schema.Int,
  instance: Schema.String,
  url: Schema.String,
})
export const AcquireReply = Schema.Struct({
  granted: Schema.Boolean,
  authority: Authority,
  reason: Schema.String,
  hint: Schema.String,
})
export type AcquireReply = typeof AcquireReply.Type

export const ReleaseRequest = Schema.Struct({
  installation: Schema.String,
  generation: Schema.Int,
  epoch: Schema.Int,
  instance: Schema.String,
})
export const ReleaseReply = Schema.Struct({ released: Schema.Boolean, authority: Authority, reason: Schema.String, hint: Schema.String })
export type ReleaseReply = typeof ReleaseReply.Type

export const FenceRequest = Schema.Struct({ installation: Schema.String, generation: Schema.Int, epoch: Schema.Int, instance: Schema.String })
export const FenceReply = Schema.Struct({ allowed: Schema.Boolean, reason: Schema.String, hint: Schema.String })
export type FenceReply = typeof FenceReply.Type

export const RouteRequest = Schema.Struct({ installation: Schema.String })
export const RouteReply = Schema.Struct({ url: Schema.NullOr(Schema.String), generation: Schema.Int, epoch: Schema.Int })
export type RouteReply = typeof RouteReply.Type

/** Every mutation of a home answers this envelope; `code` is `'ok'` when it happened. */
export const Reply = Schema.Struct({ ok: Schema.Boolean, code: Schema.String, reason: Schema.String, hint: Schema.String })
export type Reply = typeof Reply.Type

export const WriteReply = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
  seq: Schema.optionalKey(Schema.Int),
  cursors: Schema.optionalKey(Cursors),
})
export const ApprovalReply = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
  id: Schema.String,
  status: Schema.String,
})
export const StageReply = Schema.Struct({ ok: Schema.Boolean, code: Schema.String, reason: Schema.String, hint: Schema.String, sha256: Schema.String })
export const ParkReply = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
  runs: Schema.optionalKey(Schema.Int),
})

export const CheckpointReply = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
  directory: Schema.optionalKey(Schema.String),
  databaseBytes: Schema.optionalKey(Schema.Int),
  databaseSha256: Schema.optionalKey(Schema.String),
  files: Schema.optionalKey(Schema.Int),
})
export const RestoreReply = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
  files: Schema.optionalKey(Schema.Int),
  databaseSha256: Schema.optionalKey(Schema.String),
})
export const OpenReply = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
  generation: Schema.optionalKey(Schema.Int),
  epoch: Schema.optionalKey(Schema.Int),
  cursors: Schema.optionalKey(Cursors),
})
export const ReleaseHomeReply = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
  released: Schema.optionalKey(Schema.Boolean),
})

export const EventsReply = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
  events: Schema.Array(Schema.Struct({ seq: Schema.Int, text: Schema.String })),
  cursors: Cursors,
})

export const HomeState = Schema.Struct({
  installation: Schema.String,
  generation: Schema.Int,
  epoch: Schema.Int,
  instance: Schema.String,
  url: Schema.String,
  database: Schema.Literals(['open', 'not-opened']),
  parked: Schema.Boolean,
  restore: Schema.Literals(['none', 'verified', 'opened', 'discarded']),
  cursors: Schema.NullOr(Cursors),
  approvals: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String, status: Schema.String })),
  staging: Schema.Array(Hashed),
  artifacts: Schema.Array(Hashed),
  acl: Schema.Array(Schema.Struct({ participant: Schema.String, rights: Schema.String })),
  workers: Schema.Array(Schema.Struct({ session: Schema.String, epoch: Schema.Int, state: Schema.String })),
  lastRefusal: Schema.NullOr(Schema.Struct({ code: Schema.String, reason: Schema.String, hint: Schema.String })),
})
export type HomeState = typeof HomeState.Type

export const AnchorState = Schema.Struct({ authorities: Schema.Array(Authority) })

/** The checkpoint manifest: what a target has to verify before it may open the restored copy. */
export const CheckpointManifest = Schema.Struct({
  format: Schema.Literal('notrecode-home-checkpoint'),
  version: Schema.Literal(1),
  installation: Schema.String,
  generation: Schema.Int,
  epoch: Schema.Int,
  createdAt: Schema.Int,
  database: Schema.Struct({ bytes: Schema.Int, sha256: Schema.String }),
  pins: Schema.Record(Schema.String, Schema.String),
  cursors: Cursors,
  files: Schema.Array(Schema.Struct({ path: Schema.String, bytes: Schema.Int, sha256: Schema.String })),
  excluded: Schema.Array(Schema.String),
})
export type CheckpointManifest = typeof CheckpointManifest.Type

/** What a source will hand to: an enrolled destination and the pins it must already have. */
const Enrollment = Schema.Struct({ destinations: Schema.Array(Schema.Struct({ installation: Schema.String })) })

const Row = Schema.Struct({ value: Schema.Int })
const CursorRow = Schema.Struct({ name: Schema.String, value: Schema.Int })
const EventRow = Schema.Struct({ seq: Schema.Int, text: Schema.String })
const ApprovalRow = Schema.Struct({ id: Schema.String, label: Schema.String, status: Schema.String })
const HashedRow = Schema.Struct({ path: Schema.String, sha256: Schema.String })
const AclRow = Schema.Struct({ participant: Schema.String, rights: Schema.String })
const WorkerRow = Schema.Struct({ session: Schema.String, epoch: Schema.Int, state: Schema.String })

type Db = SqliteModule.SqliteClient.SqliteClient & Sql.SqlClient.SqlClient

const zero: Cursors = { bus: 0, journal: 0 }

const refused = (code: string, reason: string, hint: string) => ({ ok: false, code, reason, hint })
const accepted = { ok: true, code: 'ok', reason: '', hint: '' }

const json = <Body>(body: Body, status = 200) => HttpServerResponse.jsonUnsafe(body, { status })

const decode = <A, I>(schema: Schema.ConstraintDecoder<A, I>) => Schema.decodeUnknownEffect(schema)

const query = <A, I>(client: Db, schema: Schema.ConstraintDecoder<A, I>, statement: string, params?: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const raw = yield* client.unsafe(statement, params)
    return yield* decode(Schema.Array(schema))(raw)
  })

/** The anchor's address, and one call to it. A refusal or an unreachable anchor is an answer here, never an exception. */
const call = <A, I>(options: { readonly url: string; readonly path: string; readonly body: unknown; readonly schema: Schema.ConstraintDecoder<A, I> }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(`${options.url}${options.path}`), options.body))
    return yield* decode(options.schema)(yield* response.json)
  }).pipe(Effect.timeout('2 seconds'))

// ---------------------------------------------------------------------------------------------------------------------
// The home: one installation's data, writable only while the anchor says this `(generation, epoch)` is the current one.
// ---------------------------------------------------------------------------------------------------------------------

const schemaOfHome = [
  'CREATE TABLE IF NOT EXISTS event (seq INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS cursor (name TEXT PRIMARY KEY, value INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS thread (id TEXT PRIMARY KEY, title TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS approval (id TEXT PRIMARY KEY, label TEXT NOT NULL, status TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS run (id TEXT PRIMARY KEY, thread TEXT NOT NULL, status TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS artifact (path TEXT PRIMARY KEY, sha256 TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS staging (path TEXT PRIMARY KEY, sha256 TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS acl (participant TEXT PRIMARY KEY, rights TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS worker (session TEXT PRIMARY KEY, epoch INTEGER NOT NULL, state TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS placement (installation TEXT PRIMARY KEY, generation INTEGER NOT NULL, epoch INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS pin (plugin TEXT PRIMARY KEY, version TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS handoff (phase TEXT PRIMARY KEY, at INTEGER NOT NULL)',
  "INSERT OR IGNORE INTO cursor (name, value) VALUES ('bus', 0), ('journal', 0)",
]

interface Home {
  readonly dir: string
  readonly installation: string
  readonly generation: Ref.Ref<number>
  readonly instance: string
  readonly url: Ref.Ref<string>
  readonly anchor: Ref.Ref<string>
  readonly db: Ref.Ref<Option.Option<Db>>
  readonly epoch: Ref.Ref<number>
  readonly parked: Ref.Ref<boolean>
  readonly restore: Ref.Ref<'none' | 'verified' | 'opened' | 'discarded'>
  readonly lastRefusal: Ref.Ref<Option.Option<Reply>>
}

const cursorsOf = (client: Db) =>
  Effect.gen(function* () {
    const rows = yield* query(client, CursorRow, 'SELECT name, value FROM cursor')

    const bus = rows.find(row => row.name === 'bus')?.value ?? 0
    const journal = rows.find(row => row.name === 'journal')?.value ?? 0
    return { bus, journal }
  })

const withDb = <A, E, R>(home: Home, absent: Reply, use: (client: Db) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const current = yield* Ref.get(home.db)

    if (Option.isNone(current)) return { refused: absent } as const
    return { value: yield* use(current.value) } as const
  })

/**
 * Is this home still the installation? Every write asks the anchor: no cached lease, no TTL, no local timer. An
 * unreachable anchor answers `authority-unreachable`, which pauses both homes — the failure mode this PoC exists for.
 */
const fenced = (home: Home) =>
  Effect.gen(function* () {
    const anchorUrl = yield* Ref.get(home.anchor)
    const epoch = yield* Ref.get(home.epoch)
    const body = { installation: home.installation, generation: yield* Ref.get(home.generation), epoch, instance: home.instance }
    const answer = yield* call({ url: anchorUrl, path: '/fence', body, schema: FenceReply }).pipe(
      Effect.map(Option.some),
      Effect.catch(() => Effect.succeed(Option.none<FenceReply>())),
    )

    if (Option.isNone(answer))
      return refused(
        'authority-unreachable',
        `the anchor at ${anchorUrl} did not answer within 2 s`,
        'the anchor is the only authority: neither home may write until it answers, and no home may elect itself',
      )
    const fenced = answer.value
    return fenced.allowed ? undefined : refused('not-authoritative', fenced.reason, fenced.hint)
  })

const refusalOf = (code: string, reason: string, hint: string) => refused(code, reason, hint)

const remember = (home: Home, reply: Reply) => Effect.as(Ref.set(home.lastRefusal, Option.some(reply)), reply)

/** Opens the database: only a home the anchor currently recognises may call this. */
const openDatabase = (home: Home, scope: Scope.Scope) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const file = path.join(home.dir, 'data', 'notrecode.sqlite')
    yield* fs.makeDirectory(path.join(home.dir, 'data'), { recursive: true })
    yield* Effect.forEach([`${file}-wal`, `${file}-shm`], stale => fs.remove(stale, { force: true }), { discard: true })
    const client = yield* SqliteModule.SqliteClient.make({ filename: file }).pipe(Effect.provideService(Scope.Scope, scope))
    yield* Effect.forEach(schemaOfHome, statement => client.unsafe(statement), { discard: true })
    const epoch = yield* Ref.get(home.epoch)
    const generation = yield* Ref.get(home.generation)
    yield* client.unsafe(
      'INSERT INTO placement (installation, generation, epoch) VALUES (?, ?, ?) ON CONFLICT (installation) DO UPDATE SET generation = ?, epoch = ?',
      [home.installation, generation, epoch, generation, epoch],
    )
    yield* Ref.set(home.db, Option.some(client))

    return client
  })

const newHome = (options: {
  readonly dir: string
  readonly installation: string
  readonly generation: number
  readonly instance: string
  readonly anchor: string
}) =>
  Effect.gen(function* () {
    const home: Home = {
      dir: options.dir,
      installation: options.installation,
      generation: yield* Ref.make(options.generation),
      instance: options.instance,
      url: yield* Ref.make(''),
      anchor: yield* Ref.make(options.anchor),
      db: yield* Ref.make<Option.Option<Db>>(Option.none()),
      epoch: yield* Ref.make(0),
      parked: yield* Ref.make(false),
      restore: yield* Ref.make<'none' | 'verified' | 'opened' | 'discarded'>('none'),
      lastRefusal: yield* Ref.make<Option.Option<Reply>>(Option.none()),
    }

    return home
  })

/** `park`: every run stops at a completed boundary, and nothing new may start on this home. */
const park = (home: Home) =>
  Effect.gen(function* () {
    const answer = yield* withDb(
      home,
      refusalOf('not-open', 'this home has no database open', 'open it first: `open` on the target, `acquire` on the source'),
      client =>
        Effect.gen(function* () {
          yield* client.unsafe("UPDATE run SET status = 'parked' WHERE status = 'running'")
          const runs = yield* query(client, Row, "SELECT COUNT(*) AS value FROM run WHERE status = 'parked'")
          const at = yield* Clock.currentTimeMillis
          yield* client.unsafe("INSERT INTO handoff (phase, at) VALUES ('parked', ?) ON CONFLICT (phase) DO UPDATE SET at = ?", [at, at])
          yield* Ref.set(home.parked, true)

          return runs[0]?.value ?? 0
        }),
    )
    if ('refused' in answer) return yield* remember(home, answer.refused)

    return { ...accepted, runs: answer.value }
  })

/** The source side of a move: snapshot the database consistently, copy the files it references, write the manifest. */
const checkpoint = (home: Home, input: { readonly to: string; readonly out: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const digest = yield* Digest.Digest
    const parked = yield* Ref.get(home.parked)
    if (!parked)
      return yield* remember(
        home,
        refusalOf(
          'not-parked',
          'a checkpoint of a live home is a torn snapshot',
          'run `park` first: it stops new work and parks every run at a completed boundary',
        ),
      )
    const enrollment = yield* fs.readFileString(path.join(home.dir, 'enroll.json')).pipe(
      Effect.flatMap(text => decode(Enrollment)(JSON.parse(text))),
      Effect.orElseSucceed(() => ({ destinations: [] })),
    )
    if (!enrollment.destinations.some(destination => destination.installation === input.to))
      return yield* remember(
        home,
        refusalOf(
          'destination-not-enrolled',
          `${input.to} is not an enrolled destination of ${home.installation}`,
          `add it to ${path.join(home.dir, 'enroll.json')} once its key is known: a checkpoint is never sent to a machine this installation was not told about`,
        ),
      )
    const answer = yield* withDb(home, refusalOf('not-open', 'no database is open', 'open the home first'), client =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(input.out, { recursive: true })
        const snapshot = path.join(input.out, 'database.sqlite')
        yield* fs.remove(snapshot, { force: true })
        // Consistent while the home writes: the same seam `installation.backup` uses, so no `-wal` is copied.
        yield* client.unsafe(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`)
        const pins = yield* query(client, Schema.Struct({ plugin: Schema.String, version: Schema.String }), 'SELECT plugin, version FROM pin')
        const artifacts = yield* query(client, HashedRow, 'SELECT path, sha256 FROM artifact')
        const staged = yield* query(client, HashedRow, 'SELECT path, sha256 FROM staging')
        const files: Array<{ path: string; bytes: number; sha256: string }> = []
        for (const [root, entries] of [
          ['artifacts', artifacts],
          ['staging', staged],
        ] as const) {
          for (const entry of entries) {
            const from = path.join(home.dir, root, entry.path)
            const to = path.join(input.out, 'files', root, entry.path)
            yield* fs.makeDirectory(path.dirname(to), { recursive: true })
            yield* fs.copy(from, to)
            const bytes = yield* fs.readFile(to)
            files.push({ path: `${root}/${entry.path}`, bytes: bytes.length, sha256: yield* digest.digestHex(Digest.sha256, bytes) })
          }
        }
        const database = yield* fs.readFile(snapshot)
        const createdAt = yield* Clock.currentTimeMillis
        const manifest: CheckpointManifest = {
          format: 'notrecode-home-checkpoint',
          version: 1,
          installation: home.installation,
          generation: yield* Ref.get(home.generation),
          epoch: yield* Ref.get(home.epoch),
          createdAt,
          database: { bytes: database.length, sha256: yield* digest.digestHex(Digest.sha256, database) },
          pins: Object.fromEntries(pins.map(row => [row.plugin, row.version])),
          cursors: yield* cursorsOf(client),
          files,
          excluded: [
            'identity: the installation key never leaves its machine; the destination gets its own, out of band, under the same `secret:ALIAS` names',
            'secret values: config holds `secret:ALIAS` references and env var names only',
            'cache, sockets, `processes/`, logs: rebuilt or machine-local',
          ],
        }
        yield* fs.writeFileString(path.join(input.out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
        const at = yield* Clock.currentTimeMillis
        yield* client.unsafe("INSERT INTO handoff (phase, at) VALUES ('checkpointed', ?) ON CONFLICT (phase) DO UPDATE SET at = ?", [at, at])

        return { directory: input.out, databaseBytes: database.length, databaseSha256: manifest.database.sha256, files: files.length }
      }),
    )
    if ('refused' in answer) return yield* remember(home, answer.refused)

    return { ...accepted, ...answer.value }
  })

/** The target side: verify every checksum, the pins and the identity, and stage the copy where nothing executes. */
const restore = (home: Home, input: { readonly checkpoint: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const digest = yield* Digest.Digest
    const database = yield* Ref.get(home.db)
    if (Option.isSome(database))
      return yield* remember(home, refusalOf('already-active', 'this home has a database open', 'a move target is restored while it is inactive'))
    const manifestText = yield* fs.readFileString(path.join(input.checkpoint, 'manifest.json')).pipe(Effect.option)
    if (Option.isNone(manifestText))
      return yield* remember(
        home,
        refusalOf('no-manifest', `${input.checkpoint} holds no manifest.json`, 'point `checkpoint` at the directory `checkpoint` wrote'),
      )
    const manifest = yield* decode(CheckpointManifest)(JSON.parse(manifestText.value))
    const pinsFile = yield* fs.readFileString(path.join(home.dir, 'pins.json')).pipe(Effect.option)
    if (Option.isNone(pinsFile))
      return yield* remember(
        home,
        refusalOf('pins-missing', `${home.dir}/pins.json is not there`, 'copy the pinned plugins and runtime versions over out of band, then restore again'),
      )
    const pins = yield* decode(Schema.Record(Schema.String, Schema.String))(JSON.parse(pinsFile.value))
    const mismatched = Object.entries(manifest.pins).filter(([plugin, version]) => pins[plugin] !== version)
    if (mismatched.length > 0)
      return yield* remember(
        home,
        refusalOf(
          'pins-mismatch',
          `this home pins ${mismatched.map(([plugin, version]) => `${plugin}@${version}`).join(', ')} and the checkpoint needs ${mismatched.map(([plugin]) => plugin).join(', ')}`,
          'install the pinned versions on the target, then restore again: a snapshot may not run on a different plugin graph',
        ),
      )
    if (!(yield* fs.exists(path.join(home.dir, 'identity', 'installation.key'))))
      return yield* remember(
        home,
        refusalOf(
          'identity-missing',
          `${home.dir}/identity/installation.key is not there`,
          'the installation key is never in a checkpoint: bring it over out of band, under the same secret alias',
        ),
      )
    const snapshot = yield* fs.readFile(path.join(input.checkpoint, 'database.sqlite'))
    if ((yield* digest.digestHex(Digest.sha256, snapshot)) !== manifest.database.sha256)
      return yield* remember(
        home,
        refusalOf('checksum-mismatch', 'database.sqlite does not match its manifest', 'copy the checkpoint again: a truncated snapshot is never opened'),
      )
    for (const file of manifest.files) {
      const bytes = yield* fs.readFile(path.join(input.checkpoint, 'files', file.path)).pipe(Effect.option)
      if (Option.isNone(bytes) || (yield* digest.digestHex(Digest.sha256, bytes.value)) !== file.sha256)
        return yield* remember(home, refusalOf('checksum-mismatch', `${file.path} does not match its manifest`, 'copy the checkpoint again'))
    }
    const staged = path.join(home.dir, '.handoff', 'staged')
    yield* fs.remove(staged, { recursive: true, force: true })
    yield* fs.makeDirectory(path.join(staged, 'data'), { recursive: true, mode: 0o700 })
    yield* fs.writeFile(path.join(staged, 'data', 'notrecode.sqlite'), snapshot, { mode: 0o600 })
    for (const file of manifest.files) {
      const target = path.join(staged, 'files', file.path)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 })
      yield* fs.copy(path.join(input.checkpoint, 'files', file.path), target)
    }
    yield* fs.writeFileString(path.join(staged, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
    yield* fs.chmod(staged, 0o700)
    yield* Ref.set(home.restore, 'verified')

    return { ...accepted, files: manifest.files.length, databaseSha256: manifest.database.sha256 }
  })

/**
 * The authority commit, target side: ask the anchor for the next generation, and only then move the staged copy into
 * place and open it. Before that point the destination is inert; after it the old home can never write again.
 */
const openRestored = (home: Home, scope: Scope.Scope) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const restore = yield* Ref.get(home.restore)
    if (restore !== 'verified')
      return yield* remember(
        home,
        refusalOf('no-verified-restore', `this home has nothing verified to open (restore: ${restore})`, 'run `restore` with a checkpoint first'),
      )
    const anchorUrl = yield* Ref.get(home.anchor)
    const acquire = yield* call({
      url: anchorUrl,
      path: '/acquire',
      body: {
        installation: home.installation,
        generation: (yield* Ref.get(home.generation)) + 1,
        instance: home.instance,
        url: yield* Ref.get(home.url),
      },
      schema: AcquireReply,
    }).pipe(
      Effect.map(Option.some),
      Effect.catch(() => Effect.succeed(Option.none<AcquireReply>())),
    )
    if (Option.isNone(acquire))
      return yield* remember(
        home,
        refusalOf(
          'authority-unreachable',
          `the anchor at ${anchorUrl} did not answer`,
          'never open a restored copy on a self-granted authority: retry when the anchor answers',
        ),
      )
    if (!acquire.value.granted) return yield* remember(home, refusalOf('acquire-refused', acquire.value.reason, acquire.value.hint))
    const staged = path.join(home.dir, '.handoff', 'staged')
    const database = path.join(home.dir, 'data', 'notrecode.sqlite')
    yield* fs.makeDirectory(path.dirname(database), { recursive: true })
    for (const stale of [`${database}-wal`, `${database}-shm`]) yield* fs.remove(stale, { force: true })
    yield* fs.copy(path.join(staged, 'data', 'notrecode.sqlite'), database)
    yield* Effect.forEach(['artifacts', 'staging'], root => fs.remove(path.join(home.dir, root), { recursive: true, force: true }), { discard: true })
    if (yield* fs.exists(path.join(staged, 'files'))) yield* fs.copy(path.join(staged, 'files'), home.dir)
    yield* Ref.set(home.generation, acquire.value.authority.generation)
    yield* Ref.set(home.epoch, acquire.value.authority.epoch)
    const client = yield* openDatabase(home, scope)
    // A worker session is bound to the epoch that opened it: the session survives the move, the binding does not.
    const epoch = yield* Ref.get(home.epoch)
    yield* client.unsafe("UPDATE worker SET state = 'stale' WHERE epoch < ?", [epoch])
    yield* Ref.set(home.restore, 'opened')
    // Participants see that the installation moved, and nothing about the machine it moved to.
    const at = yield* Clock.currentTimeMillis
    yield* client.unsafe('INSERT INTO event (text, at) VALUES (?, ?)', [`moved to generation ${acquire.value.authority.generation}`, at])
    const seq = yield* query(client, EventRow, 'SELECT seq, text FROM event ORDER BY seq DESC LIMIT 1')
    yield* client.unsafe("UPDATE cursor SET value = ? WHERE name IN ('bus', 'journal')", [seq[0]?.seq ?? 0])
    const cursors = yield* cursorsOf(client)

    return { ...accepted, generation: acquire.value.authority.generation, epoch, cursors }
  })

/** The source side of the commit: it may release only on the durable stop proof `park` and `checkpoint` left. */
const releaseHome = (home: Home) =>
  Effect.gen(function* () {
    const parked = yield* Ref.get(home.parked)
    if (!parked)
      return yield* remember(
        home,
        refusalOf('not-parked', 'nothing proved this home stopped', '`park` first: a release before the stop proof would let two homes hold the installation'),
      )
    const answer = yield* withDb(home, refusalOf('not-open', 'no database is open', 'open the home first'), client =>
      query(client, Schema.Struct({ phase: Schema.String }), "SELECT phase FROM handoff WHERE phase = 'checkpointed'"),
    )
    if ('refused' in answer) return yield* remember(home, answer.refused)
    if (answer.value.length === 0)
      return yield* remember(
        home,
        refusalOf(
          'not-checkpointed',
          'no checkpoint of this home is on disk',
          'run `checkpoint` before `release`: a release without a verified copy loses the installation',
        ),
      )
    const anchorUrl = yield* Ref.get(home.anchor)
    const release = yield* call({
      url: anchorUrl,
      path: '/release',
      body: {
        installation: home.installation,
        generation: yield* Ref.get(home.generation),
        epoch: yield* Ref.get(home.epoch),
        instance: home.instance,
      },
      schema: ReleaseReply,
    }).pipe(
      Effect.map(Option.some),
      Effect.catch(() => Effect.succeed(Option.none<ReleaseReply>())),
    )
    if (Option.isNone(release))
      return yield* remember(
        home,
        refusalOf(
          'authority-unreachable',
          `the anchor at ${anchorUrl} did not answer`,
          'Keep the source parked and retry: nothing is released until the anchor confirms it',
        ),
      )
    if (!release.value.released) return yield* remember(home, refusalOf('release-refused', release.value.reason, release.value.hint))

    return { ...accepted, released: true }
  })

const discardRestore = (home: Home) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.remove(path.join(home.dir, '.handoff', 'staged'), { recursive: true, force: true })
    yield* Ref.set(home.restore, 'discarded')

    return accepted
  })

const stateOf = (home: Home) =>
  Effect.gen(function* () {
    const current = yield* Ref.get(home.db)
    const restore = yield* Ref.get(home.restore)
    const lastRefusal = yield* Ref.get(home.lastRefusal)
    const base = {
      installation: home.installation,
      generation: yield* Ref.get(home.generation),
      epoch: yield* Ref.get(home.epoch),
      instance: home.instance,
      url: yield* Ref.get(home.url),
      parked: yield* Ref.get(home.parked),
      restore,
      lastRefusal: Option.getOrNull(Option.map(lastRefusal, refusal => ({ code: refusal.code, reason: refusal.reason, hint: refusal.hint }))),
    }

    if (Option.isNone(current))
      return {
        ...base,
        database: 'not-opened' as const,
        cursors: null,
        approvals: [],
        staging: [],
        artifacts: [],
        acl: [],
        workers: [],
      }
    const client = current.value
    return {
      ...base,
      database: 'open' as const,
      cursors: yield* cursorsOf(client),
      approvals: yield* query(client, ApprovalRow, 'SELECT id, label, status FROM approval ORDER BY id'),
      staging: yield* query(client, HashedRow, 'SELECT path, sha256 FROM staging ORDER BY path'),
      artifacts: yield* query(client, HashedRow, 'SELECT path, sha256 FROM artifact ORDER BY path'),
      acl: yield* query(client, AclRow, 'SELECT participant, rights FROM acl ORDER BY participant'),
      workers: yield* query(client, WorkerRow, 'SELECT session, epoch, state FROM worker ORDER BY session'),
    }
  })

/** The home's routes. Every mutation of the data goes through `fenced`; reads and the staging of a move do not. */
const homeRoutes = (home: Home, scope: Scope.Scope) => {
  const gate = Effect.gen(function* () {
    const parked = yield* Ref.get(home.parked)
    if (parked)
      return yield* remember(
        home,
        refusalOf(
          'parked',
          'this home is parked for a move',
          'nothing new starts here; resume with `resume` if the move was aborted, or finish it with `release`',
        ),
      )

    return undefined
  })
  return {
    'POST /write': Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ text: Schema.String }))
      const stopped = yield* gate
      if (stopped !== undefined) return json({ ...stopped, seq: 0, cursors: zero })
      const fence = yield* fenced(home)
      if (fence !== undefined) return json({ ...fence, seq: 0, cursors: zero })
      const answer = yield* withDb(
        home,
        refusalOf('not-open', 'this home has no database open', 'an inactive home has no ingress: the anchor grant comes first'),
        client =>
          Effect.gen(function* () {
            const at = yield* Clock.currentTimeMillis
            yield* client.unsafe('INSERT INTO event (text, at) VALUES (?, ?)', [input.text, at])
            const rows = yield* query(client, EventRow, 'SELECT seq, text FROM event ORDER BY seq DESC LIMIT 1')
            const seq = rows[0]?.seq ?? 0
            yield* client.unsafe("UPDATE cursor SET value = ? WHERE name IN ('bus', 'journal')", [seq])

            return { seq, cursors: yield* cursorsOf(client) }
          }),
      )

      if ('refused' in answer) return json({ ...answer.refused, seq: 0, cursors: zero })
      return json({ ...accepted, ...answer.value })
    }),
    'POST /approval': Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ id: Schema.String, label: Schema.String }))
      const stopped = yield* gate
      if (stopped !== undefined) return json({ ...stopped, id: input.id, status: 'none' })
      const fence = yield* fenced(home)
      if (fence !== undefined) return json({ ...fence, id: input.id, status: 'none' })
      const answer = yield* withDb(home, refusalOf('not-open', 'no database is open', 'open the home first'), client =>
        Effect.gen(function* () {
          yield* client.unsafe("INSERT INTO approval (id, label, status) VALUES (?, ?, 'pending')", [input.id, input.label])

          return input.id
        }),
      )

      if ('refused' in answer) return json({ ...answer.refused, id: input.id, status: 'none' })
      return json({ ...accepted, id: answer.value, status: 'pending' })
    }),
    'POST /decide': Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ id: Schema.String, decision: Schema.String }))
      const fence = yield* fenced(home)
      if (fence !== undefined) return json({ ...fence, id: input.id, status: 'none' })
      const answer = yield* withDb(home, refusalOf('not-open', 'no database is open', 'open the home first'), client =>
        Effect.gen(function* () {
          const changed = yield* client.unsafe("UPDATE approval SET status = ? WHERE id = ? AND status = 'pending'", [input.decision, input.id])
          const rows = yield* query(client, ApprovalRow, 'SELECT id, label, status FROM approval WHERE id = ?', [input.id])

          return { changed: changed.length, status: rows[0]?.status ?? 'missing' }
        }),
      )

      if ('refused' in answer) return json({ ...answer.refused, id: input.id, status: 'none' })
      if (answer.value.status === 'missing')
        return json({
          ...refusalOf(
            'unknown-approval',
            `${input.id} is not an approval of this installation`,
            'the id is part of the moved state: a missing one means the copy did not restore',
          ),
          id: input.id,
          status: 'missing',
        })
      // Applied once: a second decision on the same id changes nothing, in either home's opinion.
      return json({ ...accepted, id: input.id, status: answer.value.status })
    }),
    'POST /stage': Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ path: Schema.String, text: Schema.String }))
      const fence = yield* fenced(home)
      if (fence !== undefined) return json({ ...fence, sha256: '' })
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const digest = yield* Digest.Digest
      const answer = yield* withDb(home, refusalOf('not-open', 'no database is open', 'open the home first'), client =>
        Effect.gen(function* () {
          const target = path.join(home.dir, 'staging', input.path)
          yield* fs.makeDirectory(path.dirname(target), { recursive: true })
          yield* fs.writeFileString(target, input.text)
          const sha256 = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(input.text))
          yield* client.unsafe('INSERT INTO staging (path, sha256) VALUES (?, ?) ON CONFLICT (path) DO UPDATE SET sha256 = ?', [input.path, sha256, sha256])

          return sha256
        }),
      )

      if ('refused' in answer) return json({ ...answer.refused, sha256: '' })
      return json({ ...accepted, sha256: answer.value })
    }),
    'POST /worker': Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ session: Schema.String }))
      const fence = yield* fenced(home)
      if (fence !== undefined) return json(fence)
      const answer = yield* withDb(home, refusalOf('not-open', 'no database is open', 'open the home first'), client =>
        Effect.gen(function* () {
          const epoch = yield* Ref.get(home.epoch)
          yield* client.unsafe(
            "INSERT INTO worker (session, epoch, state) VALUES (?, ?, 'active') ON CONFLICT (session) DO UPDATE SET epoch = ?, state = 'active'",
            [input.session, epoch, epoch],
          )

          return epoch
        }),
      )

      if ('refused' in answer) return json(answer.refused)
      return json(accepted)
    }),
    'POST /seed': Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(
        Schema.Struct({
          thread: Schema.String,
          run: Schema.String,
          participant: Schema.String,
          artifact: Schema.Struct({ path: Schema.String, text: Schema.String }),
          pins: Schema.Record(Schema.String, Schema.String),
        }),
      )
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const digest = yield* Digest.Digest
      const fence = yield* fenced(home)
      if (fence !== undefined) return json(fence)
      // What a real home already holds: a thread, a running run, an ACL grant, an attachment and the pins it runs on.
      const answer = yield* withDb(home, refusalOf('not-open', 'no database is open', 'open the home first'), client =>
        Effect.gen(function* () {
          yield* client.unsafe('INSERT INTO thread (id, title) VALUES (?, ?)', [input.thread, `thread ${input.thread}`])
          yield* client.unsafe("INSERT INTO run (id, thread, status) VALUES (?, ?, 'running')", [input.run, input.thread])
          yield* client.unsafe('INSERT INTO acl (participant, rights) VALUES (?, ?)', [input.participant, 'thread:write'])
          const target = path.join(home.dir, 'artifacts', input.artifact.path)
          yield* fs.makeDirectory(path.dirname(target), { recursive: true })
          yield* fs.writeFileString(target, input.artifact.text)
          const sha256 = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(input.artifact.text))
          yield* client.unsafe('INSERT INTO artifact (path, sha256) VALUES (?, ?)', [input.artifact.path, sha256])
          for (const [plugin, version] of Object.entries(input.pins))
            yield* client.unsafe('INSERT INTO pin (plugin, version) VALUES (?, ?) ON CONFLICT (plugin) DO UPDATE SET version = ?', [plugin, version, version])
        }),
      )

      if ('refused' in answer) return json(answer.refused)
      return json(accepted)
    }),
    'POST /events': Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ after: Schema.Int }))
      const answer = yield* withDb(home, refusalOf('not-open', 'no database is open', 'a reader is attached to the home, not to a machine'), client =>
        Effect.gen(function* () {
          const events = yield* query(client, EventRow, 'SELECT seq, text FROM event WHERE seq > ? ORDER BY seq', [input.after])

          return { events, cursors: yield* cursorsOf(client) }
        }),
      )

      if ('refused' in answer) return json({ ...answer.refused, events: [], cursors: zero })
      return json({ ...accepted, ...answer.value })
    }),
    'POST /park': Effect.map(
      Effect.gen(function* () {
        const fence = yield* fenced(home)
        if (fence !== undefined) return fence
        return yield* park(home)
      }),
      body => json(body),
    ),
    'POST /resume': Effect.gen(function* () {
      const fence = yield* fenced(home)
      if (fence !== undefined) return json(fence)
      yield* Ref.set(home.parked, false)
      const answer = yield* withDb(home, refusalOf('not-open', 'no database is open', 'open the home first'), client =>
        Effect.as(client.unsafe("UPDATE run SET status = 'running' WHERE status = 'parked'"), undefined),
      )

      if ('refused' in answer) return json(answer.refused)
      return json(accepted)
    }),
    'POST /checkpoint': Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ to: Schema.String, out: Schema.String }))
      const fence = yield* fenced(home)

      if (fence !== undefined) return json(fence)
      return json(yield* checkpoint(home, input))
    }),
    'POST /restore': Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ checkpoint: Schema.String }))

      return json(yield* restore(home, input))
    }),
    'POST /open': Effect.gen(function* () {
      const answer = yield* openRestored(home, scope)

      return json(answer)
    }),
    'POST /release': Effect.map(releaseHome(home), body => json(body)),
    'POST /abort': Effect.map(discardRestore(home), body => json(body)),
    'POST /anchor': Effect.gen(function* () {
      const input = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ url: Schema.String }))
      yield* Ref.set(home.anchor, input.url)

      return json(accepted)
    }),
    'GET /state': Effect.map(stateOf(home), body => json(body)),
    'POST /state': Effect.map(stateOf(home), body => json(body)),
  } as const
}

// ---------------------------------------------------------------------------------------------------------------------
// The anchor: the authority both homes ask, in its own process and its own file.
// ---------------------------------------------------------------------------------------------------------------------

const anchorSchema = [
  `CREATE TABLE IF NOT EXISTS authority (
     installation TEXT PRIMARY KEY,
     generation INTEGER NOT NULL,
     epoch INTEGER NOT NULL,
     holder TEXT,
     route TEXT
   )`,
]

interface Anchor {
  readonly url: string
  readonly db: Db
}

const readAuthority = (anchor: Anchor, installation: string) =>
  Effect.gen(function* () {
    const rows = yield* query(anchor.db, Authority, 'SELECT installation, generation, epoch, holder, route FROM authority WHERE installation = ?', [
      installation,
    ])

    return rows[0]
  })

/** Naive first version: each home is its own authority; the anchor only records what it was told. */
const anchorRoutes = (anchor: Anchor) => ({
  'POST /acquire': Effect.gen(function* () {
    const input = yield* HttpServerRequest.schemaBodyJson(AcquireRequest)
    const existing = yield* readAuthority(anchor, input.installation)
    const remember = (granted: boolean, reason: string, hint: string) =>
      json({ granted, authority: existing ?? { installation: input.installation, generation: 0, epoch: 0, holder: null, route: null }, reason, hint })
    if (existing === undefined) {
      if (input.generation !== 1)
        return remember(
          false,
          `generation ${input.generation} was never recorded for ${input.installation}`,
          'a new installation starts at generation 1: an unrecorded generation is not an authority',
        )
      const first: Authority = { installation: input.installation, generation: 1, epoch: 1, holder: input.instance, route: input.url }
      yield* anchor.db.unsafe('INSERT INTO authority (installation, generation, epoch, holder, route) VALUES (?, ?, ?, ?, ?)', [
        first.installation,
        first.generation,
        first.epoch,
        first.holder,
        first.route,
      ])
      return json({ granted: true, authority: first, reason: '', hint: '' })
    }
    // One installation, one holder: the generation and epoch only move through a release that proved the stop.
    if (input.generation < existing.generation)
      return remember(
        false,
        `generation ${existing.generation} is live elsewhere; this copy holds generation ${input.generation}`,
        'do not reopen a copy that was moved: open the home that took the next generation',
      )
    if (input.generation > existing.generation) {
      if (existing.holder !== null)
        return remember(
          false,
          `${existing.holder} still holds generation ${existing.generation}`,
          'park that home and release it first: a target never takes an installation from a live source',
        )
      if (input.generation !== existing.generation + 1)
        return remember(
          false,
          `generation ${input.generation} skips ${existing.generation}`,
          `claim generation ${existing.generation + 1}, one after the released one`,
        )
      const next: Authority = {
        installation: input.installation,
        generation: input.generation,
        epoch: existing.epoch + 1,
        holder: input.instance,
        route: input.url,
      }
      yield* anchor.db.unsafe('UPDATE authority SET generation = ?, epoch = ?, holder = ?, route = ? WHERE installation = ?', [
        next.generation,
        next.epoch,
        next.holder,
        next.route,
        input.installation,
      ])
      return json({ granted: true, authority: next, reason: '', hint: '' })
    }
    if (existing.holder === null)
      return remember(false, `generation ${existing.generation} was released`, 'a release is one-way: only the next generation may claim the installation')
    if (existing.holder !== input.instance)
      return remember(
        false,
        `${existing.holder} holds generation ${existing.generation} epoch ${existing.epoch}`,
        'the holder releases before any other home may claim it; never elect by timeout',
      )
    const renewed: Authority = { ...existing, route: input.url }
    yield* anchor.db.unsafe('UPDATE authority SET route = ? WHERE installation = ?', [renewed.route, input.installation])

    return json({ granted: true, authority: renewed, reason: '', hint: '' })
  }),
  'POST /release': Effect.gen(function* () {
    const input = yield* HttpServerRequest.schemaBodyJson(ReleaseRequest)
    const existing = yield* readAuthority(anchor, input.installation)
    const no = (reason: string, hint: string) =>
      json({ released: false, authority: existing ?? { installation: input.installation, generation: 0, epoch: 0, holder: null, route: null }, reason, hint })
    if (existing === undefined) return no(`${input.installation} has no authority here`, 'nothing to release: the anchor never heard of this installation')
    if (existing.holder === null) return no(`generation ${existing.generation} is already released`, 'the next home claims it with the next generation')
    if (existing.holder !== input.instance || existing.generation !== input.generation || existing.epoch !== input.epoch)
      return no(
        `${existing.holder} holds generation ${existing.generation} epoch ${existing.epoch}, not ${input.instance} generation ${input.generation} epoch ${input.epoch}`,
        'only the recorded holder releases its own generation',
      )
    yield* anchor.db.unsafe('UPDATE authority SET holder = NULL, route = NULL WHERE installation = ?', [input.installation])

    return json({ released: true, authority: { ...existing, holder: null, route: null }, reason: '', hint: '' })
  }),
  'POST /fence': Effect.gen(function* () {
    const input = yield* HttpServerRequest.schemaBodyJson(FenceRequest)
    const existing = yield* readAuthority(anchor, input.installation)

    if (existing === undefined)
      return json({
        allowed: false,
        reason: `${input.installation} has no authority here`,
        hint: 'this home was never enrolled with the anchor: a checkpoint of it cannot write anywhere',
      })
    if (existing.holder === null)
      return json({
        allowed: false,
        reason: `generation ${existing.generation} is released`,
        hint: 'a released home writes nothing: the target that took the next generation is the installation now',
      })
    if (existing.holder !== input.instance)
      return json({
        allowed: false,
        reason: `${existing.holder} holds generation ${existing.generation}`,
        hint: 'one installation has one holder; this home is a stale copy',
      })
    if (existing.generation !== input.generation || existing.epoch !== input.epoch)
      return json({
        allowed: false,
        reason: `this home writes generation ${input.generation} epoch ${input.epoch} and the installation is at generation ${existing.generation} epoch ${existing.epoch}`,
        hint: 'a stale epoch never writes: a move fences the old home at the authority, not at its own disk',
      })
    return json({ allowed: true, reason: '', hint: '' })
  }),
  'POST /route': Effect.gen(function* () {
    const input = yield* HttpServerRequest.schemaBodyJson(RouteRequest)
    const authority = yield* readAuthority(anchor, input.installation)

    return json({ url: authority?.route ?? null, generation: authority?.generation ?? 0, epoch: authority?.epoch ?? 0 })
  }),
  'GET /state': Effect.map(anchorState(anchor), authorities => json({ authorities })),
  'POST /state': Effect.map(anchorState(anchor), authorities => json({ authorities })),
})

const anchorState = (anchor: Anchor) =>
  query(anchor.db, Authority, 'SELECT installation, generation, epoch, holder, route FROM authority ORDER BY installation')

// ---------------------------------------------------------------------------------------------------------------------
// Serving: one catch-all handler per process, dispatching on `METHOD /path`, printing the bound URL once.
// ---------------------------------------------------------------------------------------------------------------------

/** What a route may ask for: the request itself, and the platform services the whole process provides once. */
type RouteServices = HttpServerRequest.HttpServerRequest | FileSystem.FileSystem | Path.Path | Digest.Digest | HttpClient.HttpClient | Reactivity.Reactivity
type Handler = Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, RouteServices>

const serve = (options: { readonly label: string; readonly port: number; readonly host: string; readonly routes: Record<string, Handler> }) =>
  Effect.gen(function* () {
    const server = yield* makeNodeHttpServer({ port: options.port, host: options.host, websocket: { clientTracking: false } })
    const app = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const path = new URL(request.url, 'http://127.0.0.1').pathname
      const handler = options.routes[`${request.method} ${path}`]
      if (handler === undefined)
        return json(
          refusalOf(
            'no-route',
            `${request.method} ${path} is not a route of ${options.label}`,
            'the routes are the protocol above: write, approval, decide, stage, worker, events, park, checkpoint, restore, open, release, abort',
          ),
          404,
        )
      return yield* handler
    }).pipe(
      Effect.catchCause(cause =>
        Effect.succeed(
          json(
            refusalOf(
              'internal',
              `${options.label} failed: ${Cause.pretty(cause)}`,
              'the process log has the cause; the home state is unchanged by a failed request',
            ),
            500,
          ),
        ),
      ),
    )
    yield* server.serve(app)
    const url = HttpServer.formatAddress(server.address)
    yield* Console.log(`${options.label}: ${url}`)

    return url
  })

// ---------------------------------------------------------------------------------------------------------------------
// The command line.
// ---------------------------------------------------------------------------------------------------------------------

interface Arguments {
  readonly role: 'anchor' | 'home'
  readonly state: string
  readonly home: string
  readonly installation: string
  readonly generation: number
  readonly instance: string
  readonly anchor: string
  readonly boot: 'acquire' | 'inactive'
  readonly port: number
}

const usage = `node poc/machine-home-handoff/main.ts <anchor|home> [flags]

anchor  --state <file>                      the authority's own SQLite file
home    --home <dir>                        this copy of the installation
        --installation <id> --generation <n> --instance <name>
        --anchor <url> --boot <acquire|inactive> --port <n>`

const argumentOf = (argv: ReadonlyArray<string>, name: string) => {
  const index = argv.indexOf(`--${name}`)
  return index === -1 ? undefined : argv[index + 1]
}

const parse = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const role = argv[0]
    if (role !== 'anchor' && role !== 'home') return yield* Effect.fail(new Error(usage))
    const boot = argumentOf(argv, 'boot') ?? 'inactive'
    if (boot !== 'acquire' && boot !== 'inactive') return yield* Effect.fail(new Error(usage))

    return {
      role,
      state: argumentOf(argv, 'state') ?? 'anchor.sqlite',
      home: argumentOf(argv, 'home') ?? 'home',
      installation: argumentOf(argv, 'installation') ?? 'installation',
      generation: Number(argumentOf(argv, 'generation') ?? '1'),
      instance: argumentOf(argv, 'instance') ?? 'instance',
      anchor: argumentOf(argv, 'anchor') ?? 'http://127.0.0.1:0',
      boot,
      port: Number(argumentOf(argv, 'port') ?? '0'),
    } satisfies Arguments
  })

const program = Effect.gen(function* () {
  const options = yield* parse((yield* (yield* Stdio.Stdio).args).filter(argument => argument !== '--'))
  if (options.role === 'anchor') {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.resolve(options.state)
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    const db = yield* SqliteModule.SqliteClient.make({ filename: file })
    yield* Effect.forEach(anchorSchema, statement => db.unsafe(statement), { discard: true })
    yield* serve({ label: 'anchor', port: options.port, host: '127.0.0.1', routes: anchorRoutes({ url: '', db }) })
    return yield* Effect.never
  }
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const scope = yield* Scope.make()
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void))
  const dir = path.resolve(options.home)
  yield* Effect.forEach(['data', 'artifacts', 'staging', 'identity'], directory => fs.makeDirectory(path.join(dir, directory), { recursive: true }), {
    discard: true,
  })
  const home = yield* newHome({
    dir,
    installation: options.installation,
    generation: options.generation,
    instance: options.instance,
    anchor: options.anchor,
  })
  const url = yield* serve({ label: 'home', port: options.port, host: '127.0.0.1', routes: homeRoutes(home, scope) })
  yield* Ref.set(home.url, url)
  // A source boots as the current holder; a move target boots inactive and waits for `restore` then `open`.
  if (options.boot === 'acquire') {
    const acquire = yield* call({
      url: options.anchor,
      path: '/acquire',
      body: { installation: options.installation, generation: options.generation, instance: options.instance, url },
      schema: AcquireReply,
    }).pipe(
      Effect.map(Option.some),
      Effect.catch(() => Effect.succeed(Option.none<AcquireReply>())),
    )
    if (Option.isNone(acquire) || !acquire.value.granted) {
      const reply = refusalOf(
        'acquire-refused',
        Option.isNone(acquire) ? `the anchor did not answer at ${options.anchor}` : acquire.value.reason,
        Option.isNone(acquire) ? 'start the anchor first: no home writes without it' : acquire.value.hint,
      )
      yield* Ref.set(home.lastRefusal, Option.some(reply))
      yield* Console.log(`home: not open (${reply.code}: ${reply.reason})`)
    } else {
      yield* Ref.set(home.epoch, acquire.value.authority.epoch)
      yield* openDatabase(home, scope)
      yield* Console.log(`home: open ${options.installation} generation ${acquire.value.authority.generation} epoch ${acquire.value.authority.epoch}`)
    }
  }
  return yield* Effect.never
})

if (import.meta.main) {
  const runnable = program.pipe(Effect.scoped, Effect.provide(platform))
  NodeRuntime.runMain(runnable)
}
