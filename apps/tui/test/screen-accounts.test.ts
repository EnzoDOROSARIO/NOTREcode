import * as NodeServices from '@effect/platform-node/NodeServices'
import { aiAccountsPlugin } from '@maocode/ai-accounts'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { Effect, Fiber, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Accounts screen (`plans/ui-parity.md` T2.3): every AI account with its signed-in state and plan quota, `l` for the
 * command that signs one in, and `a` to adopt the CLI logins already on this machine. Nothing is mocked: the test adds
 * real accounts through the real ai-accounts plugin and the screen reads `accounts.list` back; `accounts.login` in
 * instructions mode only asks for the command, so it never runs a CLI.
 */

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'

/**
 * A fixed profiles root, not the temp home: the login line it prints is what the user copies, so pinning it keeps the
 * frame a plain-text snapshot. Only this test uses the directory, and a CLI login is never created there.
 */
const profilesRoot = '/tmp/maocode-tui-accounts-profiles'
const screenOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'accounts' ? seen.model.overlay : undefined)
const inScreen = (seen: Seen) => (screenOf(seen)?.rows.length ?? 0) > 0 && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the TUI's own frames are the signal a wait needs, so a timer here only ever bounds a failure. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the accounts screen', () => {
  live(
    'lists the accounts with their signed-in state and quota, shows the login command to copy, and adopts the logins found',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          // The plugin owns the account store; the runtime does not load it, so the test boots it as a person would have.
          plugins: [aiAccountsPlugin({ profilesRoot })],
        })
        yield* Effect.addFinalizer(() => connection.close)
        yield* connection.invokeEncoded('accounts.add', { id: 'claude-max', kind: 'claude', displayName: 'Claude Max' })
        yield* connection.invokeEncoded('accounts.add', { id: 'codex-pro', kind: 'codex', displayName: 'Codex Pro', enabled: false })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.model.selected === null, 'the ready runtime')

        yield* term.type('/accounts')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, inScreen, 'the account rows')
        assert.include(opened.text, 'Accounts · enabled · 2', 'the title names the group Tab is in and the row count')
        assert.include(opened.text, '› ? Claude Max', 'an account nobody checked yet reads unknown')
        assert.include(opened.text, 'claude · status not checked · quota not read')
        assert.include(opened.text, '○ Codex Pro', 'a disabled account reads hollow')
        assert.include(opened.text, 'codex · disabled · quota not read', 'a disabled account says so instead of its auth state')
        assert.include(opened.text, '[l] Login  [a] Adopt logins twice  [esc] close')
        yield* snapshot('accounts', opened)

        // `l` shows the provider CLI line to copy, inside this account's own profile. The result view wraps it, so the
        // assertion reads the whole line back from the frame before the wrap.
        yield* term.type('l')
        const login = yield* frameMatching(frames, seen => shows(seen, 'paste this line:'), 'the login instructions')
        const line = login.text.replaceAll('│', ' ').replaceAll('\n', ' ').replace(/\s+/gu, ' ')
        assert.include(line, `CLAUDE_CONFIG_DIR=${profilesRoot}/claude/claude-max claude auth login`)
        assert.include(login.text, 'claude-max · local')
        assert.include(login.text, 'accounts.status', 'the instructions name the next step')
        yield* snapshot('accounts-login', login)

        // Esc back to the screen, then `a` twice: adopting runs a real detection of the CLIs on this machine and answers
        // with what it added, so the text is asserted, not snapshotted (this machine's logins are not the test's).
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* term.type('a')
        const armed = yield* frameMatching(frames, seen => screenOf(seen)?.confirming?.action === 'a', 'the armed adopt')
        assert.include(armed.text, 'press a again to run it')
        yield* term.type('a')
        const adopted = yield* frameMatching(frames, seen => shows(seen, 'adopted ·'), 'the adopt result')
        assert.include(adopted.text, 'accounts.adopt')
        assert.notInclude(adopted.text, 'failed')

        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and the ai-accounts plugin, then probes the CLI logins on this machine: about 3 s here.
    30_000,
  )
})
