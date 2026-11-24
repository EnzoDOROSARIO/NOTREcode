import { assert, describe, it } from '@effect/vitest'
import { layoutActions } from '@maocode/docklayout/actions'
import { makeKernel } from '@maocode/kernel'
import type { ToolDescriptor } from '@maocode/mcp/contracts'
import { Effect, Schema } from 'effect'
import { WebMcpBridge } from '../src/bridge.ts'

const { describeFailure, operationTool, pageTool } = WebMcpBridge
import { pageAction, webmcpPage, WebMcpOptions } from '../src/contracts.ts'
import { originAllowed } from '../src/origins.ts'
import { makeWebMcpPlugin } from '../src/plugin.ts'

const loopback = ['http://localhost:*', 'http://127.0.0.1:*', 'http://[::1]:*']

describe('origins', () => {
  it('matches exact origins and any port of a `:*` pattern, nothing else', () => {
    assert.isTrue(originAllowed({ origin: 'http://127.0.0.1:5173', patterns: loopback }))
    assert.isTrue(originAllowed({ origin: 'http://[::1]:8080', patterns: loopback }))
    assert.isTrue(originAllowed({ origin: 'http://localhost', patterns: loopback }), 'the default port is a port')
    assert.isFalse(originAllowed({ origin: 'https://127.0.0.1:5173', patterns: loopback }), 'another scheme')
    assert.isFalse(originAllowed({ origin: 'http://127.0.0.1.evil.test:5173', patterns: loopback }), 'a longer host')
    assert.isFalse(originAllowed({ origin: 'http://192.168.1.44:3080', patterns: loopback }), 'a LAN origin needs an opt-in')
    assert.isTrue(originAllowed({ origin: 'http://192.168.1.44:3080', patterns: [...loopback, 'http://192.168.1.44:3080'] }))
    assert.isFalse(originAllowed({ origin: 'null', patterns: loopback }), 'an opaque origin')
  })
})

describe('webmcp.page', () => {
  it.effect('allows loopback by default and names the setting that opts another origin in', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeWebMcpPlugin()])
      const local = yield* kernel.invoke(webmcpPage, { origin: 'http://127.0.0.1:5173' })
      assert.deepStrictEqual(local, { allowed: true, reason: '', operations: true, pageActions: true })
      const lan = yield* kernel.invoke(webmcpPage, { origin: 'http://192.168.1.44:3080' })
      assert.isFalse(lan.allowed)
      assert.include(lan.reason, 'webmcp.origins')
    }).pipe(Effect.scoped),
  )

  it.effect('follows its configuration', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeWebMcpPlugin({ origins: ['https://mao.example.com'], operations: false })])
      assert.isFalse((yield* kernel.invoke(webmcpPage, { origin: 'http://127.0.0.1:5173' })).allowed, 'the list replaces the loopback default')
      const hosted = yield* kernel.invoke(webmcpPage, { origin: 'https://mao.example.com' })
      assert.deepStrictEqual(hosted, { allowed: true, reason: '', operations: false, pageActions: true })
    }).pipe(Effect.scoped),
  )

  it('refuses an origin pattern that is not one, where the built-in decodes its config', () => {
    assert.isFalse(Schema.is(WebMcpOptions)({ origins: ['javascript:alert(1)'] }), 'a malformed pattern fails the config instead of matching nothing')
    assert.isFalse(Schema.is(WebMcpOptions)({ origins: ['http://a.test/path'] }), 'a path is not an origin')
    assert.isTrue(Schema.is(WebMcpOptions)({ origins: ['http://[::1]:*', 'https://mao.example.com'] }))
  })
})

const descriptor = (overrides: Partial<ToolDescriptor>): ToolDescriptor => ({
  operation: 'threads.archive',
  kind: 'mutation',
  description: 'Archive a thread. Runs only when the user asked.',
  readOnly: false,
  destructive: false,
  inputSchema: { type: 'object', properties: { threadId: { type: 'string' } } },
  outputSchema: {},
  ...overrides,
})

const noKernel = { invoke: () => Effect.die('not called') }

