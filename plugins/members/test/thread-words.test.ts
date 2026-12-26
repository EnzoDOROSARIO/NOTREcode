import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { membersAdd, orgsCreate, threadsShare, threadsUnshare } from '@notrecode/members/contracts'
import { modelsPlugin, scriptedModels } from '@notrecode/models'
import { builtin, local } from '@notrecode/runtime'
import { onlyBuiltins } from '@notrecode/runtime/testing'
import { messagesSend, threadsArchive, threadsCreate, threadsPurge } from '@notrecode/threads/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import { open } from './harness.ts'

/**
 * What a read says in a thread's own words (its turns, the questions asked there, the triggers that wake it) follows the
 * right to read that thread. alice, dave are members, bob a viewer, carol is in no organization, and a guest was invited
 * to alice's shared thread.
 */
const root = human('local')
const alice = human('alice')
const bob = human('bob')
const carol = human('carol')
const dave = human('dave')
const guest = human('guest:inv_a:1')
const agentOf = (person: Invocation) => agent('agent:default', { onBehalfOf: person.participant })
const job: Invocation = { participant: { id: 'automation:sweep', kind: 'automation' }, scope: {}, correlationId: 'sweep' }

const booted = onlyBuiltins([
  'threads',
  'runs',
  'usage',
  'decide',
  'inbox',
  'members',
  'agent-loop',
  'triggers',
  'workstream',
  'agent-plan',
  'workspace',
  'reviews',
])
const models = builtin({
  id: 'models',
  description: 'Scripted models.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  plugins: () => [modelsPlugin(), scriptedModels({ turns: [{ text: ['done'] }] })],
})

/** One runtime on a scratch home whose agent loop can wake a thread. */
const boot = <A, E, R>(use: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-words-' })
    const config: Schema.Json = {
      plugins: {
        builtin: {
          triggers: { enabled: true },
          workstream: { enabled: true },
          members: { enabled: true },
          'agent-plan': { enabled: true },
          workspace: { enabled: true },
          reviews: { enabled: true, config: { mode: 'human' } },
          'agent-loop': { enabled: true, config: { defaultModel: 'scripted/default', agents: [{ id: 'default', tools: [] }] } },
        },
      },
    }
    yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(config))

    return yield* use.pipe(
      Effect.scoped,
      Effect.provide(
        local({
          project: null,
          pluginLoad: 'off',
          builtins: distribution => withConfigBuiltin([...booted.entries(distribution).filter(entry => entry.id !== 'models'), models]),
        }).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } }))), Layer.provide(NodeServices.layer)),
      ),
      booted.named,
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const Id = Schema.Struct({ id: Schema.String })
const Created = Schema.Struct({ trigger: Id })
const Counted = Schema.Struct({ count: Schema.Number })
const Board = Schema.Struct({ counts: Schema.Struct({ total: Schema.Number }) })
const decodeCounted = Schema.decodeUnknownEffect(Counted)
const decodeGated = Schema.decodeUnknownEffect(Schema.Struct({ reviewId: Schema.String }))
const decodeRun = Schema.decodeUnknownEffect(Schema.Struct({ runId: Schema.String }))
const decodeId = Schema.decodeUnknownEffect(Id)

const calls = Effect.gen(function* () {
  const kernel = yield* Kernel
  const read = (who: Invocation, operation: string, input: Schema.Json = {}) => kernel.invokeEncoded(operation, input).pipe(withInvocation(who))
  /** The whole answer as text, or the refusal's tag. */
  const said = (who: Invocation, operation: string, input: Schema.Json = {}) =>
    read(who, operation, input).pipe(
      Effect.match({
        onSuccess: answer => JSON.stringify(answer),
        onFailure: error =>
          Option.match(Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String }))(error), { onNone: () => 'failed', onSome: ({ _tag }) => _tag }),
      }),
    )
  const threadOf = (who: Invocation, title: string) =>
    Effect.gen(function* () {
      const { id } = yield* kernel.invoke(threadsCreate, { title }).pipe(withInvocation(who))
      yield* kernel.invoke(messagesSend, { thread: id, parts: [{ _tag: 'Text', text: `${title} words` }] }).pipe(withInvocation(who))
      yield* read(agentOf(who), 'questions.ask', {
        threadId: id,
        wait: false,
        questions: [{ question: `${title} question?`, options: [{ label: 'a' }, { label: 'b' }] }],
      })
      const wake = yield* read(who, 'wake.me', { threadId: id, on: 'timer', every: '2h', message: `${title} wake` }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Created)),
      )
      yield* read(root, 'triggers.fire', { id: wake.trigger.id, dryRun: true, summary: `${title} fire` })

      return { id, trigger: wake.trigger.id }
    })

  return { kernel, read, said, threadOf }
})

