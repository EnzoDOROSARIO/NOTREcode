import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { guardOnServe, shellHookCommand } from '@notrecode/agent-runtimes/cli/shell-hook'
import { runShellHook } from '@notrecode/agent-runtimes/shell-hook'
import { LiveServe, Output } from '@notrecode/cli-plugin'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { processesPlugin } from '@notrecode/processes'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { shellGuard } from '@notrecode/tools-core/contracts'
import { layerStaticTokens, makeTransportApp } from '@notrecode/transport'
import { Effect, FileSystem, Layer, Option, Redacted, Schema } from 'effect'
import { FetchHttpClient, HttpEffect } from 'effect/http'

const token = 'test-token-owner'
const connection = { url: 'http://127.0.0.1:1', token: Redacted.make(token) }

/** A refusal shaped like the local-main guard's: an `admit` deny, which the serve answers as a 403 `OperationDenied`. */
const mainGuard = definePlugin({
  id: 'main-guard',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(shellGuard).admit({
      name: 'main-guard',
      guard: input =>
        Effect.succeed(input._tag === 'Claim' && input.command.includes('bookmark set main') ? Verdict.deny('would move local main') : Verdict.allow),
    }),
  ]),
})

/** One running serve's `POST /invoke`, in process: tools-core's `shell.guard`, a `sleep` limit of one, the main guard. */
const servedFetch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'launched-shell-hook-serve-' })
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'launched-shell-hook-serve-home-' })
  const services = yield* Layer.build(Layer.merge(Workspace.layer(root), ShellJobs.layer))
  const kernel = yield* makeKernel([processesPlugin({ home, limits: [{ command: 'sleep', max: 1 }] }), toolsCorePlugin(), mainGuard]).pipe(
    Effect.provide(services),
  )
  const app = yield* makeTransportApp({ expose: [shellGuard.id] }).pipe(
    Effect.provideService(Kernel, kernel),
    Effect.provide(layerStaticTokens(new Map([[token, { participant: { id: 'owner', kind: 'human' as const }, scope: {}, owner: true }]]))),
  )
  const handler = HttpEffect.toWebHandler(app)
  const fetch: typeof globalThis.fetch = (url, init) => handler(new Request(url, init))

  return fetch
}).pipe(Effect.provide(NodeServices.layer))

const ClaudeBash = Schema.fromJsonString(
  Schema.Struct({
    session_id: Schema.String,
    hook_event_name: Schema.String,
    tool_name: Schema.String,
    tool_use_id: Schema.String,
    tool_input: Schema.Struct({ command: Schema.String }),
  }),
)

const Deny = Schema.fromJsonString(Schema.Struct({ hookSpecificOutput: Schema.Struct({ permissionDecisionReason: Schema.String }) }))

describe("a launched session's Bash hook while a notre serve runs", () => {
  it.live('boots nothing of its own while a serve answers, and one only when none does', () =>
    Effect.gen(function* () {
      const prepare = shellHookCommand.prepare
      assert.isDefined(prepare)
      if (prepare === undefined) return
      const quiet = { write: () => Effect.void, line: () => Effect.void, status: () => Effect.void, diagnostic: () => Effect.void }
      const prepared = (found: Option.Option<typeof connection>) =>
        prepare({ args: {}, flags: {}, usage: 'notre agent-runtimes shell-hook' }).pipe(
          Effect.provideService(LiveServe, { connection: Effect.succeed(found), held: Effect.succeed(Option.isSome(found)) }),
          Effect.provideService(Output, quiet),
          Effect.scoped,
          Effect.provide(NodeServices.layer),
        )

      const served = yield* prepared(Option.some(connection))
      assert.strictEqual(served.boot, 'none')
      assert.strictEqual(served.value, connection)
      const alone = yield* prepared(Option.none())
      assert.notStrictEqual(alone.boot, 'none')
    }),
  )

  it.live(
    'counts every hook call against the one limit the serve holds, and carries its refusals back',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fetch = yield* servedFetch
          const hook = (event: 'PreToolUse' | 'PostToolUse', toolUseId: string, command: string) =>
            runShellHook(
              Schema.encodeSync(ClaudeBash)({ session_id: 's', hook_event_name: event, tool_name: 'Bash', tool_use_id: toolUseId, tool_input: { command } }),
              { guard: guardOnServe(connection), explain: error => ({ message: error.message, hint: error.hint }) },
            ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch))
          const reasonOf = (printed: string | undefined) => Schema.decodeUnknownSync(Deny)(printed ?? '').hookSpecificOutput.permissionDecisionReason

          assert.isUndefined(yield* hook('PreToolUse', 'call-1', 'sleep 30'))
          assert.include(reasonOf(yield* hook('PreToolUse', 'call-2', 'sleep 30')), 'sleep is limited to 1 at a time')
          assert.isUndefined(yield* hook('PostToolUse', 'call-1', 'sleep 30'))
          assert.isUndefined(yield* hook('PreToolUse', 'call-2', 'sleep 30'))

          assert.include(reasonOf(yield* hook('PreToolUse', 'call-3', 'jj bookmark set main -r @')), 'would move local main')
          assert.isUndefined(yield* hook('PreToolUse', 'call-4', 'jj status'))
        }),
      ),
    20_000,
  )
})