describe('operation tools', () => {
  it('keep the operation id, its schema, and say what a destructive call needs', () => {
    const read = operationTool({ tool: descriptor({ operation: 'threads.list', kind: 'query', readOnly: true }), kernel: noKernel })
    assert.strictEqual(read.name, 'threads.list')
    assert.deepStrictEqual(read.annotations, { readOnlyHint: true, untrustedContentHint: true, consequentialHint: false })
    const destructive = operationTool({ tool: descriptor({ operation: 'plugins.remove', destructive: true }), kernel: noKernel })
    assert.include(destructive.description, 'confirmation field')
    assert.isTrue(destructive.annotations?.consequentialHint)
  })

  it('call the kernel with a webmcp correlation id and answer with the output or the failure', () =>
    Effect.gen(function* () {
      const seen: Array<string> = []
      const kernel = {
        invoke: (call: { readonly operation: string; readonly correlationId: string }) => {
          seen.push(call.correlationId)
          return call.operation === 'threads.archive'
            ? Effect.succeed({ archived: true })
            : Effect.fail({ _tag: 'ThreadNotFound', message: 'no thread t9', hint: 'list threads first' })
        },
      }
      const ok = yield* Effect.promise(() => operationTool({ tool: descriptor({}), kernel }).execute({ threadId: 't1' }))
      assert.deepStrictEqual(ok, { content: [{ type: 'text', text: '{\n  "archived": true\n}' }], structuredContent: { archived: true } })
      const failed = yield* Effect.promise(() => operationTool({ tool: descriptor({ operation: 'threads.unarchive' }), kernel }).execute({ threadId: 't9' }))
      assert.deepStrictEqual(failed, { content: [{ type: 'text', text: 'ThreadNotFound: no thread t9: list threads first' }], isError: true })
      assert.match(seen[0] ?? '', /^webmcp:threads\.archive:\d+$/u)
    }).pipe(Effect.runPromise))
})

describe('page actions', () => {
  const open = pageAction({
    name: 'thread.open',
    title: 'Open a thread',
    description: 'Shows a thread.',
    input: Schema.Struct({ threadId: Schema.String }),
    messages: input => [`open ${input.threadId}`],
  })

  it('decode the input before building Messages, and refuse what does not decode', () => {
    assert.deepStrictEqual(open.messages({ threadId: 't1' }), ['open t1'])
    assert.isString(open.messages({ thread: 't1' }))
  })

  it('dispatch through the page and answer with its state; a refused input dispatches nothing', () =>
    Effect.gen(function* () {
      const dispatched: Array<string> = []
      const page = {
        dispatch: (messages: ReadonlyArray<string>) => Effect.sync(() => void dispatched.push(...messages)),
        state: () => ({ open: dispatched.length }),
      }
      const tool = pageTool({ action: open, page })
      assert.strictEqual(tool.name, 'page.thread.open')
      assert.deepStrictEqual(tool.inputSchema, {
        type: 'object',
        properties: { threadId: { type: 'string' } },
        required: ['threadId'],
        additionalProperties: true,
      })
      assert.deepStrictEqual((yield* Effect.promise(() => tool.execute({ threadId: 't1' }))).valueOf(), {
        content: [{ type: 'text', text: '{\n  "open": 1\n}' }],
        structuredContent: { open: 1 },
      })
      const refused = yield* Effect.promise(() => tool.execute({}))
      assert.deepInclude(refused, { isError: true })
      assert.deepStrictEqual(dispatched, ['open t1'])
    }).pipe(Effect.runPromise))

  it('the layout declares its actions as data, keyboard commands included', () => {
    const byName = new Map(layoutActions.map(action => [action.name, action]))
    assert.deepStrictEqual(byName.get('layout.command')?.messages({ command: 'splitRight' }), [{ _tag: 'Pressed', command: 'splitRight' }])
    assert.include(byName.get('layout.command')?.description ?? '', 'splitRight', 'the description lists the key bindings')
    assert.isString(byName.get('layout.command')?.messages({ command: 'explode' }), 'an unknown command is refused')
    assert.isString(byName.get('layout.reset')?.messages({}), 'reset needs confirm: true')
    assert.deepStrictEqual(byName.get('layout.reset')?.messages({ confirm: true }), [{ _tag: 'ResetLayout' }])
    assert.isTrue(byName.get('layout.reset')?.destructive)
  })
})

describe('failures', () => {
  it('read as the tag, message and hint the server sent', () => {
    assert.strictEqual(describeFailure({ _tag: 'Unauthorized', message: 'not exposed' }), 'Unauthorized: not exposed')
    assert.strictEqual(describeFailure('boom'), 'boom')
  })
})
