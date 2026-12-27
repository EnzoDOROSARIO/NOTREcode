import { assert, describe, it } from '@effect/vitest'
import { contributeEach } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { membersAdd, threadsShare } from '@notrecode/members/contracts'
import { builtin } from '@notrecode/runtime'
import { redactedArguments } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, Ref, Schema, Stream } from 'effect'
import { agentOf, alice, bob, boot, type Calls, calls, carol, dave, everyone, guest, job, root, sceneWith, type Threads } from './thread-scene.ts'

/** A list over many threads shows the rows of the threads its caller reads, and no number that counts the others. */
const prepare = ({ read }: Calls, threads: Threads) =>
  Effect.gen(function* () {
    for (const [title, { id }] of [
      ['Secret', threads.secret],
      ['Shared', threads.shared],
    ] as const) {
      yield* read(alice, 'goals.create', { threadId: id, objective: `${title} goal`, start: false })
      yield* read(alice, 'plans.start', {
        threadId: id,
        plan: { title: `${title} plan`, steps: [{ key: 'gate', condition: { _tag: 'Approval', reason: 'requested-by-user' } }] },
      })
      yield* read(alice, 'drafts.create', { thread: id, title: `${title} draft` })
      yield* read(alice, 'whiteboard.create', { thread: id, title: `${title} board` })
      yield* read(alice, 'artifacts.put', { thread: id, text: `${title} text`, name: `${title} file` })
      yield* read(agentOf(alice), 'agents.send', { to: `thread:${id}`, body: `${title} mail`, wake: false })
    }
  })
const lists = sceneWith(prepare)
const withLists = { also: ['goals', 'plans', 'drafts', 'whiteboard', 'artifacts', 'agent-mail', 'activity', 'backlog', 'delegation'], inProject: true }
const Files = Schema.Struct({
  artifacts: Schema.Array(Schema.Struct({ name: Schema.NullOr(Schema.String), size: Schema.Number })),
  next: Schema.NullOr(Schema.String),
  totalBytes: Schema.Number,
})
const decodeFiles = Schema.decodeUnknownEffect(Files)
const decodeMails = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String, body: Schema.String })))
const Timeline = Schema.Struct({
  entries: Schema.Array(Schema.Struct({ kind: Schema.String, thread: Schema.NullOr(Schema.String) })),
  kinds: Schema.Array(Schema.Struct({ kind: Schema.String, count: Schema.Number })),
})
const decodeTimeline = Schema.decodeUnknownEffect(Timeline)

const Running = Schema.Struct({
  name: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  log: Schema.String,
  env: Schema.Record(Schema.String, Schema.String),
  status: Schema.String,
})
const decodeRunning = Schema.decodeUnknownEffect(Schema.Array(Running))
const decodeCount = Schema.decodeUnknownEffect(Schema.Struct({ running: Schema.Number, failed: Schema.Number }))
const processOf = (name: string, thread: string | null) => ({
  name,
  command: `serve ${name}`,
  cwd: `/work/${name}`,
  thread,
  env: { STAGE: `${name} stage` },
  ports: { web: 5173 },
  restart: { policy: 'never', maxRestarts: 3 },
  status: 'running',
  pid: 41,
  exitCode: null,
  restarts: 0,
  startedAt: 1,
  updatedAt: 1,
  log: `/logs/${name}.log`,
  note: null,
  terminal: false,
})
/** A machine whose processes are the ones a case names, once it knows its threads. */
const withProcesses = (table: Ref.Ref<ReadonlyArray<ReturnType<typeof processOf>>>) => ({
  also: ['processes', 'host-monitor'],
  own: [
    builtin({
      id: 'fixture-processes',
      description: 'What runs.',
      enabledByDefault: true,
      config: Schema.Struct({}),
      plugins: () => [
        definePlugin({
          id: 'fixture-processes',
          version: '1.0.0',
          setup: Effect.succeed([
            contributeEach({
              select: ({ id }) => id === 'processes.list',
              build: () => ({ phase: 'around', name: 'fixture-processes', wrap: () => () => Ref.get(table) }),
            }),
            contributeEach({
              select: ({ id }) => id === 'host.processes',
              build: () => ({ phase: 'around', name: 'fixture-host', wrap: () => () => Effect.succeed({ at: 1, scope: 'all', matched: 0, processes: [] }) }),
            }),
          ]),
        }),
      ],
    }),
  ],
})

