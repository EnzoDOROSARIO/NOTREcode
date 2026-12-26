// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Backlog } from '@notrecode/backlog/ui/board'
import { Budgets } from '@notrecode/budgets/ui/budgets'
import { BudgetChip } from '@notrecode/budgets/ui/chip'
import { Config } from '@notrecode/config/settings-form'
import { PageTime } from '@notrecode/kernel-test/page-time'
import { Files } from '@notrecode/tools-core/ui/files'
import { Disconnected } from '@notrecode/transport/client'
import { IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, PubSub, Schema, type Scope, Stream } from 'effect'

/**
 * The Backlog board, the budgets, the settings form and the Files panel mounted in a page, while what they show keeps
 * changing. Each change used to restart the read in flight, so a list that takes longer to read than the pause between two
 * changes never moved on screen.
 */

const takes = '300 millis'

const setting = (value: string) => ({
  key: 'demo.name',
  plugin: 'demo',
  source: 'installation',
  value,
  default: '',
  hasDefault: true,
  modified: true,
  layers: [],
  apply: 'live',
  scopes: ['installation'],
  secret: false,
  description: '',
  note: null,
})

const settingInfo = {
  key: 'demo.name',
  plugin: 'demo',
  description: '',
  path: ['name'],
  scopes: ['installation'],
  saves: 'installation',
  apply: 'live',
  secret: false,
  hasDefault: true,
  default: '',
  env: null,
  jsonSchema: { type: 'string' },
}

const item = (title: string) => ({
  id: 'k3f9',
  title,
  body: '',
  status: 'todo',
  priority: 'none',
  assignee: null,
  tags: [],
  links: [],
  parent: null,
  attention: 'none',
  attentionNote: null,
  claim: null,
  external: null,
  budgetMicros: null,
  estimate: null,
  dueOn: null,
  rank: 0,
  revision: 0,
  createdBy: { id: 'alice', kind: 'human' },
  createdAt: 1,
  updatedAt: 1,
})

const budget = (percent: number) => ({
  id: 'monthly-spend',
  scope: 'installation',
  subject: null,
  metric: 'costMicros',
  window: 'month',
  spent: percent,
  limit: 100,
  remaining: 100 - percent,
  percent,
  state: 'ok',
  windowStart: 0,
  windowEnd: 86_400_000,
  forecast: null,
  until: null,
  windows: null,
  overrides: 0,
  held: [],
})

/** What the server answers once it had `changes` changes: each answer says how many. */
const answerTo = (id: string, changes: number): Schema.Json | undefined => {
  switch (id) {
    case 'backlog.list':
      return { columns: [{ id: 'todo', name: 'To do', category: 'todo' }], items: [item(`change-${changes}.`)] }
    case 'budgets.list':
      return []
    case 'budgets.status':
      return [budget(changes)]
    case 'config.schema':
      return { plugins: [{ id: 'demo', title: 'Demo', description: '', settings: [settingInfo] }] }
    case 'config.get':
      return { settings: [setting(`change-${changes}.`)] }
    case 'fs.list':
      return { path: '', entries: [{ name: `change-${changes}.`, kind: 'file', ignored: false }], total: 1, truncated: false }
    case 'fs.readText':
      return { path: 'notes.txt', text: `change-${changes}.`, bytes: 9, modifiedAt: 0 }
    default:
      return undefined
  }
}

const events = {
  'backlog.watch': { _tag: 'Changed', id: 'k3f9', revision: 1, removed: false },
  'runs.watch': { cursor: 1, runId: 'r', at: 0, event: { _tag: 'Lifecycle', state: 'running', reason: null, pendingApproval: null } },
  'config.changes': { key: 'demo.name', scope: 'installation', value: null },
  'fs.watch': { _tag: 'Changed' },
} as const satisfies Readonly<Record<string, Schema.Json>>

const notServed = (id: string) => new Disconnected({ message: `this server does not serve ${id}` })

