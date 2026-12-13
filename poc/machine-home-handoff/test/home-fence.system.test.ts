import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Deferred, Effect, FileSystem, Layer, Path, Ref, Schema, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import {
  AnchorState,
  ApprovalReply,
  CheckpointReply,
  EventsReply,
  HomeState,
  OpenReply,
  ParkReply,
  ReleaseHomeReply,
  Reply,
  RestoreReply,
  RouteReply,
  StageReply,
  WriteReply,
} from '../main.ts'

/**
 * The whole move, over real processes and real loopback HTTP: an anchor (the only authority), a source home and a target
 * home. Nothing here is mocked, so what fails here fails on two machines.
 *
 * Measured on this Linux box: one role boots in 1.3–1.9 s from cold (node strips the TypeScript, then Effect, node:sqlite
 * and the HTTP server load), and a test that boots three roles and moves the state runs 6.5–20 s on a box shared with
 * other agents' suites (load average 20–50 while these numbers were taken). 60 s is that budget, not a licence to wait.
 */
const timeout = 60_000

const platform = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)

const script = 'poc/machine-home-handoff/main.ts'

const decode = <A, I>(schema: Schema.ConstraintDecoder<A, I>) => Schema.decodeUnknownEffect(schema)

const post = <A, I>(options: { readonly url: string; readonly path: string; readonly schema: Schema.ConstraintDecoder<A, I>; readonly body?: unknown }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(`${options.url}${options.path}`)
    const response = yield* client.execute(options.body === undefined ? request : HttpClientRequest.bodyJsonUnsafe(request, options.body))
    const text = yield* response.text
    // A reply that does not decode names its endpoint and shows what came back, so a protocol drift is one line.
    return yield* decode(options.schema)(JSON.parse(text)).pipe(
      Effect.mapError(error => new Error(`${options.path} answered ${response.status} and did not decode (${error.message}): ${text.slice(0, 400)}`)),
    )
  })

/** A refusal is an assertion about the code and carries the reason and the hint, so a failure reads like the product. */
const refusedWith = (reply: Reply, code: string, what: string) => {
  assert.strictEqual(reply.ok, false, `${what}: expected the refusal ${code}, got ok (${reply.code})`)
  assert.strictEqual(reply.code, code, `${what}: expected ${code}, got ${reply.code} — ${reply.reason} / ${reply.hint}`)
}

interface Running {
  readonly url: string
  /** Resolves once the home has settled its boot: `home: open …` or `home: not open (…)`. */
  readonly settled: Deferred.Deferred<void>
  readonly stop: Effect.Effect<void>
}

/**
 * One role as a real child process: the URL from the line it prints once listening, plus (for a home that acquires at
 * boot) the line it prints once it is open or has refused. Nothing here sleeps: both are signals from the process.
 */
const spawn = (options: { readonly args: ReadonlyArray<string>; readonly waitForBoot: boolean }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const host = yield* Host
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const file = path.join(import.meta.dirname, '..', 'main.ts')
    const child = yield* spawner.spawn(ChildProcess.make(host.execPath, [file, ...options.args], { stdin: 'ignore', extendEnv: true }))
    yield* Effect.addFinalizer(() => Effect.ignore(child.kill({ killSignal: 'SIGTERM' })))
    const url = yield* Deferred.make<string>()
    const settled = yield* Deferred.make<void>()
    const label = options.args[0] === 'anchor' ? 'anchor' : 'home'
    const lines = yield* Ref.make<ReadonlyArray<string>>([])
    yield* Effect.forkScoped(
      child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach(line =>
          Ref.update(lines, seen => [...seen, line]).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                const address = new RegExp(`^${label}: (http://\\S+)$`, 'u').exec(line)?.[1]
                if (address !== undefined) return yield* Deferred.succeed(url, address)
                if (options.waitForBoot && line.startsWith('home: ')) return yield* Deferred.succeed(settled, undefined)
              }),
            ),
          ),
        ),
      ),
    )
    const listening = yield* Effect.raceFirst(
      Deferred.await(url),
      child.exitCode.pipe(
        Effect.flatMap(code => Effect.flatMap(Ref.get(lines), seen => Effect.fail(new Error(`${script} exited with ${code}: ${seen.join('\n')}`)))),
      ),
    )
    if (options.waitForBoot) yield* Deferred.await(settled)

    return {
      url: listening,
      settled,
      stop: Effect.andThen(child.kill({ killSignal: 'SIGTERM' }).pipe(Effect.ignore), child.exitCode.pipe(Effect.ignore)),
    } satisfies Running
  })

