import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { PiCommandLimit } from '../src/pi-command-limit.ts'

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pi-limit-' })

  return { fs, path, home }
})

interface PiCall {
  readonly toolName: string
  readonly toolCallId: string
  readonly input: { command?: string; path?: string; timeout?: number }
}
interface PiText {
  readonly type: 'text'
  readonly text: string
}
interface PiResult {
  readonly toolCallId: string
  readonly isError: boolean
  readonly content: ReadonlyArray<PiText>
}
type Changed = { readonly content: ReadonlyArray<PiText> } | undefined
interface PiHandlers {
  tool_call?: (event: PiCall) => void
  tool_result?: (event: PiResult) => Changed
}

/** Loads the written extension as Pi does: its default export registers one handler per event. */
const loaded = Effect.fn('extension loads')(function* (file: string) {
  const path = yield* Path.Path
  const url = yield* path.toFileUrl(file)
  const module: { readonly default: (pi: { readonly on: (event: keyof PiHandlers, handler: never) => void }) => void } = yield* Effect.promise(
    () => import(/* @vite-ignore */ url.href),
  )
  const handlers: PiHandlers = {}
  module.default({ on: (event, handler) => Object.assign(handlers, { [event]: handler }) })

  return handlers
})

const stopped = (toolCallId: string, seconds: number): PiResult => ({
  toolCallId,
  isError: true,
  content: [{ type: 'text', text: `partial output\n\nCommand timed out after ${seconds} seconds` }],
})

describe('the limit of a command Pi runs', () => {
  it.effect('is given to a command that names no timeout, and a named one is kept', () =>
    Effect.gen(function* () {
      const { fs, path, home } = yield* scratch
      const { args, environment } = yield* PiCommandLimit.prepare({ fs, path, home, limitMs: 90_000 })
      const file = path.join(home, 'shell', 'pi-command-limit-90.ts')
      assert.deepStrictEqual(args, ['--extension', file])
      assert.deepStrictEqual(environment, {})

      const pi = yield* loaded(file)
      const call = (toolName: string, input: PiCall['input']) => {
        pi.tool_call?.({ toolName, toolCallId: 'call', input })
        return input.timeout
      }
      assert.strictEqual(call('bash', { command: 'tail -f log' }), 90)
      assert.strictEqual(call('powershell', { command: 'Wait-Event' }), 90)
      assert.strictEqual(call('bash', { command: 'make', timeout: 7_200 }), 7_200)
      assert.isUndefined(call('read', { path: 'README.md' }), 'only a command takes one')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('tells the agent how to ask for longer, only when it was this limit that stopped the command', () =>
    Effect.gen(function* () {
      const { fs, path, home } = yield* scratch
      yield* PiCommandLimit.prepare({ fs, path, home, limitMs: 90_000 })
      const pi = yield* loaded(path.join(home, 'shell', 'pi-command-limit-90.ts'))
      const run = (toolCallId: string, timeout?: number) =>
        pi.tool_call?.({ toolName: 'bash', toolCallId, input: { command: 'make', ...(timeout === undefined ? {} : { timeout }) } })

      run('ours')
      const told = pi.tool_result?.(stopped('ours', 90))
      assert.strictEqual(told?.content.length, 2, 'the output so far stays')
      assert.include(told?.content[1]?.text, 'larger `timeout`')

      run('theirs', 90)
      assert.isUndefined(pi.tool_result?.(stopped('theirs', 90)), 'the agent chose that limit')

      run('failed')
      assert.isUndefined(pi.tool_result?.({ toolCallId: 'failed', isError: true, content: [{ type: 'text', text: 'exit code 1' }] }))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('adds nothing to the launch when its file cannot be written: Pi would refuse to start', () =>
    Effect.gen(function* () {
      const { fs, path, home } = yield* scratch
      const blocked = path.join(home, 'a-file')
      yield* fs.writeFileString(blocked, '')
      assert.deepStrictEqual(yield* PiCommandLimit.prepare({ fs, path, home: blocked, limitMs: 90_000 }), { args: [], environment: {} })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
