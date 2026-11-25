import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { commandTable } from '../src/command-table.ts'
import { runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** Every command that reaches another installation through `--url`, so its help must accept it. */
const overUrl = commandTable.filter(entry => entry.remote !== undefined && 'via' in entry.remote).map(entry => entry.path)

/**
 * Every hand-written command that calls operations but cannot leave this process. Pinned so a new command cannot be
 * added without deciding how it reaches a remote installation: fixing a gap means removing its line here, and adding a
 * command without a `remote` field fails this test.
 */
const gaps = [
  'accept',
  'budgets',
  'budgets list',
  'budgets override',
  'budgets remove',
  'budgets resume',
  'budgets set',
  'budgets show',
  'budgets status',
  'checkpoints rewind',
  'config diff',
  'config export',
  'config get',
  'config import',
  'config schema',
  'config search',
  'config set',
  'config unset',
  'decisions',
  'devices list',
  'devices revoke',
  'devices self',
  'drafts watch',
  'envelopes create',
  'envelopes list',
  'federation id',
  'identity',
  'inbox',
  'inbox read',
  'mcp add',
  'memory note',
  'ops explain',
  'ops exposed',
  'ops run',
  'ops watch',
  'packs export',
  'packs install',
  'packs list',
  'packs preview',
  'packs remove',
  'packs update',
  'pair',
  'plugins add',
  'plugins configure',
  'plugins disable',
  'plugins enable',
  'plugins history',
  'plugins info',
  'plugins install',
  'plugins list',
  'plugins onboarding',
  'plugins permissions',
  'plugins remove',
  'plugins revert',
  'plugins sync',
  'plugins update',
  'processes logs',
  'processes start',
  'relay status',
  'review comment',
  'review list',
  'runs watch',
  'sessions enable',
  'share',
  'skills show',
  'status',
  'threads digest',
  'threads import',
  'threads interrupt',
  'threads messages',
  'threads new',
  'threads remote list',
  'threads send',
  'threads show',
  'threads steer',
  'threads tail',
  'tool',
  'tools',
  'triggers remove',
  'triggers run',
  'trust',
  'usage',
  'usage report',
  'wake',
  'workspaces create',
  'workspaces integrate',
  'workspaces recipe',
  'workspaces remove',
] as const

describe('remote coverage', () => {
  it('every hand-written command that calls operations either reaches a server or says why it stays local', () => {
    const computed = commandTable
      .filter(entry => entry.target.kind !== 'local' && entry.remote === undefined)
      .map(entry => entry.path)
      .sort()
    // A new command without a `remote` field lands here: decide how it reaches a remote installation (or mark it
    // localOnly with the reason), then move its path in or out of `gaps`.
    assert.deepStrictEqual(computed, [...gaps])
    // The two lists never overlap: a gap that gains a field must leave the pinned list.
    assert.deepStrictEqual(
      commandTable
        .filter(entry => entry.remote !== undefined)
        .map(entry => entry.path)
        .filter(path => gaps.includes(path as never)),
      [],
    )
  })

  live(
    'a command that reaches a server documents --url, so a script can point it elsewhere',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        for (const path of overUrl) {
          const help = yield* runCliIn({ home: dirs.home, project: dirs.project, args: [...path.split(' '), '--help'] })
          assert.isTrue(help.success, `${path} --help: ${help.output}`)
          assert.include(help.output, '--url', `mao ${path} lists --url`)
        }
      }),
    // Each --help of a hand-written command boots the core runtime once: 8 commands, over 2 s at load 30.
    90_000,
  )
})
