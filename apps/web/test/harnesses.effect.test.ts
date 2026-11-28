// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { type HarnessUpdatePlan, type HarnessUpdateTarget, type HarnessUpdateReport } from '@maocode/ai-accounts/harness'
import { Effect } from 'effect'
import { HarnessesEvents, HarnessesMessage, HarnessesNoDeps, LoadHarnesses, RunUpdate } from '../src/web/views/harnesses-component.ts'

/**
 * Settings › Harnesses as scenes: one row per CLI, a button only where maocode can drive the installer, and two presses
 * between wanting an update and running it — the first names what will run, the second approves exactly that plan.
 */

const target = (patch: Partial<HarnessUpdateTarget> & Pick<HarnessUpdateTarget, 'provider'>): HarnessUpdateTarget => ({
  executable: patch.provider,
  resolvedPath: `/usr/local/bin/${patch.provider}`,
  realPath: `/usr/local/lib/node_modules/${patch.provider}`,
  installOwner: 'npm',
  state: 'ready',
  fromVersion: '2.1.314',
  targetVersion: '2.1.400',
  channel: 'registry latest',
  manager: 'npm',
  argv: ['/usr/local/bin/npm', 'install', '--global', '--ignore-scripts', `${patch.provider}@2.1.400`],
  effects: `Replaces the ${patch.provider} package inside /usr/local with 2.1.400 through npm; lifecycle scripts do not run.`,
  rollback: `npm install --global --ignore-scripts ${patch.provider}@2.1.314`,
  lockKey: '/usr/local',
  fingerprint: `fp-${patch.provider}`,
  hint: `Runs \`npm install\`, then re-reads ${patch.provider} to prove the version changed.`,
  ...patch,
})

const planOf = (targets: ReadonlyArray<HarnessUpdateTarget>): HarnessUpdatePlan => ({
  planId: 'plan-1',
  createdAt: 0,
  expiresAt: 600_000,
  targets,
  summary: {
    ready: targets.filter(each => each.state === 'ready').length,
    current: targets.filter(each => each.state === 'current').length,
    manual: targets.filter(each => each.state === 'manual').length,
    missing: targets.filter(each => each.state === 'missing').length,
  },
})

const claude = target({ provider: 'claude' })
const codex = target({
  provider: 'codex',
  executable: 'codex',
  fromVersion: '0.159.2',
  targetVersion: '0.160.0',
  fingerprint: 'fp-codex',
  argv: ['/usr/local/bin/npm', 'install', '--global', '--ignore-scripts', '@openai/codex@0.160.0'],
})
// A Nix store path: maocode never writes it, so the row explains the step a person runs instead.
const nix = target({
  provider: 'opencode',
  installOwner: 'nix',
  state: 'manual',
  targetVersion: null,
  argv: [],
  lockKey: null,
  hint: 'The executable resolves inside the Nix store, which maocode never modifies: change the flake input or package pin that installs it, run nixapply, then re-read.',
  fingerprint: 'fp-opencode',
})
const current = target({ provider: 'vibe', state: 'current', fromVersion: '1.2.3', targetVersion: '1.2.3', argv: [], fingerprint: 'fp-vibe' })
// A CLI this machine does not have at all: a row, no installer, and nothing to claim about its version.
const missing = target({
  provider: 'gemini',
  executable: 'gemini',
  state: 'missing',
  installOwner: 'manual',
  resolvedPath: null,
  realPath: null,
  channel: null,
  manager: null,
  fromVersion: null,
  targetVersion: null,
  argv: [],
  lockKey: null,
  fingerprint: 'fp-gemini',
})

const updatedReport = (report: Partial<HarnessUpdateReport> = {}): HarnessUpdateReport => ({
  planId: 'plan-1',
  startedAt: 0,
  finishedAt: 1,
  outcomes: [
    {
      provider: 'claude',
      executable: 'claude',
      state: 'updated',
      fromVersion: '2.1.314',
      targetVersion: '2.1.400',
      verifiedVersion: '2.1.400',
      exitCode: 0,
      message: 'claude now reports 2.1.400.',
      hint: 'Nothing to do.',
    },
  ],
  ...report,
})

const byId = (id: string) => Locator.attr('id', id)
const byRole = (role: 'button', name: string) => HtmlLocator.role(role, { name })
/** The row after it was updated: the same CLI, now on the version the installer wrote. */
const afterUpdate = planOf([{ ...claude, state: 'current', fromVersion: '2.1.400', targetVersion: '2.1.400', argv: [] }, nix, current])

