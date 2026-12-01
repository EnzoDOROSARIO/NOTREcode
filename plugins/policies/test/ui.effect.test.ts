import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { makeKernel } from '@maocode/kernel'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, FileSystem, Layer, Path } from 'effect'
import type { ListedRule } from '../src/contracts.ts'
import { policiesList, policiesPlugin } from '../src/index.ts'
import { policiesPanel } from '../src/ui-metadata.ts'
import policiesIsland, { CheckPolicy, LoadPolicies, Policies, PoliciesEvents, PoliciesMessage, PoliciesNoDeps, RemovePolicy } from '../src/ui/policies.ts'

/**
 * The Policies panel (`plans/work/plugin-ui.md` §7, row `policies`): the rules in force with the scope each comes from
 * and whether it applies, a Check box that dry-runs one operation id through `policies.check` and names the rule that
 * would decide the call, and Remove, which asks a second time before `policies.remove`. Saving a rule stays a command,
 * and an installation rule offers no Remove: the panel only deletes rows it created.
 */

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'policies-ui.db') })
  }),
).pipe(Layer.provideMerge(NodeServices.layer))

/** One rule as `policies.list` answers it: every field, so a row draws from the contract and not from a shortcut. */
const rule = (name: string, tool: string, over: Partial<ListedRule> = {}): ListedRule => ({
  name,
  tool,
  match: '',
  reason: '',
  enabled: true,
  source: 'saved',
  ...over,
})

const forcePush = rule('no force push', 'demo.*', { match: 'push.*--force', reason: 'rewrites shared history' })
const paused = rule('no rm -rf', 'shell.run', { match: 'rm -rf', enabled: false })
/** An installation rule: it comes from the configuration, so the panel cannot remove it. */
const fromConfig = rule('no deploy', 'deploy.*', { source: 'config', reason: 'production is deployed by hand' })

const loaded = (rules: ReadonlyArray<ListedRule>) => PoliciesMessage.Loaded({ rules: [...rules] })

