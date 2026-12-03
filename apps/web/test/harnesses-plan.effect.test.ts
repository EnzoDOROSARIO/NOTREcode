// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { HarnessUpdatePlan, HarnessUpdateTarget } from '@maocode/ai-accounts/harness'
import type { FleetPlan } from '@maocode/ai-accounts/harness'
import { Effect } from 'effect'
import {
  AskHarnesses,
  HarnessesEvents,
  HarnessesMessage,
  HarnessesNoDeps,
  LoadHarnesses,
  RunUpdate,
  updateQuestion,
} from '../src/web/views/harnesses-component.ts'

/**
 * What Settings › Harnesses says *before* it touches a machine: one confirmation per plan, naming every row it will
 * change — from which version to which, which installer owns it, the exact argv that runs — and every row it will
 * leave alone, with the step a person runs instead. A confirmation that named only the button would ask a person to
 * approve a command they cannot read.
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

const fleetOf = (): FleetPlan => ({
  planId: 'fleet-plan-1',
  createdAt: 0,
  expiresAt: 600_000,
  providers: null,
  targetVersion: null,
  machines: [],
  summary: { machines: 0, ready: 0 },
})

const claude = target({ provider: 'claude' })
// A Nix store path: maocode never writes it, so the row keeps the step a person runs.
const nix = target({
  provider: 'opencode',
  installOwner: 'nix',
  state: 'manual',
  targetVersion: null,
  manager: null,
  argv: [],
  lockKey: null,
  hint: 'The executable resolves inside the Nix store, which maocode never modifies: change the flake input or package pin that installs it, run nixapply, then re-read.',
  fingerprint: 'fp-opencode',
})

const byId = (id: string) => Locator.attr('id', id)

/** The question the page dialog asks for this plan and this press: what the person reads before anything runs. */
const asked = (plan: HarnessUpdatePlan, confirming: string) => {
  const question = updateQuestion(plan, confirming)
  return AskHarnesses.make({ kind: 'cli', title: question.title, body: question.body, confirmLabel: question.confirmLabel })
}
const loaded = (plan: HarnessUpdatePlan) => HarnessesMessage.Loaded({ plan, fleet: fleetOf(), fleetError: '' })

describe('Settings › Harnesses: the plan a confirmation shows', () => {
  it.effect('scene: Update all lists each row it will change — version move, installer, command — and the Nix row it will not', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HarnessesNoDeps, {})
      const plan = planOf([claude, nix])
      s.resolve(LoadHarnesses, loaded(plan)).click(byId('harnesses-update-all')).expectExact(asked(plan, '*'))
      const body = updateQuestion(plan, '*').body
      // The row the plan will change: which versions, who installs it, and the exact command that runs.
      assert.include(body, 'Claude Code 2.1.314 → 2.1.400 · installed by npm')
      assert.include(body, '$ /usr/local/bin/npm install --global --ignore-scripts claude@2.1.400')
      // The row it leaves alone: its own installer, named, with the step a person runs instead.
      assert.notInclude(body, '$ nix')
      assert.match(body, /OpenCode · Nix: .*run nixapply, then re-read/u)
      // Reading the plan is all the press did: a no runs nothing.
      s.resolve(AskHarnesses, HarnessesMessage.ClickedCancel()).expectNone()
    }),
  )

  it.effect('scene: one row confirms the same way — its versions, its installer, its command — and runs only after the press', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HarnessesNoDeps, {})
      const plan = planOf([claude])
      s.resolve(LoadHarnesses, loaded(plan)).click(byId('harnesses-update-claude')).expectExact(asked(plan, 'claude'))
      assert.include(updateQuestion(plan, 'claude').body, `Claude Code 2.1.314 → 2.1.400 · installed by npm\n$ ${claude.argv.join(' ')}`)
      s.resolve(AskHarnesses, HarnessesMessage.ClickedConfirm())
        .expectExact(RunUpdate.make({ planId: 'plan-1', providers: ['claude'] }))
        .resolve(
          RunUpdate,
          HarnessesMessage.Updated({
            report: {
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
            },
            plan: planOf([{ ...claude, state: 'current', fromVersion: '2.1.400', argv: [] }]),
            fleet: fleetOf(),
          }),
        )
        .emitted(HarnessesEvents.Changed())
        .expect(byId('harnesses-done'))
        .toHaveText('Claude Code: updated 2.1.314 → 2.1.400')
    }),
  )

  it.effect('scene: a plan with nothing to run has no confirmation to open, so no command is ever implied', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HarnessesNoDeps, {})
      s.resolve(LoadHarnesses, loaded(planOf([nix])))
        .expect(byId('harnesses-update-all'))
        .toBeAbsent()
      s.expectNone()
    }),
  )
})
