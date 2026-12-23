import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { layerNode } from '@notrecode/host'
import { makeKernel } from '@notrecode/kernel/kernel'
import { policiesCheck, policiesPlugin } from '@notrecode/policies'
import { PolicyRule } from '@notrecode/policies/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { dshPolicies, PolicyConversion } from '../src/contracts.ts'
import { dshCompatPlugin } from '../src/plugin.ts'

/**
 * UP5: `notre dsh policies` against a rule set in the shape a DSH profile really has — the profile's own
 * `cordis.patch.yml` layer over its `cordis.yml` base, the row `@dshfiles/policies` inserts for itself, comments, a
 * `!!js` expression, path-scoped patterns and a rule switched off. Read from the DSH docs (`config-catalog.md`,
 * `packages/interaction/policies`) and from `~/dev/dshfiles/plugins/@dshfiles/policies` (read-only; no user's own file
 * is copied): the plugin's rule fields are `name`, `tool`, `match`, `reason`, `enabled`, and `match` is the regular
 * expression over a call's arguments as JSON, which is how a rule scopes by path.
 *
 * What this pins: every rule of the fixture either becomes a native `policies` rule — with its pattern verbatim, so the
 * path scope survives — or is listed as unconverted with the reason and the next step, and the output round-trips
 * through the `policies` Schema so the converted set is exactly what `notre policies save` accepts.
 */

const fixture = Effect.flatMap(Path.Path, path => path.fromFileUrl(new URL('./fixtures/dsh-policies', import.meta.url)))

/** dsh-compat reads the profile and its `!!js` rows; the kernel needs the platform services its setup yields. */
const platform = Layer.mergeAll(NodeServices.layer, layerNode)

describe('DSH policies → native policies on a real profile layer', () => {
  it.live('every rule maps or is listed with its reason, and the patterns survive verbatim', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-home-' })
      const profile = yield* fixture
      const kernel = yield* makeKernel([dshCompatPlugin({ home })])
      const converted = yield* kernel.invoke(dshPolicies, { profile })

      assert.isFalse(converted.applied)
      assert.deepStrictEqual(converted.saved, [])
      assert.include(converted.hint, 'would become native policies')
      assert.deepStrictEqual(
        converted.rules.map(rule => [rule.name, rule.from, rule.tool, rule.match, rule.enabled]),
        [
          ['no force push', 'bash', 'shell.run', 'git push[^\\n]*(\\s--force|\\s-f\\s)', true],
          ['no secrets read', 'read', 'fs.read', '"path":"[^"]*(\\.env|\\.pem|id_rsa)', true],
          ['no dependency edits', 'write', 'fs.write', '"path":"(\\./)?(package\\.json|pnpm-lock\\.yaml)"', true],
          ['no prod migrations', 'bash', 'shell.run', 'migrate[^\\n]*production|psql[^\\n]*\\bprod\\b', true],
          ['no mcp writes', 'mcp__github__*', 'mcp.github.*', '', true],
          ['dsh rule 8', 'edit', 'fs.edit', '"path":"(\\./)?\\.github/workflows/', false],
        ],
      )
      // Every rule of the fixture is accounted for: converted, or listed with the reason and the next step.
      assert.deepStrictEqual(
        converted.unconverted.map(rule => [rule.name, rule.tool]),
        [
          ['screenshots stay tiny', 'read_image'],
          ['broken', 'bash'],
        ],
      )
      assert.include(converted.unconverted[0]?.reason, 'no notrecode operation is known for the DSH tool read_image')
      assert.include(converted.unconverted[0]?.reason, 'notre policies save')
      assert.include(converted.unconverted[1]?.reason, 'not a valid regular expression')
      assert.lengthOf(converted.rules, 6)
      assert.lengthOf(converted.unconverted, 2)

      // The reasons and the note are the user's: a UTF-8 reason that carries a decision must arrive intact.
      assert.include(converted.rules[0]?.reason, 'rewrites shared history — open a pull request instead')
      assert.strictEqual(converted.rules[0]?.note, 'DSH tool bash is shell.run here')

      // `notre dsh policies <profile> --json` prints exactly this object; it decodes back to itself.
      assert.deepStrictEqual(Schema.decodeUnknownSync(Schema.fromJsonString(PolicyConversion))(JSON.stringify(converted)), converted)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('the converted rules save and deny where the DSH pattern scoped them, and nowhere else', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const profile = yield* fixture
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-home-' })
      const converted = yield* (yield* makeKernel([dshCompatPlugin({ home })])).invoke(dshPolicies, { profile })

      // The converted rules are the native `policies` Schema's rules, and only those: what `policies.save` accepts.
      const rules = converted.rules.map(rule => Schema.decodeUnknownSync(PolicyRule)(rule))
      assert.deepStrictEqual(
        rules.map(rule => rule.name),
        converted.rules.map(rule => rule.name),
      )

      const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'policies.db')
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([policiesPlugin({ rules })])
        const check = (tool: string, args: Schema.Json) => kernel.invoke(policiesCheck, { tool, arguments: args })

        // A path scope is the pattern: it denies the pinned file and nothing else.
        const secrets = yield* check('fs.read', { path: '/work/app/.env' })
        assert.isTrue(secrets.denied)
        assert.strictEqual(secrets.rule, 'no secrets read')
        assert.include(secrets.reason, 'credentials are read by a person, never by the agent')
        assert.isFalse((yield* check('fs.read', { path: '/work/app/src/app.ts' })).denied)
        assert.strictEqual((yield* check('fs.write', { path: './pnpm-lock.yaml' })).rule, 'no dependency edits')
        assert.isFalse((yield* check('fs.write', { path: '/work/app/src/app.ts' })).denied)

        // A rule kept but switched off denies nothing, and the pattern still scopes its tool.
        assert.isFalse((yield* check('fs.edit', { path: '.github/workflows/release.yml' })).denied)
        // A wildcard tool with an empty pattern denies every call of the server's tools.
        assert.strictEqual((yield* check('mcp.github.createIssue', { title: 'x' })).rule, 'no mcp writes')
        assert.isFalse((yield* check('mcp.linear.createIssue', { title: 'x' })).denied)
        // The bash rules keep their alternatives.
        assert.strictEqual((yield* check('shell.run', { command: 'git push origin main --force' })).rule, 'no force push')
        assert.isFalse((yield* check('shell.run', { command: 'git push origin main' })).denied)
        assert.strictEqual((yield* check('shell.run', { command: 'psql staging -c "select 1"' })).denied, false)
        assert.strictEqual((yield* check('shell.run', { command: 'psql prod -c "select 1"' })).rule, 'no prod migrations')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