const anchorOf = (state: string) => spawn({ args: ['anchor', '--state', state], waitForBoot: false })

const homeOf = (options: {
  readonly dir: string
  readonly installation: string
  readonly generation: number
  readonly instance: string
  readonly anchor: string
  readonly boot: 'acquire' | 'inactive'
}) =>
  spawn({
    args: [
      'home',
      '--home',
      options.dir,
      '--installation',
      options.installation,
      '--generation',
      String(options.generation),
      '--instance',
      options.instance,
      '--anchor',
      options.anchor,
      '--boot',
      options.boot,
    ],
    waitForBoot: options.boot === 'acquire',
  })

const stateOf = (home: Running) => post({ url: home.url, path: '/state', schema: HomeState })
const write = (home: Running, text: string) => post({ url: home.url, path: '/write', schema: WriteReply, body: { text } })

/** The world every test needs: two home directories, an anchor file, the two out-of-band files a move needs. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-handoff-' })
  const source = path.join(root, 'a')
  const target = path.join(root, 'b')
  yield* Effect.forEach([source, target], home => fs.makeDirectory(path.join(home, 'identity'), { recursive: true }), { discard: true })

  return {
    root,
    fs,
    path,
    source,
    target,
    anchorFile: path.join(root, 'anchor', 'anchor.sqlite'),
    checkpoint: path.join(root, 'checkpoint'),
    enroll: (destinations: ReadonlyArray<string>) =>
      fs.writeFileString(path.join(source, 'enroll.json'), `${JSON.stringify({ destinations: destinations.map(installation => ({ installation })) })}\n`),
    /** The key is never in a checkpoint: the target's own copy arrives out of band, under the same alias. */
    identity: (home: string) => fs.writeFileString(`${home}/identity/installation.key`, 'poc-identity-never-in-a-checkpoint\n'),
    pins: (home: string) => fs.writeFileString(`${home}/pins.json`, `${JSON.stringify({ runtime: '0.4.1', 'workspace-jj': '1.2.0' })}\n`),
  }
})

const seed = (home: Running) =>
  post({
    url: home.url,
    path: '/seed',
    schema: Reply,
    body: {
      thread: 'thread-1',
      run: 'run-1',
      participant: 'emilia',
      artifact: { path: 'notes.md', text: 'the attachment an approval refers to\n' },
      pins: { runtime: '0.4.1', 'workspace-jj': '1.2.0' },
    },
  })

const approve = (home: Running, id: string) => post({ url: home.url, path: '/approval', schema: ApprovalReply, body: { id, label: 'push the branch' } })

const decide = (home: Running, id: string, decision: string) => post({ url: home.url, path: '/decide', schema: ApprovalReply, body: { id, decision } })

