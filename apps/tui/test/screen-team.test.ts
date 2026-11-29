import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { teamCreate, teamVisibility } from '@maocode/team/contracts'
import { threadsCreate } from '@maocode/threads/contracts'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, Fiber, FileSystem, Stream, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { TuiModel, type Model, type Msg } from '../src/app/model.ts'
import { Slash } from '../src/app/slash.ts'
import { darkTheme } from '../src/app/theme.ts'
import { Update } from '../src/app/update.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Team screen (`plans/team-space.md`, chunk F): `team.list` fills the roster section, `team.feed` the feed section,
 * Tab moves between them, and Enter on a feed row opens that thread. The `/team` name appears only while the connection
 * exposes `team.feed`. The frames below come from the real TUI loop over a real kernel: a scratch git repository with a
 * github remote, a team created on it, one thread set to `team`, and the team built-in enabled through the home config.
 * A level is a members share reconciled through `shares.list`, which federation registers, so the home enables it too;
 * `publicUrl` stands in for the fixed address federation wants, and the local profile never binds it.
 */

const key = (id: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id, text: '' } } })
const char = (text: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text } } })

const teamId = 'mao://z6Mkowner/team/t1'
const threadResource = 'mao://z6Mkowner/thread/t-1'

const tool = (operation: string) => ({
  operation,
  kind: 'query' as const,
  description: 'The team feed.',
  readOnly: true,
  destructive: false,
  inputSchema: {},
  outputSchema: {},
})

const model = (options: { readonly exposed: boolean }): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  tools: options.exposed ? [tool('team.list'), tool('team.feed')] : [tool('threads.list')],
  focus: 'composer',
})

const type = (start: Model, text: string): Model => {
  let next = start
  for (const character of text) next = Update.apply(next, char(character)).model
  return next
}

/** The roster and feed as `team.list` and `team.feed` answer them, decoded by the screen's own schemas. */
const teams = [
  {
    signed: {
      roster: {
        team: teamId,
        name: 'acme',
        repoKey: 'github.com/acme/app',
        version: 2,
        members: [
          { installation: 'did:key:z6Mkowner', url: 'https://owner.example:7777', participant: 'owner', name: 'web-dev', role: 'admin', joinedAt: 0 },
          { installation: 'did:key:z6Mkada', url: 'https://ada.example:7777', participant: 'ada', name: 'Ada', role: 'member', joinedAt: 1 },
        ],
        issuedAt: 0,
      },
      signature: 'sig',
    },
    verified: true,
    own: true,
    project: '/p/app',
  },
]

const feed = {
  rows: [
    {
      team: teamId,
      thread: threadResource,
      title: 'Fix the watcher race',
      project: 'github.com/acme/app',
      owner: 'Ada',
      level: 'team',
      updatedAt: 2,
      run: { id: 'r1', status: 'running' },
    },
  ],
  problems: [
    { member: 'did:key:z6Mkgrace', url: 'https://grace.example:7777', problem: 'peers.ask answered unreachable', hint: 'Ask Grace to reopen the app.' },
  ],
  accepted: 0,
}

/** A join request waiting for an admin's answer, as the owner's `team.feed` answer carries it beside the threads. */
const request = {
  request: 'req-1',
  team: teamId,
  installation: 'did:key:z6Mkada',
  name: 'Ada',
  url: 'https://ada.example:7777',
  at: 3,
}

const pendingFeed = { ...feed, requests: [request] }

/** `/team` opened with the roster, the feed and one pending request, through the real transition. */
const teamScreenWith = (extra: typeof feed | typeof pendingFeed): Model =>
  Update.apply(Update.apply(type(model({ exposed: true }), '/team'), key('return')).model, {
    _tag: 'ScreenLoaded',
    id: 'team',
    query: '',
    output: teams,
    extra,
  }).model

/** The cursor moved to the row with this key, one press per row, the way a person walks the list. */
const atRowKey = (start: Model, rowKey: string): Model => {
  const rows = start.overlay._tag === 'Screen' ? start.overlay.rows : []
  let next = start
  for (let index = 0; index < rows.findIndex(row => row.key === rowKey); index++) next = Update.apply(next, char('j')).model
  return next
}

/** The frame the view really draws for a model, as the terminal shows it. */
const frameOf = (start: Model): string => Canvas.toPlainText(view(start, darkTheme).screen)

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'team' && seen.model.overlay.rows.length > 0