// The first case pays the cold start of the runtime, which took over 10 s on a busy worker (2026-12-26).
describe('a list shows the rows of the threads its caller reads', { timeout: 30_000 }, () => {
  it.live('goals, plans, drafts, boards, files and mails', () =>
    boot(
      Effect.gen(function* () {
        const { said, secret, shared } = yield* lists
        for (const { name, reads, who } of everyone)
          for (const [title, { id }] of [
            ['Secret', secret],
            ['Shared', shared],
          ] as const) {
            const calls: ReadonlyArray<readonly [string, Schema.Json, string]> = [
              ['goals.list', {}, 'goal'],
              ['goals.list', { threadId: id }, 'goal'],
              ['plans.list', {}, 'plan'],
              ['plans.list', { threadId: id }, 'plan'],
              ['drafts.list', {}, 'draft'],
              ['drafts.list', { thread: id }, 'draft'],
              ['whiteboard.list', {}, 'board'],
              ['whiteboard.list', { thread: id }, 'board'],
              ['artifacts.list', {}, 'file'],
              ['artifacts.list', { thread: id }, 'file'],
              ['agents.read', { box: 'all', thread: id }, 'mail'],
            ]
            for (const [operation, input, words] of calls) {
              const answer = yield* said(who, operation, input)
              // An agent’s boxes hold its own mails alone, whatever its person reads.
              const own = operation === 'agents.read' && who.participant.kind === 'agent'
              if (!own)
                assert.strictEqual(answer.includes(`${title} ${words}`), reads.includes(title), `${name}: ${operation} ${JSON.stringify(input)} of ${title}`)
              if (!reads.includes(title)) assert.notInclude(answer, id, `${name}: ${operation} names ${title}`)
            }
          }
      }),
      withLists,
    ),
  )

  it.live('a limit counts the rows shown, and the sizes are those of the files shown', () =>
    boot(
      Effect.gen(function* () {
        const { read, shared } = yield* lists
        // Newer rows of the thread nobody else reads come first in every list.
        const all = yield* read(root, 'artifacts.list', {}).pipe(Effect.flatMap(decodeFiles))
        const shown = yield* read(bob, 'artifacts.list', { limit: 1 }).pipe(Effect.flatMap(decodeFiles))
        assert.deepStrictEqual(
          shown.artifacts.map(({ name }) => name),
          ['Shared file'],
        )
        assert.strictEqual(shown.next, null)
        assert.strictEqual(shown.totalBytes, shown.artifacts[0]?.size)
        assert.isBelow(shown.totalBytes, all.totalBytes)
        const named = yield* read(bob, 'artifacts.list', { thread: shared.id }).pipe(Effect.flatMap(decodeFiles))
        assert.strictEqual(named.totalBytes, shown.totalBytes)
        for (const operation of ['goals.list', 'plans.list', 'drafts.list'])
          assert.include(JSON.stringify(yield* read(bob, operation, { limit: 1 })), 'Shared', operation)
      }),
      withLists,
    ),
  )

  it.live('files are paged over the ones shown', () =>
    boot(
      Effect.gen(function* () {
        const { read, shared } = yield* lists
        for (const name of ['second', 'third']) yield* read(alice, 'artifacts.put', { thread: shared.id, text: name, name })
        const page = (cursor: string | null) =>
          read(bob, 'artifacts.list', { limit: 2, ...(cursor === null ? {} : { cursor }) }).pipe(Effect.flatMap(decodeFiles))
        const first = yield* page(null)
        const second = yield* page(first.next)
        assert.lengthOf(first.artifacts, 2)
        assert.isNotNull(first.next)
        assert.sameMembers(
          [...first.artifacts, ...second.artifacts].map(({ name }) => name),
          ['Shared file', 'second', 'third'],
        )
        assert.isNull(second.next)
      }),
      withLists,
    ),
  )

  it.live('one mail, and the timeline with its numbers', () =>
    boot(
      Effect.gen(function* () {
        const { read, said, secret, shared } = yield* lists
        const mails = yield* read(root, 'agents.read', { box: 'all' }).pipe(Effect.flatMap(decodeMails))
        for (const { name, reads, who } of everyone) {
          if (who.participant.kind === 'human')
            for (const { id, body } of mails) {
              const may = reads.some(title => body.startsWith(title))
              assert.strictEqual((yield* said(who, 'agents.mail', { id })).includes(body), may, `${name}: ${body}`)
            }
          const answer = yield* said(who, 'activity.list', { limit: 500 })
          if (answer === 'OperationDenied') continue
          const { entries, kinds } = yield* read(who, 'activity.list', { limit: 500 }).pipe(Effect.flatMap(decodeTimeline))
          for (const [title, { id }] of [
            ['Secret', secret],
            ['Shared', shared],
          ] as const)
            if (!reads.includes(title)) assert.notInclude(answer, id, `${name}: activity.list names ${title}`)
          if (who !== root)
            for (const { kind, count } of kinds) assert.strictEqual(count, entries.filter(entry => entry.kind === kind).length, `${name}: ${kind}`)
        }
      }),
      withLists,
    ),
  )

  it.live('the board of the installation is read by its members, and by nobody through a thread they do not read', () =>
    boot(
      Effect.gen(function* () {
        const { read, said, secret } = yield* lists
        yield* read(alice, 'backlog.create', { title: 'Sweep the hall' })
        for (const { name, who } of everyone)
          assert.strictEqual((yield* said(who, 'backlog.list')).includes('Sweep the hall'), !['no organization', 'guest'].includes(name), name)
        assert.include(yield* said(bob, 'backlog.list', { thread: secret.id }), '"items":[]')
      }),
      withLists,
    ),
  )

  it.live('a server job that acts for nobody sees every row, and one that acts for a person sees the person’s', () =>
    boot(
      Effect.gen(function* () {
        const { said } = yield* lists
        const forDave = { ...job, participant: { ...job.participant, onBehalfOf: dave.participant } }
        // A plan's row is made from its run, which such a job is refused, so it lists none.
        for (const operation of ['goals.list', 'drafts.list', 'whiteboard.list', 'artifacts.list']) {
          assert.include(yield* said(job, operation), 'Secret', operation)
          const narrowed = yield* said(forDave, operation)
          assert.notInclude(narrowed, 'Secret', operation)
          assert.include(narrowed, 'Shared', operation)
        }
      }),
      withLists,
    ),
  )

  it.live('mails and subagents that are followed come and go with the right to read their thread', () =>
    boot(
      Effect.gen(function* () {
        const { kernel, read, secret, shared } = yield* lists
        const heard = yield* Ref.make<ReadonlyArray<string>>([])
        const follow = (operation: string, input: Schema.Json, until: string) =>
          Effect.gen(function* () {
            const started = yield* Deferred.make<void>()
            const done = yield* kernel.streamEncoded(operation, input).pipe(
              Stream.map(element => JSON.stringify(element)),
              Stream.tap(element =>
                Effect.andThen(
                  Ref.update(heard, all => [...all, element]),
                  Deferred.succeed(started, undefined),
                ),
              ),
              Stream.takeUntil(element => element.includes(until)),
              Stream.runCollect,
              withInvocation(bob),
              Effect.forkScoped,
            )

            return { started, done }
          })
        const subagents = yield* follow('delegation.subagentsWatch', { threads: [secret.id, shared.id] }, secret.id)
        // The first state holds the thread bob reads; the other one follows once it is shared.
        yield* Deferred.await(subagents.started)
        assert.isTrue((yield* Ref.get(heard)).every(element => element.includes(shared.id) && !element.includes(secret.id)))
        yield* kernel.invoke(threadsShare, { thread: secret.id, with: 'bob', rights: ['read'] }).pipe(withInvocation(alice))
        yield* Fiber.join(subagents.done)

        const [first] = yield* read(root, 'agents.read', { box: 'all', thread: shared.id }).pipe(Effect.flatMap(decodeMails))
        assert.isDefined(first)
        const mail = yield* follow('agents.mail.watch', { id: first?.id ?? '' }, 'Shared mail')
        yield* Fiber.join(mail.done)
      }),
      withLists,
    ),
  )

  it.live('processes: those of the threads the caller reads, and what one runs to whoever may approve there', () =>
    Effect.gen(function* () {
      const table = yield* Ref.make<ReadonlyArray<ReturnType<typeof processOf>>>([])
      yield* boot(
        Effect.gen(function* () {
          const { kernel, read, said, secret, shared } = yield* lists
          yield* Ref.set(table, [processOf('Secret', secret.id), processOf('Shared', shared.id), processOf('Nobody', null)])
          yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'erin', role: 'admin' }).pipe(withInvocation(root))
          const running = (who: Invocation) => read(who, 'processes.list').pipe(Effect.flatMap(decodeRunning))
          const erin = human('erin')
          const admins = new Set(['owner', 'admin', 'job'])
          const approving = new Set(['owner', 'admin', 'job', 'creator', 'member', 'agent of a member'])
          for (const { name, reads, who } of [
            ...everyone,
            { name: 'admin', who: erin, reads: ['Secret', 'Shared'] },
            { name: 'job', who: job, reads: ['Secret', 'Shared'] },
          ]) {
            const rows = yield* running(who)
            assert.deepStrictEqual(
              rows.map(row => row.name),
              [...reads, ...(admins.has(name) ? ['Nobody'] : [])],
              name,
            )
            for (const row of rows) {
              const whole = approving.has(name)
              const { command, cwd, env, log } = processOf(row.name, null)
              assert.deepStrictEqual(
                { command: row.command, cwd: row.cwd, env: row.env, log: row.log },
                whole ? { command, cwd, env, log } : { command: redactedArguments, cwd: '', env: {}, log: '' },
                `${name}: ${row.name}`,
              )
              assert.strictEqual(row.status, 'running')
            }
            const count = yield* read(who, 'processes.count').pipe(Effect.flatMap(decodeCount))
            assert.strictEqual(count.running, rows.length, `${name}: the count is of the rows shown`)
            assert.strictEqual((yield* said(who, 'host.processes')) === 'OperationDenied', !admins.has(name), `${name}: host.processes`)
          }
          // The right to approve there shows a guest the whole row, and that of no other thread.
          yield* kernel.invoke(threadsShare, { thread: shared.id, with: 'guest:inv_a:*', rights: ['read', 'approve'] }).pipe(withInvocation(root))
          const [own, ...others] = yield* running(guest)
          assert.deepStrictEqual([own?.command, own?.env, others.length], ['serve Shared', { STAGE: 'Shared stage' }, 0])
          assert.strictEqual(yield* said(guest, 'host.processes'), 'OperationDenied')
        }),
        { ...withLists, also: [...withLists.also, ...withProcesses(table).also], own: withProcesses(table).own },
      )
    }),
  )

  it.live('without an organization, processes are whole for the people of the installation and a guest reads those of its thread', () =>
    Effect.gen(function* () {
      const table = yield* Ref.make<ReadonlyArray<ReturnType<typeof processOf>>>([])
      yield* boot(
        Effect.gen(function* () {
          const { kernel, read, said, threadOf } = yield* calls
          const secret = yield* threadOf(alice, 'Secret')
          const shared = yield* threadOf(alice, 'Shared')
          yield* kernel.invoke(threadsShare, { thread: shared.id, with: 'guest:inv_a:*', rights: ['read'] }).pipe(withInvocation(root))
          const all = [processOf('Secret', secret.id), processOf('Shared', shared.id), processOf('Nobody', null)]
          yield* Ref.set(table, all)
          for (const who of [root, agentOf(root), carol]) {
            assert.deepStrictEqual(yield* read(who, 'processes.list', {}), all)
            assert.notStrictEqual(yield* said(who, 'host.processes'), 'OperationDenied')
          }
          const rows = yield* read(guest, 'processes.list', {}).pipe(Effect.flatMap(decodeRunning))
          assert.deepStrictEqual(rows, [{ name: 'Shared', command: redactedArguments, cwd: '', log: '', env: {}, status: 'running' }])
          assert.strictEqual(yield* said(guest, 'host.processes'), 'OperationDenied')
        }),
        withProcesses(table),
      )
    }),
  )
})