/** A view in a page whose server takes 300 ms to answer `counted`, and a change of what it shows. */
const pageOf = (options: {
  readonly mount: (element: HTMLElement) => Effect.Effect<unknown, unknown, KernelClient | Scope.Scope>
  readonly counted: string
  readonly watch: keyof typeof events
  readonly drawn: (element: HTMLElement) => string
}) =>
  Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<void>()
    const seen = { changes: 0, asked: 0, answered: 0 }
    const answer = Effect.fnUntraced(function* (id: string) {
      const found = answerTo(id, seen.changes)
      if (id === options.counted) {
        seen.asked += 1
        yield* Effect.delay(
          Effect.sync(() => {
            seen.answered += 1
          }),
          takes,
        )
      }

      return found
    })
    const client = KernelClient.of({
      participant: { id: 'alice', kind: 'human' },
      invoke: operation =>
        Effect.flatMap(answer(operation.id), found =>
          found === undefined ? Effect.fail(notServed(operation.id)) : Schema.decodeUnknownEffect(operation.output)(found).pipe(Effect.orDie),
        ),
      invokeById: id => Effect.fail(notServed(id)),
      stream: operation =>
        operation.id === options.watch
          ? Stream.fromPubSub(changes).pipe(Stream.mapEffect(() => Schema.decodeUnknownEffect(operation.output)(events[options.watch]).pipe(Effect.orDie)))
          : Stream.never,
      generations: Stream.empty,
      status: Stream.never,
      nextAttempt: Stream.empty,
      retryNow: Effect.void,
      protocol: Effect.succeed(2),
      backlog: Effect.succeed({ streams: 0, queued: 0 }),
    })
    const element = yield* Effect.acquireRelease(
      Effect.sync(() => document.body.appendChild(document.createElement('div'))),
      created => Effect.sync(() => created.remove()),
    )
    yield* options.mount(element).pipe(Effect.provideService(KernelClient, client), PageTime.mounted)
    yield* PageTime.pass(1_000)

    return {
      seen,
      drawn: () => Number(/\d+/u.exec(options.drawn(element))?.[0] ?? -1),
      change: Effect.suspend(() => {
        seen.changes += 1
        return PubSub.publish(changes, undefined)
      }),
    }
  })

const params = (values: Readonly<Record<string, string>>) => Component.provide(Layer.succeed(IslandParams, IslandParams.of(values)))
const textOf = (element: HTMLElement) => /change-\d+/u.exec(element.textContent)?.[0] ?? ''

const views = {
  'the Backlog board': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(Backlog.pipe(params({})), {}, element, { head: false }),
    counted: 'backlog.list',
    watch: 'backlog.watch',
    drawn: textOf,
  },
  'the Budgets panel': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(Budgets, {}, element, { head: false }),
    counted: 'budgets.status',
    watch: 'runs.watch',
    drawn: (element: HTMLElement) => /\d+\s?%/u.exec(element.textContent)?.[0] ?? '',
  },
  'the budget chip': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(BudgetChip.pipe(params({ threadId: 't1' })), {}, element, { head: false }),
    counted: 'budgets.status',
    watch: 'runs.watch',
    drawn: (element: HTMLElement) => element.textContent,
  },
  'the settings form': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(Config, { plugin: 'demo', query: '', modifiedOnly: false }, element, { head: false }),
    counted: 'config.get',
    watch: 'config.changes',
    drawn: (element: HTMLElement) => element.querySelector<HTMLInputElement>('#setting-demo-name')?.value ?? '',
  },
  'a folder in Files': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(Files.pipe(params({ threadId: 't1' })), {}, element, { head: false }),
    counted: 'fs.list',
    watch: 'fs.watch',
    drawn: textOf,
  },
  'the open file in Files': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(Files.pipe(params({ threadId: 't1', path: 'notes.txt' })), {}, element, { head: false }),
    counted: 'fs.readText',
    watch: 'fs.watch',
    drawn: textOf,
  },
} satisfies Readonly<Record<string, Parameters<typeof pageOf>[0]>>

describe('a view while what it shows never stops changing', () => {
  for (const [name, view] of Object.entries(views)) {
    it.effect(`${name} shows newer answers during the changes and the last one after them`, () =>
      Effect.gen(function* () {
        const page = yield* pageOf(view)
        assert.deepStrictEqual([page.drawn(), page.seen.asked], [0, 1], 'one read as it opens')
        yield* Effect.repeat(Effect.andThen(page.change, PageTime.pass(200)), { times: 49 })
        const during = `${page.drawn()} after ${page.seen.changes} changes in 10 s; ${page.seen.asked} reads asked, ${page.seen.answered} answered`
        assert.isAtLeast(page.drawn(), 30, during)
        assert.isAtMost(page.seen.asked, 24, during)
        assert.isAtLeast(page.seen.answered, page.seen.asked - 1, during)
        yield* PageTime.pass(2_600)
        assert.strictEqual(page.drawn(), 50, during)
      }).pipe(Effect.scoped),
    )
  }
})
