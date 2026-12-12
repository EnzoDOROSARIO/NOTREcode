import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { DshPolicies } from '../src/policies.ts'
import { DshProfile } from '../src/profile.ts'

const patch = `- id: dshfiles-policies
  name: '@dshfiles/policies'
  config:
    rules:
      - name: no force push
        tool: bash
        match: git push.*--force
        reason: rewrites shared history
      - name: no mcp writes
        tool: mcp__github__*
      - tool: apply_patch
        match: \\.env
        enabled: false
      - name: odd tool
        tool: SomeDshOnlyTool
      - name: broken
        tool: bash
        match: "("
`

describe('DSH policies → native policies', () => {
  it.live('a profile row’s rules convert: tools renamed to operation ids, patterns kept, the rest listed with a reason', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const profile = yield* fs.makeTempDirectoryScoped({ prefix: 'dsh-profile-' })
      yield* fs.writeFileString(path.join(profile, 'cordis.patch.yml'), patch)
      const row = yield* DshProfile.rowFor({ profile, packageName: '@dshfiles/policies' })
      assert.isTrue(Option.isSome(row))
      const converted = DshPolicies.convert(Option.match(row, { onNone: () => ({}), onSome: each => each.config }))
      assert.deepStrictEqual(
        converted.rules.map(rule => [rule.name, rule.from, rule.tool, rule.match, rule.enabled]),
        [
          ['no force push', 'bash', 'shell.run', 'git push.*--force', true],
          ['no mcp writes', 'mcp__github__*', 'mcp.github.*', '', true],
          ['dsh rule 3', 'apply_patch', 'fs.applyPatch', '\\.env', false],
        ],
      )
      assert.deepStrictEqual(
        converted.unconverted.map(rule => rule.name),
        ['odd tool', 'broken'],
      )
      assert.include(converted.unconverted[0]?.reason, 'notre policies save')
      assert.strictEqual(DshPolicies.nativePorts['@dshfiles/policies'], 'policies')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('a profile with no policies row converts nothing', () => {
    assert.deepStrictEqual(DshPolicies.convert({}), { rules: [], unconverted: [] })
    assert.deepStrictEqual(DshPolicies.convert('not an object'), { rules: [], unconverted: [] })
  })
})