describe('a powered-off home moves to another machine without split brain', () => {
  it.live(
    'a verified target stays inert while the source holds the installation, and the moved home resumes both cursors',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.enroll(['b'])
        yield* dirs.identity(dirs.source)
        yield* dirs.identity(dirs.target)
        yield* dirs.pins(dirs.target)
        const anchor = yield* anchorOf(dirs.anchorFile)
        const source = yield* homeOf({ dir: dirs.source, installation: 'inst', generation: 1, instance: 'a-home', anchor: anchor.url, boot: 'acquire' })
        yield* seed(source)
        yield* Effect.forEach(['first', 'second', 'third'], text => write(source, text), { discard: true })
        yield* approve(source, 'approval-1')
        yield* post({ url: source.url, path: '/stage', schema: StageReply, body: { path: 'scratch/plan.md', text: 'the declared scratch state\n' } })
        yield* post({ url: source.url, path: '/worker', schema: Reply, body: { session: 'worker-1' } })
        const beforeMove = yield* stateOf(source)
        assert.deepStrictEqual(beforeMove.cursors, { bus: 3, journal: 3 }, 'three events, both cursors at three')
        assert.strictEqual(beforeMove.database, 'open')

        yield* post({ url: source.url, path: '/park', schema: ParkReply, body: {} })
        refusedWith(yield* write(source, 'after the park'), 'parked', 'a parked home accepts no new work')
        const checkpoint = yield* post({ url: source.url, path: '/checkpoint', schema: CheckpointReply, body: { to: 'b', out: dirs.checkpoint } })
        assert.strictEqual(checkpoint.ok, true, `checkpoint: ${checkpoint.code} ${checkpoint.reason}`)

        const target = yield* homeOf({ dir: dirs.target, installation: 'inst', generation: 1, instance: 'b-home', anchor: anchor.url, boot: 'inactive' })
        const restore = yield* post({ url: target.url, path: '/restore', schema: RestoreReply, body: { checkpoint: dirs.checkpoint } })
        assert.deepStrictEqual(
          [restore.ok, restore.files, restore.databaseSha256],
          [true, 2, checkpoint.databaseSha256],
          `restore: ${restore.code} ${restore.reason}`,
        )
        assert.strictEqual((yield* stateOf(target)).restore, 'verified')

        // Red line 1: the source is parked but has not released, so the target may not open, and has no ingress.
        const early = yield* post({ url: target.url, path: '/open', schema: OpenReply, body: {} })
        refusedWith(early, 'acquire-refused', 'the target cannot open while the source still holds the installation')
        const inert = yield* stateOf(target)
        assert.deepStrictEqual([inert.database, inert.restore], ['not-opened', 'verified'], 'the verified copy stays staged, unopened')
        refusedWith(yield* write(target, 'a write from the target'), 'not-authoritative', 'the target writes nothing: the anchor names the holder')
        const routeBefore = yield* post({ url: anchor.url, path: '/route', schema: RouteReply, body: { installation: 'inst' } })
        assert.strictEqual(routeBefore.url, source.url, 'the installation still routes to the source')

        // The commit: the source releases on its stop proof, then the target takes the next generation.
        const release = yield* post({ url: source.url, path: '/release', schema: ReleaseHomeReply, body: {} })
        assert.strictEqual(release.released, true, `release: ${release.code} ${release.reason}`)
        const opened = yield* post({ url: target.url, path: '/open', schema: OpenReply, body: {} })
        assert.deepStrictEqual([opened.ok, opened.generation, opened.epoch], [true, 2, 2], `open: ${opened.code} ${opened.reason} / ${opened.hint}`)
        const routeAfter = yield* post({ url: anchor.url, path: '/route', schema: RouteReply, body: { installation: 'inst' } })
        assert.strictEqual(routeAfter.url, target.url, 'the same stable endpoint now points at the target')

        // Red line 3: the same thread state, both cursors, the pending approval, the staged file, the worker session.
        const moved = yield* stateOf(target)
        assert.deepStrictEqual(moved.cursors, { bus: 4, journal: 4 }, 'the move itself is one redacted event on top of the four')
        assert.deepStrictEqual(moved.staging, beforeMove.staging, 'the declared scratch state moved with its checksums')
        assert.deepStrictEqual(moved.artifacts, beforeMove.artifacts, 'the referenced artifacts moved with their checksums')
        assert.deepStrictEqual(moved.acl, beforeMove.acl, 'the ACLs moved with the installation')
        assert.deepStrictEqual(moved.workers, [{ session: 'worker-1', epoch: 1, state: 'stale' }], 'the worker session survives, its old epoch does not')
        const resumed = yield* post({ url: target.url, path: '/events', schema: EventsReply, body: { after: 1 } })
        assert.deepStrictEqual(
          resumed.events.map(event => event.text),
          ['second', 'third', 'moved to generation 2'],
          'a client that held cursor 1 resumes on the target without a reset, and the move event names no machine',
        )
        assert.deepStrictEqual((yield* decide(target, 'approval-1', 'approved')).status, 'approved', 'the pending approval is still valid under its own id')
        assert.strictEqual((yield* decide(target, 'approval-1', 'denied')).status, 'approved', 'a decision is applied once, never twice')

        // Red line 2: the old home boots again and refuses. It never opens its database, so it cannot write even locally.
        yield* source.stop
        const rebooted = yield* homeOf({ dir: dirs.source, installation: 'inst', generation: 1, instance: 'a-home', anchor: anchor.url, boot: 'acquire' })
        const stale = yield* stateOf(rebooted)
        assert.deepStrictEqual([stale.database, stale.lastRefusal?.code], ['not-opened', 'acquire-refused'], 'the old home does not reopen its own copy')
        assert.match(stale.lastRefusal?.reason ?? '', /generation 2 is live elsewhere/u, `the reason names the number: ${stale.lastRefusal?.reason}`)
        refusedWith(
          yield* write(rebooted, 'a write from the retired source'),
          'not-authoritative',
          'a retired home writes nothing: the anchor names the new holder',
        )
        const authority = yield* post({ url: anchor.url, path: '/state', schema: AnchorState, body: undefined })
        assert.deepStrictEqual(
          authority.authorities.map(row => [row.installation, row.generation, row.epoch, row.route]),
          [['inst', 2, 2, target.url]],
          'one installation, one generation, one route to the target',
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    timeout,
  )

  it.live(
    'aborting before the authority commit keeps the source as the installation and discards the staged copy',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.enroll(['b'])
        yield* dirs.identity(dirs.source)
        yield* dirs.identity(dirs.target)
        yield* dirs.pins(dirs.target)
        const anchor = yield* anchorOf(dirs.anchorFile)
        const source = yield* homeOf({ dir: dirs.source, installation: 'inst', generation: 1, instance: 'a-home', anchor: anchor.url, boot: 'acquire' })
        yield* seed(source)
        yield* write(source, 'before the move')
        yield* post({ url: source.url, path: '/park', schema: ParkReply, body: {} })
        yield* post({ url: source.url, path: '/checkpoint', schema: CheckpointReply, body: { to: 'b', out: dirs.checkpoint } })
        const target = yield* homeOf({ dir: dirs.target, installation: 'inst', generation: 1, instance: 'b-home', anchor: anchor.url, boot: 'inactive' })
        yield* post({ url: target.url, path: '/restore', schema: RestoreReply, body: { checkpoint: dirs.checkpoint } })
        refusedWith(
          yield* post({ url: target.url, path: '/open', schema: OpenReply, body: {} }),
          'acquire-refused',
          'the target may not open before the source releases',
        )

        // The operator aborts: nothing was committed, so the source resumes and nothing moved.
        yield* post({ url: source.url, path: '/resume', schema: Reply, body: {} })
        assert.strictEqual((yield* write(source, 'after the abort')).ok, true, 'the source is still the installation')
        yield* post({ url: target.url, path: '/abort', schema: Reply, body: {} })
        const discarded = yield* stateOf(target)
        assert.deepStrictEqual([discarded.restore, discarded.database], ['discarded', 'not-opened'])
        assert.strictEqual(
          yield* dirs.fs.exists(`${dirs.target}/.handoff/staged`),
          false,
          'the staged copy is gone, so a later move cannot open a half-copied restore',
        )
        const route = yield* post({ url: anchor.url, path: '/route', schema: RouteReply, body: { installation: 'inst' } })
        assert.strictEqual(route.url, source.url, 'the stable endpoint never moved')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    timeout,
  )

  it.live(
    'an unreachable anchor pauses both homes instead of letting one elect itself',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.enroll(['b'])
        yield* dirs.identity(dirs.source)
        yield* dirs.identity(dirs.target)
        yield* dirs.pins(dirs.target)
        const first = yield* anchorOf(dirs.anchorFile)
        const source = yield* homeOf({ dir: dirs.source, installation: 'inst', generation: 1, instance: 'a-home', anchor: first.url, boot: 'acquire' })
        yield* seed(source)
        assert.strictEqual((yield* write(source, 'while the anchor answers')).ok, true)
        yield* post({ url: source.url, path: '/park', schema: ParkReply, body: {} })
        yield* post({ url: source.url, path: '/checkpoint', schema: CheckpointReply, body: { to: 'b', out: dirs.checkpoint } })
        const target = yield* homeOf({ dir: dirs.target, installation: 'inst', generation: 1, instance: 'b-home', anchor: first.url, boot: 'inactive' })
        yield* post({ url: target.url, path: '/restore', schema: RestoreReply, body: { checkpoint: dirs.checkpoint } })
        yield* post({ url: source.url, path: '/resume', schema: Reply, body: {} })

        // The authority is gone: neither home may write, and neither may grant itself the installation.
        yield* first.stop
        refusedWith(yield* write(source, 'while the anchor is down'), 'authority-unreachable', 'the source pauses without its anchor')
        const blocked = yield* post({ url: target.url, path: '/open', schema: OpenReply, body: {} })
        refusedWith(blocked, 'authority-unreachable', 'the target cannot elect itself either')
        assert.match(blocked.hint, /never open a restored copy on a self-granted authority/u, `the hint names the rule: ${blocked.hint}`)

        // The anchor comes back on the same file: the recorded generation still names the source, so nothing was elected.
        const second = yield* anchorOf(dirs.anchorFile)
        yield* Effect.forEach([source, target], home => post({ url: home.url, path: '/anchor', schema: Reply, body: { url: second.url } }), { discard: true })
        assert.strictEqual((yield* write(source, 'after the anchor returned')).ok, true, 'the recorded holder resumes, unchanged')
        refusedWith(yield* post({ url: target.url, path: '/open', schema: OpenReply, body: {} }), 'acquire-refused', 'the target is still not the installation')
        const authority = yield* post({ url: second.url, path: '/state', schema: AnchorState, body: undefined })
        assert.deepStrictEqual(
          authority.authorities.map(row => [row.generation, row.epoch, row.route]),
          [[1, 1, source.url]],
          'no home elected itself while the anchor was away',
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    timeout,
  )

  it.live(
    'a checkpoint refuses an unenrolled destination and a restore refuses a home with no pinned plan or key',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.enroll([])
        yield* dirs.identity(dirs.source)
        const anchor = yield* anchorOf(dirs.anchorFile)
        const source = yield* homeOf({ dir: dirs.source, installation: 'inst', generation: 1, instance: 'a-home', anchor: anchor.url, boot: 'acquire' })
        yield* seed(source)
        yield* post({ url: source.url, path: '/park', schema: ParkReply, body: {} })
        const unenrolled = yield* post({ url: source.url, path: '/checkpoint', schema: CheckpointReply, body: { to: 'b', out: dirs.checkpoint } })
        refusedWith(unenrolled, 'destination-not-enrolled', 'a checkpoint never goes to a machine the installation was not told about')

        yield* dirs.enroll(['b'])
        const written = yield* post({ url: source.url, path: '/checkpoint', schema: CheckpointReply, body: { to: 'b', out: dirs.checkpoint } })
        assert.strictEqual(written.ok, true, `checkpoint: ${written.code} ${written.reason}`)
        assert.strictEqual(yield* dirs.fs.exists(`${dirs.checkpoint}/identity/installation.key`), false, 'the identity key is never in a checkpoint')

        const target = yield* homeOf({ dir: dirs.target, installation: 'inst', generation: 1, instance: 'b-home', anchor: anchor.url, boot: 'inactive' })
        refusedWith(
          yield* post({ url: target.url, path: '/restore', schema: RestoreReply, body: { checkpoint: dirs.checkpoint } }),
          'pins-missing',
          'a restore needs the pinned plan out of band',
        )
        yield* dirs.pins(dirs.target)
        refusedWith(
          yield* post({ url: target.url, path: '/restore', schema: RestoreReply, body: { checkpoint: dirs.checkpoint } }),
          'identity-missing',
          'a restore needs the key out of band',
        )
        yield* dirs.identity(dirs.target)
        assert.strictEqual(
          (yield* post({ url: target.url, path: '/restore', schema: RestoreReply, body: { checkpoint: dirs.checkpoint } })).ok,
          true,
          'with both, the restore verifies and stages',
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    timeout,
  )
})

/** One place the protocol's reply types are named, so a change in `main.ts` that drops one fails here first. */
export interface Protocol {
  readonly approval: typeof ApprovalReply.Type
  readonly checkpoint: typeof CheckpointReply.Type
  readonly events: typeof EventsReply.Type
  readonly open: typeof OpenReply.Type
  readonly release: typeof ReleaseHomeReply.Type
  readonly reply: Reply
  readonly restore: typeof RestoreReply.Type
  readonly state: HomeState
  readonly stateSchema: typeof AnchorState
  readonly route: typeof RouteReply.Type
  readonly stage: typeof StageReply.Type
  readonly write: typeof WriteReply.Type
}