type Calls = Effect.Success<typeof calls>
type Threads = Record<'secret' | 'shared', Effect.Success<ReturnType<Calls['threadOf']>>>

/** The threads first, then the organization that decides who reads them; `prepare` adds to them in between. */
const sceneWith = <A, E, R>(prepare: (calls: Calls, threads: Threads) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const made = yield* calls
    const { kernel, threadOf } = made
    const secret = yield* threadOf(alice, 'Secret')
    const shared = yield* threadOf(alice, 'Shared')
    const prepared = yield* prepare(made, { secret, shared })
    yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
    for (const [participant, role] of [
      ['alice', 'member'],
      ['dave', 'member'],
      ['bob', 'viewer'],
    ] as const)
      yield* kernel.invoke(membersAdd, { org: 'acme', participant, role }).pipe(withInvocation(root))
    yield* kernel.invoke(threadsUnshare, { thread: secret.id }).pipe(withInvocation(alice))
    yield* kernel.invoke(threadsShare, { thread: shared.id, with: 'guest:inv_a:*', rights: ['read'] }).pipe(withInvocation(root))

    return { ...made, secret, shared, prepared }
  })
const scene = sceneWith(() => Effect.void)

/** One review waiting on each thread: a file its run wrote and what its agent said. */
const reviewsOf = ({ kernel, read }: Calls, { secret, shared }: Threads) =>
  Effect.gen(function* () {
    const folder = yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.makeTempDirectoryScoped({ prefix: 'notrecode-words-folder-' }))
    const reviewOf = (thread: string, title: string) =>
      Effect.gen(function* () {
        yield* read(root, 'threads.setProject', { thread, project: folder })
        const runId = `run-${title}`
        yield* kernel
          .invoke(messagesSend, {
            thread,
            parts: [
              { _tag: 'Extension', kind: 'agent.step', data: { runId, step: 1 } },
              { _tag: 'ToolCall', callId: `call-${title}`, tool: 'fs.write', input: { path: `${title}-plan.txt`, content: title } },
              { _tag: 'Text', text: `${title} summary` },
            ],
          })
          .pipe(withInvocation(agentOf(alice)))
        const { reviewId } = yield* read(root, 'reviews.open', {
          runId,
          threadId: thread,
          agent: 'default',
          startedBy: { id: 'alice', kind: 'human' },
          project: null,
          round: 1,
        }).pipe(Effect.flatMap(decodeGated))

        return reviewId
      })

    return { Secret: yield* reviewOf(secret.id, 'Secret'), Shared: yield* reviewOf(shared.id, 'Shared') }
  })

/** The reads that take a thread and say what it planned, works on and changed. */
const namingThread = (id: string): ReadonlyArray<readonly [string, Schema.Json]> => [
  ['todos.get', { threadId: id }],
  ['workstream.thread', { threadId: id }],
  ['reviews.waiting', { threadId: id }],
  ['reviews.changes', { threadId: id, runId: 'none' }],
  ['reviews.threadDiff', { threadId: id }],
  ['workspaces.diff', { thread: id }],
  ['workspaces.paths', { thread: id }],
  ['workspaces.status', { thread: id }],
]

const everyone = [
  { name: 'owner', who: root, reads: ['Secret', 'Shared'] },
  { name: 'creator', who: alice, reads: ['Secret', 'Shared'] },
  { name: 'member', who: dave, reads: ['Shared'] },
  { name: 'viewer', who: bob, reads: ['Shared'] },
  { name: 'agent of a member', who: agentOf(dave), reads: ['Shared'] },
  { name: 'no organization', who: carol, reads: [] },
  { name: 'guest', who: guest, reads: ['Shared'] },
]

