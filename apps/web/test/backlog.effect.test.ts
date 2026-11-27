// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Column, Item, ItemDetail } from '@maocode/backlog/contracts'
import { Effect } from 'effect'
import { BacklogEvents, BacklogMessage, BacklogNoDeps, CreateItem, EnableBacklog, LoadBoard, LoadItem, MoveItem } from '../src/web/views/backlog-component.ts'
import { Message as ShellMessage } from '../src/web/views/backlog.ts'

/**
 * The board (`plans/30-effect-ui.md`, phase 1) on Effect UI: the plugin's off state offers its switch, an item is added
 * with the trimmed title, a move to done asks first when the item's review waits, and the sheet's Escape closes the
 * sheet before the board.
 */

const column = (id: string, name: string, category: Column['category']): Column => ({ id, name, category })

const todo = column('todo', 'Todo', 'todo')
const doing = column('doing', 'Doing', 'doing')
const done = column('done', 'Done', 'done')

const person = { id: 'web-dev', kind: 'human' }

const item = (fields: { id: string; title: string; status: string } & Partial<Item>): Item => ({
  body: '',
  priority: 'none',
  tags: [],
  assignee: null,
  parent: null,
  attention: 'none',
  attentionNote: null,
  links: [],
  claim: null,
  external: null,
  budgetMicros: null,
  revision: 0,
  createdBy: person,
  createdAt: 1,
  updatedAt: 1,
  ...fields,
})

const detail = (shown: Item): ItemDetail => ({
  item: shown,
  comments: [{ id: 'c1', item: shown.id, author: person, body: 'Repro on Safari only', at: 1, externalId: null }],
  activity: [],
  receipts: [],
  spent: { calls: 0, tokens: 0, costMicros: 0 },
  children: [],
})

const loaded = (fields: { readonly columns?: ReadonlyArray<Column>; readonly items?: ReadonlyArray<Item> }) =>
  BacklogMessage.Loaded({ columns: [...(fields.columns ?? [todo])], items: [...(fields.items ?? [])] })

const board = Locator.attr('id', 'backlog')

describe('the backlog board on Effect UI', () => {
  it.effect('scene: the plugin off offers its switch, and turning it on adds the board', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BacklogNoDeps, {})
      s.resolve(LoadBoard, BacklogMessage.Off())
        .expect(board)
        .toExist()
        .expect(Locator.text('The backlog plugin is off.'))
        .toExist()
        .click(Locator.attr('id', 'backlog-enable'))
        .expectExact(EnableBacklog.make())
        .resolve(EnableBacklog, loaded({}))
        .expect(Locator.attr('id', 'backlog-enable'))
        .toBeAbsent()
        .expect(Locator.attr('id', 'backlog-column-todo'))
        .toExist()
        .expect(Locator.attr('id', 'backlog-column-todo'))
        .toHaveAttribute('aria-label', 'Todo, 0 items')
    }),
  )

  it.effect('scene: adding an item sends one create with the trimmed title, and a blank draft sends nothing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BacklogNoDeps, {})
      s.resolve(LoadBoard, loaded({})).type(Locator.attr('id', 'backlog-new'), '  Ship it  ').click(Locator.attr('id', 'backlog-add'))
      s.expectExact(CreateItem.make({ title: 'Ship it' }))
      s.resolve(CreateItem, loaded({ items: [item({ id: 'k3f9', title: 'Ship it', status: 'todo' })] }))
        .expect(Locator.attr('id', 'backlog-new'))
        .toHaveValue('')
        .expect(Locator.text('Ship it'))
        .toExist()
      const blank = yield* HtmlScene.make(BacklogNoDeps, {})
      blank.resolve(LoadBoard, loaded({})).type(Locator.attr('id', 'backlog-new'), '   ').click(Locator.attr('id', 'backlog-add')).expectNone()
    }),
  )

  it.effect('scene: → moves the focused card one column, and a move to done while its review waits asks first', () =>
    Effect.gen(function* () {
      const held = item({ id: 'x2ct', title: 'Fix login', status: 'todo', attention: 'review' })
      const s = yield* HtmlScene.make(BacklogNoDeps, {})
      s.resolve(LoadBoard, loaded({ columns: [todo, doing, done], items: [held] }))
        .keydown(Locator.attr('id', 'backlog-card-x2ct'), 'ArrowRight')
        .expectExact(MoveItem.make({ id: 'x2ct', status: 'doing', acceptReview: false }))
        .resolve(MoveItem, loaded({ columns: [todo, doing, done], items: [{ ...held, status: 'doing' }] }))
        .keydown(Locator.attr('id', 'backlog-card-x2ct'), 'ArrowRight')
        // The review is still pending: the board asks before accepting it, and the card has not moved.
        .expectNone()
        .expect(Locator.attr('id', 'backlog-confirm'))
        .toHaveText('b:x2ct Fix login: accept the review and move to done?Accept and moveCancel')
        .click(Locator.attr('id', 'backlog-accept-confirm'))
        .expectExact(MoveItem.make({ id: 'x2ct', status: 'done', acceptReview: true }))
        .resolve(MoveItem, loaded({ columns: [todo, doing, done], items: [{ ...held, status: 'done' }] }))
        .expect(Locator.attr('id', 'backlog-card-x2ct'))
        .toExist()
    }),
  )

  it.effect('scene: the sheet draws the item and its comment, and Escape closes the sheet before the board', () =>
    Effect.gen(function* () {
      const shown = item({ id: 'x2ct', title: 'Fix login', status: 'todo' })
      const s = yield* HtmlScene.make(BacklogNoDeps, {})
      s.resolve(LoadBoard, loaded({ items: [shown] }))
        .click(Locator.attr('id', 'backlog-card-x2ct'))
        .expectExact(LoadItem.make({ id: 'x2ct' }))
        .resolve(LoadItem, BacklogMessage.LoadedDetail({ detail: detail(shown) }))
        .expect(Locator.attr('id', 'backlog-sheet'))
        .toExist()
        .expect(Locator.attr('id', 'backlog-spent'))
        .toHaveText('0 calls · 0 tokens · $0.0000 · 0 attempts')
        .expect(Locator.text('Repro on Safari only'))
        .toExist()
      // Escape closes the open sheet first (no event), then the board itself tells the page it closed.
      const closed = yield* HtmlScene.make(BacklogNoDeps, {})
      closed
        .resolve(LoadBoard, loaded({ items: [shown] }))
        .click(Locator.attr('id', 'backlog-card-x2ct'))
        .resolve(LoadItem, BacklogMessage.LoadedDetail({ detail: detail(shown) }))
        .keydown(board, 'Escape')
        .expectNone()
        .expect(Locator.attr('id', 'backlog-sheet'))
        .toBeAbsent()
        .keydown(board, 'Escape')
        .emitted(BacklogEvents.Closed())
    }),
  )

  it.effect('story: the island tells the page the board closed, and the page hears it as its own message', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(BacklogNoDeps, {})
      s.resolve(LoadBoard, loaded({}))
      s.send(BacklogMessage.Close()).expectNone().emitted(BacklogEvents.Closed())
      // The page's half: the launcher opens with a request, and the island's event closes with a value the Mount keys on.
      assert.deepStrictEqual([ShellMessage.Opened()._tag, ShellMessage.Closed()._tag], ['Opened', 'Closed'])
    }),
  )
})
