// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import {
  AddAccount,
  AdoptLogins,
  CheckAccount,
  CopyShell,
  ImportFromDsh,
  LoadAccounts,
  AccountsEvents,
  AccountsMessage,
  AccountsNoDeps,
} from '../src/ui/settings-accounts.ts'

type View = import('@maocode/ai-accounts/contracts').AccountView
type ImportRow = import('../src/import-contracts.ts').ImportRow
const account = (id: string, kind: 'claude' | 'codex' | 'api', patch: Partial<Pick<View, 'auth' | 'quota'>> = {}) => ({
  account: {
    id,
    kind,
    displayName: `${kind} ${id}`,
    host: 'local',
    profileDir: kind === 'api' ? null : `/home/me/.${kind}`,
    secret: kind === 'api' ? 'secret:ANTHROPIC_API_KEY' : null,
    provider: kind === 'api' ? 'anthropic' : null,
    enabled: true,
    priority: 0,
    labels: [],
    allowExtraUsage: false,
    createdAt: 0,
  },
  auth: null,
  quota: null,
  ...patch,
})

const signedOut = account('claude-1', 'claude', {
  auth: { account: 'claude-1', state: 'unauthenticated', method: null, detail: 'Not logged in', checkedAt: 1 },
  quota: {
    account: 'claude-1',
    state: 'known',
    windows: [{ id: 'five_hour', label: 'Session', kind: 'session', usedPercent: 42, resetsAt: null, windowMinutes: 300 }],
    extraUsage: null,
    exhausted: false,
    exhaustedUntil: null,
    remainingPercent: 58,
    reason: null,
    checkedAt: 1,
  },
})

const instructions = {
  account: 'claude-1',
  host: 'local',
  command: ['claude', 'auth', 'login'],
  environment: { CLAUDE_CONFIG_DIR: '/home/me/.claude' },
  shell: 'env -u ANTHROPIC_API_KEY CLAUDE_CONFIG_DIR=/home/me/.claude claude auth login',
  instructions: 'Run this on this machine, finish the sign-in, then check with accounts.status.',
  status: null,
}

const detection = {
  logins: [
    { kind: 'codex' as const, profileDir: '/home/me/.codex', adoptable: true, account: null, hint: 'Adopt it to route Codex turns through this login.' },
  ],
  pending: 1,
  settled: false,
}

const loaded = () => AccountsMessage.Loaded({ logins: detection.logins, accounts: [signedOut], instructions: [instructions] })

const dshRow = (patch: Partial<ImportRow>): ImportRow => ({
  sourceId: 'x',
  sourceKind: 'claude',
  displayName: null,
  enabled: true,
  home: null,
  shadowHome: null,
  keyVariable: null,
  extraUsage: false,
  action: 'home',
  kind: 'claude',
  account: 'x',
  target: null,
  imported: false,
  reason: null,
  hint: null,
  ...patch,
})

/** What `accounts.importFrom { source: 'dsh' }` previews: two homes to attach, one row that stays behind. */
const dshPreview = {
  source: '/home/me/.dsh/plugins/ai-accounts/accounts.json',
  applied: false,
  rows: [
    dshRow({
      sourceId: 'claude_work_51c00034cc344e32b40449e27f2be4d9',
      displayName: 'Claude LM',
      account: 'claude_work_51c00034cc344e32b40449e27f2be4d9',
      target: '/home/me/.dsh/plugins/ai-accounts/homes/claude_work_51c00034cc344e32b40449e27f2be4d9',
    }),
    dshRow({
      sourceId: 'codex-emialex',
      sourceKind: 'codex',
      kind: 'codex',
      displayName: 'CodexEmiAlex',
      account: 'codex-emialex',
      target: '/home/me/.codex-dshx/primary',
    }),
    dshRow({
      sourceId: 'github-copilot_work',
      sourceKind: 'github-copilot',
      displayName: 'GitHub Copilot 1',
      action: 'skipped' as const,
      kind: null,
      account: 'github-copilot_work',
      reason: 'DSH signs this Copilot account in through its own plugin OAuth',
      hint: 'mao accounts add --id github-copilot_work --kind copilot, then mao accounts login github-copilot_work',
    }),
  ],
  counts: { rows: 3, home: 2, secret: 0, skipped: 1, conflict: 0, imported: 0 },
  hint: '2 DSH row(s) can be attached',
}

