import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@notrecode/sdk'
import { Effect, Fiber, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Tasks screen (VISION 3.24, the TUI half): the backlog items published to a pool, with the state each one reached and
 * how many contributors hold it. `/tasks` lists them from `tasks.list`, Enter reads one with its receipts (`tasks.get`),
 * `r` lists the signed receipts alone, `c` claims the selected task and `v` verifies a contributed one after a second
 * press. Nothing is mocked: the real backlog and task-collab plugins answer over SQLite, the reviewer verification runs
 * the real agent loop over a scripted model, and the item this test reads was published through `tasks.publish`.
 */

/** Task ids, receipts and their times are minted per run: the snapshots keep the frame's shape, with those folded. */
const clean = (text: string) =>
  text
    .replace(/b:[0-9a-z]{4}\b/gu, 'b:<id>')
    .replace(/task=[0-9a-z]{4}\b/gu, 'task=<id>')
    .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/gu, '<time>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

/** The runtime answered and no turn is in flight, so the frame a snapshot holds is the screen itself. */
const settled = (seen: Seen) => seen.model.connection === 'ready' && seen.model.run === null
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'tasks' && seen.model.overlay.rows.length >= 1 && settled(seen)
const shows = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** The sentence the screen answers a key with, under its list (an empty string while it has nothing to say). */
const errorOf = (seen: Seen): string => (seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'tasks' ? seen.model.overlay.error : '')

/** The task-collab built-in is off by default, like the backlog it needs: both are enabled for this installation only. */
const config = {
  plugins: {
    builtin: {
      inbox: { enabled: false },
      backlog: { enabled: true },
      'task-collab': { enabled: true },
      'agent-loop': {
        enabled: true,
        config: { agents: [{ id: 'reviewer', model: 'scripted/default', systemPrompt: 'REVIEWER: answer with a verdict.', tools: [] }] },
      },
    },
  },
}

const verdict = 'The parser and its tests are both there. VERDICT: PASS'

describe('the tasks screen', () => {
  live(
    'lists the published task, reads it with its receipts, claims it and verifies it after a second press',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: [verdict] }],
        })
        yield* Effect.addFinalizer(() => connection.close)

        // A backlog item published as a task: an empty pool lets anyone claim it, and a reviewer agent decides when it is done.
        // SAFETY: `backlog.create` answers the item it created; this test reads the one id it needs.
        const item = (yield* connection.invokeEncoded('backlog.create', { title: 'Ship the parser', body: 'Parser and its tests.' })) as {
          readonly id: string
        }
        const taskId = item.id
        yield* connection.invokeEncoded('tasks.publish', {
          item: `b:${taskId}`,
          maxContributors: 2,
          verification: { _tag: 'Reviewer', agent: 'reviewer' },
        })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')

        // `/tasks` is the palette row and the slash name of the screen the task-collab plugin declares.
        yield* term.type('/tasks')
        yield* frameMatching(frames, seen => seen.text.includes('/tasks') && seen.model.focus === 'composer', 'the /tasks row')
        yield* term.press('return')
        const shown = yield* frameMatching(frames, inScreen, 'the tasks screen')
        assert.include(shown.text, 'Tasks · 1', 'the header counts the published tasks')
        assert.include(shown.text, '○ Ship the parser · open', 'the row names the item and the state it reached')
        assert.include(shown.text, 'unclaimed · 0 contributions', 'the row says nobody holds it and nothing was recorded yet')
        assert.include(shown.text, '[c] Claim  [v] Verify twice  [r] Receipts  [⏎] Detail  [esc] close', 'every key the screen answers is in the footer')
        yield* snapshot('tasks', shown)

        // Enter reads the selected task: `tasks.get` answers with the contributors, contributions and their receipts.
        yield* term.press('return')
        const detail = yield* frameMatching(frames, seen => shows(seen, 'tasks.get'), 'the task detail')
        assert.include(detail.text, 'Ship the parser · open')
        assert.include(detail.text, 'verification: reviewer agent reviewer', 'the detail says how the task counts as done')
        assert.include(detail.text, 'no contributor holds a claim', 'nobody claimed it yet')
        assert.include(detail.text, 'time to contribute', 'an unclaimed task names the key that claims it')
        yield* snapshot('tasks-detail', detail)
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the detail')

        // `c` claims the selected task: the refusal for a second claim is `tasks.claim`'s own, not the screen's.
        yield* term.type('c')
        const claimed = yield* frameMatching(frames, seen => shows(seen, 'tasks.claim'), 'the claim')
        assert.include(claimed.text, 'claimed by you until ', 'the claim names the lease and who holds it')
        assert.include(claimed.text, 'notre tool tasks.contribute', 'the result names the next step')
        yield* snapshot('tasks-claimed', claimed)

        // Back on the screen the row shows the claim it just took.
        yield* term.press('escape')
        const holding = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('1/2 contributors'), 'the row with the claim on it')
        assert.include(holding.text, '○ Ship the parser · open', 'a claimed task is still open')

        // A contribution through the operation an agent calls: the work the verification reads.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        yield* connection.invokeEncoded('tasks.contribute', { task: taskId, summary: 'parser written', ref: 'src/parser.ts' })
        yield* term.type('/tasks')
        yield* frameMatching(frames, seen => seen.text.includes('/tasks') && seen.model.focus === 'composer', 'the /tasks row again')
        yield* term.press('return')
        const contributed = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('1 contribution'), 'the contribution counted')
        assert.include(contributed.text, '1/2 contributors · 1 contribution', 'the row counts the claim and the work')
        yield* snapshot('tasks-contributed', contributed)

        // `v` asks first: a verification runs the reviewer agent, so the screen never starts one on a single press.
        yield* term.type('v')
        const armed = yield* frameMatching(frames, seen => seen.text.includes('any key cancels'), 'the verify confirmation')
        assert.include(armed.text, 'v again to run it', 'the status line names the key that runs it')
        yield* snapshot('tasks-armed', armed)

        // The second press runs `tasks.verify`: the scripted reviewer passes, so the task completes with a signed receipt.
        yield* term.type('v')
        const verified = yield* frameMatching(frames, seen => shows(seen, 'tasks.verify'), 'the verification')
        assert.include(verified.text, 'verification 1 of b:', 'the result names the attempt and the task')
        assert.include(verified.text, 'passed', 'the reviewer passed it')
        assert.include(verified.text, 'receipt signed and verified', 'the verification is receipted')
        yield* snapshot('tasks-verified', verified)

        // The screen now lists the task as completed, and its receipts alone through `r`.
        yield* term.press('escape')
        const completed = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('✓ Ship the parser · completed'), 'the completed row')
        assert.include(completed.text, '1 contribution', 'the contribution the verification read is still counted')
        yield* term.type('r')
        const receipts = yield* frameMatching(frames, seen => shows(seen, 'tasks.receipts'), 'the receipts')
        assert.include(receipts.text, '✓ contribution · local', 'the contribution receipt is listed first')
        assert.include(receipts.text, '✓ verification · local', 'then the verification receipt')
        assert.notInclude(receipts.text, 'FORGED')
        yield* snapshot('tasks-receipts', receipts)

        // The same rows at a wider terminal: both sizes are the recorded evidence.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the receipts')
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        assert.include(wide.text, '1/2 contributors · 1 contribution', 'the wide frame fits the whole row')
        yield* snapshot('tasks-wide', wide)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite, publishes a task and runs one reviewer turn: about 3 s here, more on a loaded machine.
    60_000,
  )

  live(
    'refuses `c` and `v` on the row that says nothing is published, with the command that publishes the first task',
    () =>
      Effect.gen(function* () {
        // The screen's own placeholder row: both plugins on, no backlog item published as a task yet.
        const home = yield* scratchHome(config)
        const connection = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'] })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
        yield* frameMatching(frames, settled, 'the ready runtime')

        yield* term.type('/tasks')
        yield* frameMatching(frames, seen => seen.text.includes('/tasks') && seen.model.focus === 'composer', 'the /tasks row')
        yield* term.press('return')
        const empty = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('○ no tasks published'), 'the empty board')
        assert.include(empty.text, 'publish a backlog item as a task', 'the row names what publishes the first task')

        // `c` on that row names no task, so the claim is refused with the command that publishes one — not with the
        // `tasks.claim` input Schema's own complaint about an empty string.
        yield* term.type('c')
        const refused = yield* frameMatching(frames, seen => errorOf(seen).includes('nothing to claim yet'), 'the claim refusal')
        assert.include(errorOf(refused), 'notre tool backlog.create', 'the refusal names the command that starts a task')
        assert.notInclude(errorOf(refused), 'Expected a value with a length', 'the Schema error is not what a person reads')

        // `v` refuses the same way on its first press, without asking to confirm: nothing contributed to, nothing to verify.
        yield* term.type('v')
        const unverifiable = yield* frameMatching(frames, seen => errorOf(seen).includes('nothing to verify yet'), 'the verify refusal')
        assert.isNull(unverifiable.model.overlay._tag === 'Screen' ? unverifiable.model.overlay.confirming : null, 'a refused verify never arms')
        assert.include(errorOf(unverifiable), 'notre tool backlog.create', 'the refusal names the command that starts a task')

        yield* term.press('escape', 'ctrl+q')
      }),
    // Boots a runtime with SQLite and opens one screen: about 2 s here, more on a loaded machine.
    30_000,
  )
})