const inRule = (name: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-policy', name), locator)

describe('Policies panel', () => {
  it.effect('the policies plugin contributes one panel kind, drawn by its own Effect UI island', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin(), policiesPlugin()])
      const entries = yield* kernel.invoke(uiContributions, {})
      const panels = entries.flatMap(entry => (entry._tag === 'PanelKind' && entry.plugin === 'policies' ? [entry] : []))
      assert.deepStrictEqual(
        panels.map(panel => [panel.id, panel.title, panel.multiple, panel.source._tag, panel.source._tag === 'Island' ? panel.source.module : '']),
        [['policies', 'Policies', true, 'Island', '@maocode/policies/ui/policies']],
      )
      // The entry and the module name the same panel: a kind whose module the page cannot load draws nothing.
      assert.deepStrictEqual(policiesPanel.source, { _tag: 'Island', module: '@maocode/policies/ui/policies' })
    }).pipe(Effect.provide(database)),
  )

  it.effect('the module the layout loads is the component with its three operations provided, and its events schema', () =>
    Effect.sync(() => {
      assert.strictEqual(policiesIsland.component, Policies)
      assert.strictEqual(policiesIsland.events, PoliciesEvents)
    }),
  )

  it.effect('loads in a kernel without the layout plugin, so its panel stays an optional contribution', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([policiesPlugin()])
      assert.deepStrictEqual(yield* kernel.invoke(policiesList, {}), { rules: [] })
    }).pipe(Effect.provide(database)),
  )

  it.effect('scene: every rule draws with its scope and its effect, and an installation rule offers no Remove', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PoliciesNoDeps, {})
      s.resolve(LoadPolicies, loaded([forcePush, paused, fromConfig]))
        .expect(Locator.attr('data-policy'))
        .toHaveCount(3)
        // The scope (`config` or `saved`) and the effect (`on` or `off`) are data a reader can act on, not prose.
        .expect(Locator.attr('data-policy-source', 'saved'))
        .toHaveCount(2)
        .expect(Locator.attr('data-policy-effect', 'off'))
        .toHaveCount(1)
        .expect(inRule(forcePush.name, Locator.text('demo.* · /push.*--force/ · saved · on')))
        .toExist()
        // A rule switched off keeps its row and says so where the row is read, not only in its attribute.
        .expect(inRule(paused.name, Locator.text('shell.run · /rm -rf/ · saved · off')))
        .toExist()
        .expect(inRule(forcePush.name, Locator.text('rewrites shared history')))
        .toExist()
        // A saved rule is this panel's to remove; an installation rule is changed in the configuration.
        .expect(Locator.attr('data-policy-remove', forcePush.name))
        .toExist()
        .expect(Locator.attr('data-policy-remove', fromConfig.name))
        .toBeAbsent()
        .expect(Locator.attr('data-policy-locked', fromConfig.name))
        .toExist()
    }),
  )

  it.effect('scene: typing an operation id and pressing Check asks policies.check, and the deciding rule and its reason show', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PoliciesNoDeps, {})
      s.resolve(LoadPolicies, loaded([forcePush]))
        .expect(Locator.attr('data-policies-check'))
        .toExist()
        .type(Locator.attr('data-policies-check-tool'), 'demo.run')
        .type(Locator.attr('data-policies-check-input'), '{"command":"git push origin main --force"}')
        .click(Locator.attr('data-policies-check'))
        .expectExact(CheckPolicy.make({ tool: 'demo.run', callInput: '{"command":"git push origin main --force"}' }))
        .resolve(
          CheckPolicy,
          PoliciesMessage.Checked({
            decision: { tool: 'demo.run', denied: true, rule: forcePush.name, reason: 'Denied by policy “no force push”: rewrites shared history.' },
          }),
        )
        .expect(Locator.attr('data-policies-decision'))
        .toExist()
        .expect(Locator.attr('data-policies-denied', 'true'))
        .toExist()
        .expect(Locator.attr('data-policies-rule', forcePush.name))
        .toExist()
        .expect(Locator.text('Denied by policy “no force push” for demo.run'))
        .toExist()
        .expect(Locator.attr('data-policies-why'))
        .toHaveText(/rewrites shared history/)
        // A new question makes the old answer stale: the decision no longer claims anything about another id.
        .type(Locator.attr('data-policies-check-tool'), 'demo.list')
        .expect(Locator.attr('data-policies-decision'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an allowed call says so, by name', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PoliciesNoDeps, {})
      s.resolve(LoadPolicies, loaded([forcePush]))
        .type(Locator.attr('data-policies-check-tool'), 'demo.run')
        .click(Locator.attr('data-policies-check'))
        .expectExact(CheckPolicy.make({ tool: 'demo.run', callInput: '' }))
        .resolve(CheckPolicy, PoliciesMessage.Checked({ decision: { tool: 'demo.run', denied: false, rule: null, reason: null } }))
        .expect(Locator.attr('data-policies-denied', 'false'))
        .toExist()
        .expect(Locator.text('Allowed: no enabled policy denies demo.run.'))
        .toExist()
    }),
  )

  it.effect('scene: a call input that is not JSON is answered without a call', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PoliciesNoDeps, {})
      s.resolve(LoadPolicies, loaded([forcePush]))
        .type(Locator.attr('data-policies-check-tool'), 'demo.run')
        .type(Locator.attr('data-policies-check-input'), 'git push --force')
        .click(Locator.attr('data-policies-check'))
        // The command answers, so the panel names the one fix instead of sending a call the policy would match on a string.
        .resolve(
          CheckPolicy,
          PoliciesMessage.BadInput({
            message: 'The call input is not JSON: git push --force. Write it as JSON (`{"command":"git push --force"}`) or leave it empty.',
          }),
        )
        .expect(Locator.attr('id', 'policies-error'))
        .toHaveText(/The call input is not JSON/)
        .expect(Locator.attr('data-policies-decision'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Remove asks a second time, then removes the saved rule with confirm', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PoliciesNoDeps, {})
      s.resolve(LoadPolicies, loaded([forcePush, fromConfig]))
        .click(Locator.attr('data-policy-remove', forcePush.name))
        // The first press only asks: nothing is sent, and the row offers the confirm and the way back.
        .expect(Locator.attr('data-policy-remove-confirm', forcePush.name))
        .toExist()
        .expect(Locator.attr('data-policy-remove', forcePush.name))
        .toBeAbsent()
        .expect(Locator.attr('data-policy-remove-cancel', forcePush.name))
        .toExist()
        .click(Locator.attr('data-policy-remove-cancel', forcePush.name))
        .expect(Locator.attr('data-policy-remove', forcePush.name))
        .toExist()
        .click(Locator.attr('data-policy-remove', forcePush.name))
        .click(Locator.attr('data-policy-remove-confirm', forcePush.name))
        .expectExact(RemovePolicy.make({ name: forcePush.name }))
        .resolve(RemovePolicy, PoliciesMessage.Removed({ name: forcePush.name }))
        .expect(Locator.attr('data-policy', forcePush.name))
        .toBeAbsent()
        // The rule that came from the configuration is not this panel's to take away.
        .expect(Locator.attr('data-policy', fromConfig.name))
        .toExist()
        .expect(Locator.attr('data-policies-notice'))
        .toHaveText(/Removed “no force push”: the rule stops applying now/)
    }),
  )

  it.effect('scene: two panels keep their own check and their own pending removal (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* HtmlScene.make(PoliciesNoDeps, {})
      const two = yield* HtmlScene.make(PoliciesNoDeps, {})
      const rows = loaded([forcePush])
      one
        .resolve(LoadPolicies, rows)
        .type(Locator.attr('data-policies-check-tool'), 'demo.run')
        .click(Locator.attr('data-policies-check'))
        .resolve(
          CheckPolicy,
          PoliciesMessage.Checked({ decision: { tool: 'demo.run', denied: true, rule: forcePush.name, reason: 'Denied by policy “no force push”.' } }),
        )
      two.resolve(LoadPolicies, rows).click(Locator.attr('data-policy-remove', forcePush.name))
      one.expect(Locator.attr('data-policies-decision')).toExist()
      one.expect(Locator.attr('data-policy-remove-confirm', forcePush.name)).toBeAbsent()
      // The second panel typed nothing: it holds no decision, and its own row is the one asking for a confirm.
      two.expect(Locator.attr('data-policies-decision')).toBeAbsent()
      two.expect(Locator.attr('data-policy-remove-confirm', forcePush.name)).toExist()
      one.expect(Locator.attr('data-policy-remove', forcePush.name)).toExist()
    }),
  )
})