const byRole = (role: 'button', name: string) => HtmlLocator.role(role, { name })

describe('Accounts on Effect UI', () => {
  it.effect('scene: a detected login offers Use this login, and an account shows its chip, quota and exact command', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, loaded())
        .expect(byRole('button', 'Use this login'))
        .toExist()
        .expect(Locator.text('signed out'))
        .toExist()
        .expect(Locator.text('Session · 42% used'))
        .toExist()
        .expect(Locator.text(instructions.shell))
        .toExist()
        .expect(byRole('button', 'Copy'))
        .toExist()
        .expect(byRole('button', 'Check again'))
        .toExist()
    }),
  )

  it.effect('scene: compact rows — only kinds with a login or an account, the prose behind Details, and a link to AI accounts (PP4)', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, loaded())
        .expect(Locator.attr('data-kind', 'codex'))
        .toExist()
        .expect(Locator.attr('data-kind', 'claude'))
        .toExist()
        // A CLI with no login on this machine and no account is a choice in Add an account, not an empty card.
        .expect(Locator.attr('data-kind', 'copilot'))
        .toBeAbsent()
        .expect(Locator.text(instructions.instructions))
        .toBeAbsent()
        .click(Locator.attr('id', 'accounts-details-claude-1'))
        .expect(Locator.text(instructions.instructions))
        .toExist()
        .click(byRole('button', 'Open AI accounts'))
        .emitted(AccountsEvents.OpenPanel({ kind: 'ai-accounts', params: {} }))
    }),
  )

  it.effect('scene: reads both Mistral billing buckets and names any missing allowance', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccountsNoDeps, {})
      const quota: NonNullable<View['quota']> = {
        account: 'mistral',
        state: 'known',
        extraUsage: null,
        exhausted: false,
        exhaustedUntil: null,
        reason: null,
        checkedAt: 1,
        remainingPercent: 19.8,
        windows: [
          {
            id: 'api-credit',
            label: 'API credit',
            kind: 'monthly',
            usedPercent: 80.2,
            resetsAt: null,
            windowMinutes: null,
            used: 20.45,
            limit: 25.5,
            currency: 'EUR',
          },
          {
            id: 'vibe-studio',
            label: 'Vibe & Studio',
            kind: 'other',
            usedPercent: 0,
            resetsAt: null,
            windowMinutes: null,
            used: 0,
            limit: 255,
            currency: 'EUR',
          },
        ],
      }
      const row = account('mistral', 'api')
      const mistral = { ...row, account: { ...row.account, provider: 'mistral', secret: 'secret:MISTRAL_KEY' } }
      s.resolve(LoadAccounts, AccountsMessage.Loaded({ logins: [], accounts: [{ ...mistral, quota }], instructions: [] }))
        .expect(Locator.text('API credit · 20.45 / 25.50 EUR · 80% used'))
        .toExist()
        .expect(Locator.text('Vibe & Studio · 0.00 / 255.00 EUR · 0% used'))
        .toExist()
      const reason = 'Vibe & Studio is unavailable from this API key. Check both buckets at console.mistral.ai.'
      s.click(byRole('button', 'Check again'))
        .resolve(
          CheckAccount,
          AccountsMessage.Loaded({ logins: [], accounts: [{ ...mistral, quota: { ...quota, windows: quota.windows.slice(0, 1), reason } }], instructions: [] }),
        )
        .expect(Locator.text(reason))
        .toExist()
    }),
  )

  it.effect('scene: says how much credit is left, and until when a spent account is skipped', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccountsNoDeps, {})
      const until = Date.parse('2027-01-01T00:00:00Z')
      const untilLabel = new Date(until).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      const window = (used: number, usedPercent: number) => ({
        id: 'api-credit',
        label: 'API credit',
        kind: 'monthly' as const,
        usedPercent,
        resetsAt: until,
        windowMinutes: null,
        used,
        limit: 25.5,
        currency: 'EUR',
      })
      const quota: NonNullable<View['quota']> = {
        account: 'mistral',
        state: 'known',
        extraUsage: null,
        exhausted: true,
        exhaustedUntil: until,
        reason: 'plan spent: API credit',
        checkedAt: 1,
        remainingPercent: 0,
        windows: [window(25.5, 100)],
      }
      const row = account('mistral', 'api')
      const mistral = { ...row, account: { ...row.account, provider: 'mistral', secret: 'secret:MISTRAL_KEY' } }
      s.resolve(LoadAccounts, AccountsMessage.Loaded({ logins: [], accounts: [{ ...mistral, quota }], instructions: [] }))
        .expect(Locator.text('0.00 EUR left'))
        .toExist()
        .expect(Locator.text(`routing skips this account until ${untilLabel}`))
        .toExist()
        .expect(Locator.text('top up'))
        .toExist()
      // A window with credit left shows the money, and a live account carries no skip note.
      const live = yield* HtmlScene.make(AccountsNoDeps, {})
      live
        .resolve(
          LoadAccounts,
          AccountsMessage.Loaded({
            logins: [],
            accounts: [
              {
                ...mistral,
                quota: {
                  ...quota,
                  exhausted: false,
                  exhaustedUntil: null,
                  remainingPercent: 19.8,
                  windows: [window(20.45, 80.2)],
                },
              },
            ],
            instructions: [],
          }),
        )
        .expect(Locator.text('5.05 EUR left'))
        .toExist()
        .expect(Locator.text('routing skips this account'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: nothing detected and nothing added offers one action, Add an account', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, AccountsMessage.Loaded({ logins: [], accounts: [], instructions: [] }))
        .expect(Locator.text('No AI account yet'))
        .toExist()
        .expect(byRole('button', 'Add an account'))
        .toExist()
        // The only other buttons on this state come from the panel the one action opens.
        .click(byRole('button', 'Add an account'))
        .expect(byRole('button', 'Add Claude Code'))
        .toExist()
        .expect(byRole('button', 'Add an API key'))
        .toExist()
    }),
  )

  it.effect('story: adopting a login calls accounts.adopt with that kind, then reloads the rows', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, loaded())
      s.send(AccountsMessage.ClickedAdopt({ kinds: ['codex'] })).expectExact(AdoptLogins.make({ kinds: ['codex'] }))
      s.resolve(
        AdoptLogins,
        AccountsMessage.Added({
          instructions: [{ ...instructions, account: 'codex-default', shell: 'CODEX_HOME=/home/me/.codex codex login' }],
        }),
      )
        .expectExact(LoadAccounts.make({}))
        // A host that draws this view inline (the first-run card) hears that a write landed and re-checks its step.
        .emitted(AccountsEvents.Changed())
      assert.strictEqual(s.model.instructions['codex-default']?.shell, 'CODEX_HOME=/home/me/.codex codex login')
      s.resolve(LoadAccounts, loaded())
      assert.isFalse(s.model.busy)
      // The reload is the full truth: an account that is not in it loses the line it no longer needs.
      assert.isUndefined(s.model.instructions['codex-default'])
    }),
  )

  it.effect('story: adding a CLI account issues accounts.add, then shows the login line (no line before the add)', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, AccountsMessage.Loaded({ logins: [], accounts: [], instructions: [] }))
      s.send(AccountsMessage.ClickedAdd({ kind: 'claude' })).expectExact(AddAccount.make({ kind: 'claude' }))
      // accounts.login runs after accounts.add, inside the command: its result carries the line the row shows.
      s.resolve(AddAccount, AccountsMessage.Added({ instructions: [{ ...instructions, account: 'claude-1' }] }))
        .expectExact(LoadAccounts.make({}))
        .emitted(AccountsEvents.Changed())
      assert.strictEqual(s.model.instructions['claude-1']?.shell, instructions.shell)
      s.resolve(LoadAccounts, loaded())
      assert.isFalse(s.model.busy)
    }),
  )

  it.effect('story: Check again asks for the status and the quota of that account', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, loaded())
      s.send(AccountsMessage.ClickedCheck({ account: 'claude-1' })).expectExact(CheckAccount.make({ account: 'claude-1' }))
      assert.isTrue(s.model.busy)
      s.resolve(CheckAccount, loaded())
      assert.isFalse(s.model.busy)
      assert.strictEqual(s.model.accounts.length, 1)
    }),
  )

  it.effect('scene: the add panel takes a provider and a secret alias, and never the key itself', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, AccountsMessage.Loaded({ logins: [], accounts: [], instructions: [] }))
        .click(byRole('button', 'Add an account'))
        .expect(HtmlLocator.placeholder('anthropic'))
        .toExist()
        .expect(HtmlLocator.placeholder('ANTHROPIC_API_KEY'))
        .toExist()
        .expect(byRole('button', 'Add an API key'))
        .toExist()
    }),
  )

  it.effect('scene: Copy issues the exact shell line the row shows, and the row reports it', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, loaded())
      s.send(AccountsMessage.ClickedCopy({ account: 'claude-1', shell: instructions.shell })).expectExact(
        CopyShell.make({ account: 'claude-1', shell: instructions.shell }),
      )
      s.resolve(CopyShell, AccountsMessage.Copied({ account: 'claude-1' }))
      assert.strictEqual(s.model.copied, 'claude-1')
    }),
  )
  it.effect('scene: DSH accounts are offered as Import from DSH, reviewed row by row, then imported in one press', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, AccountsMessage.Loaded({ logins: [], accounts: [], instructions: [], dsh: dshPreview }))
        .expect(Locator.text('DSH has 2 signed-in accounts.'))
        .toExist()
        .click(byRole('button', 'Import from DSH'))
        .expect(Locator.text('Claude LM'))
        .toExist()
        .expect(Locator.text('Claude Code · claude_work_51c00034cc344e32b40449e27f2be4d9'))
        .toExist()
        .expect(Locator.text('/home/me/.codex-dshx/primary'))
        .toExist()
        .expect(Locator.text('1 stays in DSH'))
        .toExist()
        .expect(byRole('button', 'Import 2 accounts'))
        .toExist()
        .click(byRole('button', 'Cancel'))
        .expect(byRole('button', 'Import 2 accounts'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: no DSH store (or nothing left to import) shows no import', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, AccountsMessage.Loaded({ logins: [], accounts: [], instructions: [], dsh: null }))
        .expect(byRole('button', 'Import from DSH'))
        .toBeAbsent()
      const done = yield* HtmlScene.make(AccountsNoDeps, {})
      done
        .resolve(
          LoadAccounts,
          AccountsMessage.Loaded({
            logins: [],
            accounts: [],
            instructions: [],
            dsh: { ...dshPreview, rows: dshPreview.rows.filter(row => row.action === 'skipped') },
          }),
        )
        .expect(byRole('button', 'Import from DSH'))
        .toBeAbsent()
    }),
  )

  it.effect('story: Import runs accounts.importFrom with apply, then closes the review and reloads the rows', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(AccountsNoDeps, {})
      s.resolve(LoadAccounts, AccountsMessage.Loaded({ logins: [], accounts: [], instructions: [], dsh: dshPreview }))
      s.send(AccountsMessage.ClickedImportReview())
      assert.isTrue(s.model.reviewing)
      s.send(AccountsMessage.ClickedImportApply()).expectExact(ImportFromDsh.make({}))
      assert.isTrue(s.model.busy)
      s.resolve(ImportFromDsh, AccountsMessage.Imported()).expectExact(LoadAccounts.make({})).emitted(AccountsEvents.Changed())
      assert.isFalse(s.model.reviewing)
      assert.isFalse(s.model.busy)
      s.resolve(LoadAccounts, AccountsMessage.Loaded({ logins: [], accounts: [], instructions: [], dsh: null }))
    }),
  )
})