describe('the words of a thread follow the right to read it', () => {
  it.live('turns, questions and triggers', () =>
    boot(
      Effect.gen(function* () {
        const { said, secret, shared } = yield* scene
        for (const { name, reads, who } of everyone)
          for (const [title, thread] of [
            ['Secret', secret],
            ['Shared', shared],
          ] as const) {
            const may = reads.includes(title)
            const shows = (what: string, answer: string, words: string) => {
              assert.strictEqual(answer.includes(`${title} ${words}`), may, `${name}: ${what} of ${title}`)
              if (!may) assert.notInclude(answer, thread.id, `${name}: ${what} names ${title}`)
            }
            shows('threads.turns', yield* said(who, 'threads.turns', { thread: thread.id }), 'words')
            shows('questions.board', yield* said(who, 'questions.board', { threadId: thread.id }), 'question?')
            shows('triggers.list', yield* said(who, 'triggers.list'), 'wake')
            shows('triggers.list of the thread', yield* said(who, 'triggers.list', { threadId: thread.id }), 'wake')
            shows('triggers.get', yield* said(who, 'triggers.get', { id: thread.trigger }), 'wake')
            shows('triggers.history', yield* said(who, 'triggers.history'), 'fire')
          }
      }),
    ),
  )

  it.live('what a thread plans, works on and changed', () =>
    boot(
      Effect.gen(function* () {
        const { said, secret, shared } = yield* scene
        const forDave = { ...job, participant: { ...job.participant, onBehalfOf: dave.participant } }
        const readers = [
          ...everyone.map(({ reads, ...each }) => ({ ...each, reads: [...reads] })),
          { name: 'job', who: job, reads: ['Secret', 'Shared'] },
          { name: 'job of a member', who: forDave, reads: ['Shared'] },
        ]
        for (const { name, reads, who } of readers)
          for (const [title, { id }] of [
            ['Secret', secret],
            ['Shared', shared],
          ] as const)
            for (const [operation, input] of namingThread(id))
              assert.strictEqual((yield* said(who, operation, input)) !== 'OperationDenied', reads.includes(title), `${name}: ${operation} of ${title}`)
      }),
    ),
  )

  it.live('a review shows its changes to who reads its thread, and is no row for anyone else', () =>
    boot(
      Effect.gen(function* () {
        const { prepared: reviews, said } = yield* sceneWith(reviewsOf)
        for (const { name, reads, who } of [...everyone, { name: 'job', who: job, reads: ['Secret', 'Shared'] }])
          for (const title of ['Secret', 'Shared'] as const) {
            const may = reads.includes(title)
            assert.strictEqual((yield* said(who, 'reviews.list')).includes(reviews[title]), may, `${name}: reviews.list of ${title}`)
            const review = yield* said(who, 'reviews.get', { reviewId: reviews[title] })
            assert.strictEqual(review.includes(`${title} summary`), may, `${name}: reviews.get of ${title}`)
            assert.strictEqual(review.includes(`${title}-plan.txt`), may, `${name}: files of ${title}`)
          }
        assert.strictEqual(yield* said(dave, 'reviews.get', { reviewId: 'none' }), 'OperationFailed', 'the operation itself says there is none')
      }),
    ),
  )

  it.live('a number counts no more than the rows', () =>
    boot(
      Effect.gen(function* () {
        const { read, secret } = yield* scene
        const total = (who: Invocation) =>
          read(who, 'questions.board', { threadId: secret.id }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Board)),
            Effect.map(({ counts }) => counts.total),
          )
        assert.deepStrictEqual([yield* total(alice), yield* total(dave)], [1, 0])
      }),
    ),
  )

  it.live('a trigger is read by who reads every thread it names; one that names none, by everyone but a guest', () =>
    boot(
      Effect.gen(function* () {
        const { read, said, secret, shared } = yield* scene
        const { id: between } = yield* read(root, 'triggers.create', {
          name: 'Between',
          source: { type: 'thread', config: { threadId: secret.id } },
          action: { _tag: 'Wake', threadId: shared.id, message: 'Between words' },
        }).pipe(Effect.flatMap(decodeId))
        const { id: nightly } = yield* read(root, 'triggers.create', {
          name: 'Nightly',
          source: { type: 'timer', config: { every: '1d' } },
          action: { _tag: 'Invoke', operation: 'threads.list', input: {} },
        }).pipe(Effect.flatMap(decodeId))
        const shown = (who: Invocation) => Effect.map(said(who, 'triggers.list'), answer => [answer.includes(between), answer.includes(nightly)])
        assert.deepStrictEqual(yield* shown(alice), [true, true])
        assert.deepStrictEqual(yield* shown(dave), [false, true])
        assert.deepStrictEqual(yield* shown(guest), [false, false])
        assert.strictEqual(yield* said(dave, 'triggers.get', { id: between }), 'OperationDenied')
        assert.strictEqual(yield* said(dave, 'triggers.get', { id: 'trg_none' }), 'OperationFailed', 'the operation itself says there is none')
      }),
    ),
  )

  it.live('a trigger that names a run is read by who reads the run’s thread', () =>
    boot(
      Effect.gen(function* () {
        const { read, prepared, said } = yield* sceneWith(({ read: ask }, { secret, shared }) =>
          Effect.gen(function* () {
            const runOf = (threadId: string) =>
              ask(alice, 'agent.run', { threadId, agent: 'default', wait: true }).pipe(
                Effect.flatMap(decodeRun),
                Effect.map(({ runId }) => runId),
              )
            return { secret: yield* runOf(secret.id), shared: yield* runOf(shared.id) }
          }),
        )
        const timer = { type: 'timer', config: { every: '1d' } }
        const listed = { _tag: 'Invoke', operation: 'threads.list', input: {} }
        const shapes: ReadonlyArray<readonly [string, (run: string) => { readonly source: Schema.Json; readonly action: Schema.Json }]> = [
          ['source', run => ({ source: { type: 'run', config: { runIds: [run] } }, action: listed })],
          ['signal', run => ({ source: timer, action: { _tag: 'Signal', event: 'go', runId: run } })],
          ['invoke', run => ({ source: timer, action: { _tag: 'Invoke', operation: 'runs.get', input: { runId: run } } })],
          ['start', run => ({ source: timer, action: { _tag: 'StartRun', kind: 'agent.turn', input: { runId: run } } })],
          ['steps', run => ({ source: timer, action: { _tag: 'Steps', steps: [listed, { _tag: 'Signal', event: 'go', runId: run }] } })],
          ['address', run => ({ source: timer, action: { _tag: 'Invoke', operation: 'runs.get', input: { about: `run:${run}` } } })],
        ]
        for (const [shape, of] of shapes)
          for (const [title, run] of [
            ['Secret', prepared.secret],
            ['Shared', prepared.shared],
            ['unknown', 'run_nobody_knows'],
          ] as const) {
            const { id } = yield* read(root, 'triggers.create', { name: `${shape} ${title}`, enabled: false, ...of(run) }).pipe(Effect.flatMap(decodeId))
            for (const { name, reads, who } of everyone)
              assert.strictEqual(
                (yield* said(who, 'triggers.list')).includes(id),
                who === root || reads.includes(title),
                `${name}: ${shape} of the ${title} run`,
              )
          }
      }),
    ),
  )

  it.live('a run that is filled in when a trigger fires leaves it to who reads the thread it names', () =>
    boot(
      Effect.gen(function* () {
        const { read, said, secret, shared } = yield* scene
        const filled = { _tag: 'Invoke', operation: 'runs.get', input: { runId: '{{event.data.runId}}' } }
        const made = (name: string, source: Schema.Json) =>
          read(root, 'triggers.create', { name, enabled: false, source, action: filled }).pipe(
            Effect.flatMap(decodeId),
            Effect.map(({ id }) => id),
          )
        const ofShared = yield* made('Shared turns', { type: 'run', config: { threadId: shared.id } })
        const ofSecret = yield* made('Secret turns', { type: 'run', config: { threadId: secret.id } })
        const ofAny = yield* made('Any turn', { type: 'run', config: { kind: 'agent.turn' } })
        const shown = (who: Invocation) => Effect.map(said(who, 'triggers.list'), answer => [ofShared, ofSecret, ofAny].map(id => answer.includes(id)))
        assert.deepStrictEqual(yield* shown(root), [true, true, true])
        assert.deepStrictEqual(yield* shown(alice), [true, true, false])
        assert.deepStrictEqual(yield* shown(dave), [true, false, false])
      }),
    ),
  )

  it.live('what is kept of a deleted thread is the owner’s to read', () =>
    boot(
      Effect.gen(function* () {
        const { kernel, said, secret } = yield* sceneWith(({ read }, threads) =>
          read(alice, 'todos.write', { threadId: threads.secret.id, todos: [{ content: 'Secret step', status: 'pending' }] }),
        )
        const todos = (who: Invocation) => said(who, 'todos.get', { threadId: secret.id })
        yield* kernel.invoke(threadsArchive, { thread: secret.id }).pipe(withInvocation(root))
        assert.include(yield* todos(alice), 'Secret step')
        assert.strictEqual(yield* todos(dave), 'OperationDenied', 'archived')
        yield* kernel.invoke(threadsPurge, { threads: [secret.id], confirm: true }).pipe(withInvocation(root))
        for (const [operation, input] of [['threads.turns', { thread: secret.id }], ...namingThread(secret.id)] as const)
          for (const who of [alice, dave, bob, agentOf(dave), carol, guest])
            assert.strictEqual(yield* said(who, operation, input), 'OperationDenied', `${who.participant.id}: ${operation}`)
        for (const who of [root, job]) assert.include(yield* todos(who), 'Secret step')
      }),
    ),
  )

  it.live('a server job that acts for nobody reads every trigger and question; one that acts for a person, that person’s', () =>
    boot(
      Effect.gen(function* () {
        const { said, secret } = yield* scene
        const forDave = { ...job, participant: { ...job.participant, onBehalfOf: dave.participant } }
        for (const [who, may] of [
          [job, true],
          [forDave, false],
        ] as const) {
          assert.strictEqual((yield* said(who, 'triggers.list')).includes('Secret wake'), may)
          assert.strictEqual((yield* said(who, 'triggers.history')).includes('Secret fire'), may)
          assert.strictEqual((yield* said(who, 'questions.board', { threadId: secret.id })).includes('Secret question?'), may)
        }
      }),
    ),
  )

  it.live('the live number of triggers starts with the caller’s and follows each change of one or of a right', () =>
    boot(
      Effect.gen(function* () {
        const { kernel, read, secret, shared } = yield* scene
        const watched = yield* open(kernel.streamEncoded('triggers.watch', { enabled: true }).pipe(Stream.mapEffect(answer => decodeCounted(answer))), dave)
        assert.deepStrictEqual(yield* watched.take, { count: 1 })
        // Nothing is said of a trigger dave does not read: the next word is about the one he does.
        yield* read(root, 'triggers.disable', { id: secret.trigger })
        yield* read(root, 'triggers.enable', { id: secret.trigger })
        yield* read(root, 'triggers.disable', { id: shared.trigger })
        assert.deepStrictEqual(yield* watched.take, { count: 0 })
        yield* kernel.invoke(threadsShare, { thread: secret.id, with: 'dave', rights: ['read'] }).pipe(withInvocation(alice))
        assert.deepStrictEqual(yield* watched.take, { count: 1 })
        yield* kernel.invoke(threadsUnshare, { thread: secret.id, with: 'dave' }).pipe(withInvocation(alice))
        assert.deepStrictEqual(yield* watched.take, { count: 0 })
      }),
    ),
  )

  it.live('without an organization everyone reads every trigger, question and turn, as before', () =>
    boot(
      Effect.gen(function* () {
        const { said, threadOf } = yield* calls
        const thread = yield* threadOf(alice, 'Open')
        for (const who of [root, dave]) {
          assert.include(yield* said(who, 'triggers.list'), 'Open wake')
          assert.include(yield* said(who, 'triggers.history'), 'Open fire')
          assert.include(yield* said(who, 'triggers.get', { id: thread.trigger }), 'Open wake')
          assert.include(yield* said(who, 'questions.board', { threadId: thread.id }), 'Open question?')
          assert.include(yield* said(who, 'threads.turns', { thread: thread.id }), 'Open words')
        }
      }),
    ),
  )
})