describe('Harnesses on Effect UI', () => {
  it.effect('scene: a ready row offers Update, a current one says so, and a Nix row shows its step instead of a button', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HarnessesNoDeps, {})
      s.resolve(LoadHarnesses, HarnessesMessage.Loaded({ plan: planOf([claude, nix, current]) }))
        .expect(Locator.text('1 CLI can be updated now.'))
        .toExist()
        .expect(byId('harnesses-installed-claude'))
        .toHaveText('installed 2.1.314')
        .expect(byId('harnesses-latest-claude'))
        .toHaveText('latest 2.1.400')
        .expect(byId('harnesses-owner-claude'))
        .toHaveText('owner npm')
        .expect(byId('harnesses-state-current'))
        .toBeAbsent()
        .expect(byId('harnesses-state-vibe'))
        .toHaveText('up to date')
        .expect(byId('harnesses-update-claude'))
        .toExist()
        .expect(byId('harnesses-update-opencode'))
        .toBeAbsent()
        .expect(byId('harnesses-hint-opencode'))
        .toHaveText(
          'The executable resolves inside the Nix store, which maocode never modifies: change the flake input or package pin that installs it, run nixapply, then re-read.',
        )
        .expect(byId('harnesses-update-vibe'))
        .toBeAbsent()
        .expect(byId('harnesses-update-all'))
        .toExist()
      // Opening the view updates nothing: the read was the only work it asked for.
      s.expectNone()
    }),
  )

  it.effect('scene: one row needs two presses — the confirmation names the exact argv, then runs that plan for that CLI', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HarnessesNoDeps, {})
      s.resolve(LoadHarnesses, HarnessesMessage.Loaded({ plan: planOf([claude, codex]) }))
        .click(byId('harnesses-update-claude'))
        // The first press only asks: the block names what would run, and nothing is pending.
        .expect(byId('harnesses-confirm'))
        .toExist()
        .expect(Locator.text(claude.argv.join(' ')))
        .toExist()
        .expect(Locator.text(claude.rollback))
        .toExist()
        .expect(byRole('button', 'Update this CLI'))
        .toExist()
      s.expectNone()
      s.click(byId('harnesses-confirm-yes'))
        .expectExact(RunUpdate.make({ planId: 'plan-1', providers: ['claude'] }))
        .resolve(RunUpdate, HarnessesMessage.Updated({ report: updatedReport(), plan: afterUpdate }))
        .emitted(HarnessesEvents.Changed())
        .expect(byId('harnesses-done'))
        .toHaveText('Claude Code: updated 2.1.314 → 2.1.400')
        .expect(byId('harnesses-state-claude'))
        .toHaveText('up to date')
        .expect(byId('harnesses-update-claude'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Update all is one plan and one confirmation, and runs every ready row it printed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HarnessesNoDeps, {})
      s.resolve(LoadHarnesses, HarnessesMessage.Loaded({ plan: planOf([claude, codex, nix]) }))
        .click(byId('harnesses-update-all'))
        .expect(byId('harnesses-confirm'))
        .toExist()
        .expect(byRole('button', 'Update 2 CLIs'))
        .toExist()
      s.click(byId('harnesses-confirm-yes'))
        // No provider list: the plan's ready rows are the approved set, so a row cannot be added after the fact.
        .expectExact(RunUpdate.make({ planId: 'plan-1', providers: null }))
        .resolve(RunUpdate, HarnessesMessage.Updated({ report: updatedReport(), plan: afterUpdate }))
        .emitted(HarnessesEvents.Changed())
        .expect(Locator.text('Nothing to update: 2 up to date, 1 manual.'))
        .toExist()
        .expect(byId('harnesses-update-all'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Cancel drops the confirmation, and a refused update states why with the rows still offered', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HarnessesNoDeps, {})
      s.resolve(LoadHarnesses, HarnessesMessage.Loaded({ plan: planOf([claude]) }))
        .click(byId('harnesses-update-claude'))
        .click(byId('harnesses-confirm-no'))
        .expect(byId('harnesses-confirm'))
        .toBeAbsent()
        .click(byId('harnesses-update-claude'))
      s.click(byId('harnesses-confirm-yes'))
        .expectExact(RunUpdate.make({ planId: 'plan-1', providers: ['claude'] }))
        .resolve(RunUpdate, HarnessesMessage.Failed({ message: 'This machine changed since the preview: claude. Nothing was updated.' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('This machine changed since the preview: claude. Nothing was updated.')
        .expect(byId('harnesses-update-claude'))
        .toExist()
    }),
  )

  it.effect('scene: Check for updates reads the plan again with a registry lookup allowed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HarnessesNoDeps, {})
      s.resolve(LoadHarnesses, HarnessesMessage.Loaded({ plan: planOf([current]) }))
        .expect(Locator.text('Every CLI this installation can update is current.'))
        .toExist()
        .click(byId('harnesses-check'))
        .expectExact(LoadHarnesses.make({ refresh: true }))
        .resolve(LoadHarnesses, HarnessesMessage.Loaded({ plan: planOf([claude]) }))
        .expect(byId('harnesses-update-claude'))
        .toExist()
    }),
  )

  it.effect('scene: a machine nothing can be installed on says what is there, never that everything is current', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HarnessesNoDeps, {})
      s.resolve(LoadHarnesses, HarnessesMessage.Loaded({ plan: planOf([nix, missing]) }))
        .expect(byId('harnesses-summary'))
        .toHaveText('Nothing to update: 1 manual, 1 not installed.')
        .expect(byId('harnesses-update-all'))
        .toBeAbsent()
    }),
  )
})