/** A real clock: the TUI's own frames are the signal a wait needs, so a timer here only ever bounds a failure. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** `git init` and a github remote: the repository key `team.create` normalises, without a JJ install in the project. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const project = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-tui-team-' })
  const git = (args: ReadonlyArray<string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd: project, extendEnv: true }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        if (exitCode !== 0) return yield* Effect.die(new Error(`git ${args.join(' ')} failed: ${stderr}`))
        return stdout
      }),
    )
  yield* git(['init'])
  yield* git(['remote', 'add', 'origin', 'git@github.com:acme/app.git'])
  return project
})

describe('the team screen', () => {
  it('the /team name appears on a local install, and on a remote only while it exposes team.feed', () => {
    const names = (options: { readonly exposed: boolean; readonly channel?: 'local' | 'remote' }) =>
      Slash.rows({ ...model(options), channel: options.channel ?? 'local', composer: { text: '/', caret: 1 } }).map(row => row.name)
    // A local install runs the same plugins as `mao team`, so the command is there even when the built-in is off: the
    // screen says how to turn it on instead of the command list saying `nothing matches`.
    assert.include(names({ exposed: false }), 'team')
    assert.include(names({ exposed: true }), 'team')
    assert.notInclude(names({ exposed: false, channel: 'remote' }), 'team')
    assert.include(names({ exposed: true, channel: 'remote' }), 'team')
  })

  it('loads team.list then team.feed, and its sections are the roster and the feed', () => {
    const typed = type(model({ exposed: true }), '/team')
    const opened = Update.apply(typed, key('return'))
    const command = opened.commands[0]
    assert.strictEqual(command?._tag, 'LoadScreen')
    if (command?._tag !== 'LoadScreen') return
    assert.strictEqual(command.operation, 'team.list')
    assert.strictEqual(command.also?.operation, 'team.feed')
    const loaded = Update.apply(opened.model, { _tag: 'ScreenLoaded', id: 'team', query: '', output: teams, extra: feed }).model
    assert.strictEqual(loaded.overlay._tag, 'Screen')
    if (loaded.overlay._tag !== 'Screen') return
    assert.deepStrictEqual(
      loaded.overlay.rows.map(row => row.section),
      ['roster', 'roster', 'feed', 'feed'],
    )
    assert.deepStrictEqual(
      loaded.overlay.rows.map(row => row.label),
      ['★ web-dev', '· Ada', 'Fix the watcher race', '! did:key:z6Mkgrace did not answer'],
    )
    assert.include(loaded.overlay.rows[2]?.detail ?? '', 'Ada · team · running')
  })

  it('tab moves to the feed, and Enter opens the thread the row names', () => {
    const typed = type(model({ exposed: true }), '/team')
    const loaded = Update.apply(Update.apply(typed, key('return')).model, { _tag: 'ScreenLoaded', id: 'team', query: '', output: teams, extra: feed }).model
    // Tab reaches the feed section and its first row; Enter opens that thread.
    let next = Update.apply(loaded, key('tab')).model
    if (next.overlay._tag !== 'Screen') return expect.fail('the screen overlay stays open')
    assert.strictEqual(next.overlay.section, 1)
    next = Update.apply(next, key('return')).model
    assert.strictEqual(next.selected, threadResource)
  })

  it('a pending request is the first row, and Allow answers it after a second press', () => {
    const opened = teamScreenWith(pendingFeed)
    if (opened.overlay._tag !== 'Screen') return expect.fail('the screen overlay is open')
    assert.deepStrictEqual(
      opened.overlay.rows.map(row => row.section),
      ['requests', 'roster', 'roster', 'feed', 'feed'],
    )
    assert.strictEqual(opened.overlay.rows[0]?.key, 'request:req-1')
    assert.strictEqual(opened.overlay.rows[0]?.label, '? Ada asks to join')
    assert.include(opened.overlay.rows[0]?.detail ?? '', 'req-1 · https://ada.example:7777')

    // The frame an admin sees: the request first, the roster and the feed under it, and the keys that answer it.
    const frame = frameOf(opened)
    assert.include(frame, 'Team · requests · 5', 'the title names the section Tab is in, requests included')
    assert.include(frame, '? Ada asks to join')
    assert.include(frame, '[a] Allow twice  [x] Refuse twice  [s] Ask to steer twice', 'each answer asks twice')

    // One press arms, the second runs: the row's own request id is what `team.decide` receives.
    const armed = Update.apply(opened, char('a'))
    assert.strictEqual(armed.commands.length, 0, 'the first press runs nothing')
    assert.strictEqual(armed.model.overlay._tag === 'Screen' ? armed.model.overlay.confirming?.action : null, 'a')
    const allowed = Update.apply(armed.model, char('a'))
    const command = allowed.commands[0]
    assert.strictEqual(command?._tag, 'ScreenAction')
    if (command?._tag !== 'ScreenAction') return
    assert.strictEqual(command.operation, 'team.decide')
    assert.deepStrictEqual(command.input, { request: 'req-1', allow: true, confirm: true })
    assert.strictEqual(command.after, 'reload', 'an answered request reloads the rows it came from')
  })

  it('Refuse says no, and Ask to steer asks the owner for a feed row for an hour', () => {
    const opened = teamScreenWith(pendingFeed)
    const refused = Update.apply(Update.apply(opened, char('x')).model, char('x'))
    const refuse = refused.commands[0]
    assert.strictEqual(refuse?._tag, 'ScreenAction')
    if (refuse?._tag !== 'ScreenAction') return
    assert.deepStrictEqual(refuse.input, { request: 'req-1', allow: false, confirm: true })

    // Ask to steer acts on a thread of the feed, not on a request: a row that names none says where to go instead.
    const onRequest = Update.apply(Update.apply(opened, char('s')).model, char('s')).model
    assert.include(
      onRequest.overlay._tag === 'Screen' ? onRequest.overlay.error : '',
      'Ask to steer acts on a team thread row',
      'a row with no thread says where to go instead',
    )
    const onThread = Update.apply(Update.apply(atRowKey(opened, `thread:${threadResource}`), char('s')).model, char('s'))
    const steer = onThread.commands[0]
    assert.strictEqual(steer?._tag, 'ScreenAction')
    if (steer?._tag !== 'ScreenAction') return
    assert.strictEqual(steer.operation, 'team.steer.ask')
    assert.deepStrictEqual(steer.input, { thread: threadResource, minutes: 60 })
  })

  live(
    'draws the roster and the feed of a team created on a real repository, and opens a feed row',
    () =>
      Effect.gen(function* () {
        const project = yield* makeProject
        // `team.visibility` needs the federation plugin: it reconciles the level as a share, through `shares.list`.
        const home = yield* scratchHome({
          federation: { enabled: true, publicUrl: 'http://127.0.0.1:7340' },
          plugins: { builtin: { inbox: { enabled: false }, team: { enabled: true } } },
        })
        const connection = localConnection({ home, project, capabilities: ['models', 'agent-loop'], scripted: [{ text: ['Ready.'] }] })
        yield* Effect.addFinalizer(() => connection.close)
        const thread = yield* connection.invoke(threadsCreate, { title: 'Team scratch thread', project })
        const roster = yield* connection.invoke(teamCreate, { project })
        yield* connection.invoke(teamVisibility, { team: roster.roster.team, thread: thread.id, level: 'team' })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready' && seen.text.includes('Team scratch thread'), 'the sidebar thread')

        // `/` loads the exposed tools; `/team` is in the list only once `team.feed` is among them.
        yield* term.type('/')
        yield* frameMatching(frames, seen => (seen.model.tools ?? []).some(entry => entry.operation === 'team.feed'), 'the exposed team operations')
        yield* term.type('team')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, inScreen, 'the team rows')
        assert.include(opened.text, 'Team · roster · 2', 'the title names the section Tab is in and the row count')
        assert.include(opened.text, '★ local')
        assert.include(opened.text, 'admin · github.com/acme/app')
        yield* snapshot('team', opened)

        // Tab reaches the feed: the thread's owner, its level and its run state, then the teammate that did not answer.
        yield* term.press('tab')
        const feedFrame = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('Team · feed'), 'the feed section')
        assert.include(feedFrame.text, 'Team scratch thread')
        assert.include(feedFrame.text, 'local · team · idle')
        yield* snapshot('team-feed', feedFrame)

        // Enter on the feed row opens the thread it names (the owner-keyed id `messages.*` takes).
        yield* term.press('return')
        const openedThread = yield* frameMatching(frames, seen => seen.model.selected?.endsWith(`/thread/${thread.id}`) === true, 'the opened thread')
        assert.isNotNull(openedThread.model.selected)

        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite, the team built-in and its federation identity, then runs the TUI's real loop: about
    // 3 s here, more when the machine is loaded.
    45_000,
  )
})
