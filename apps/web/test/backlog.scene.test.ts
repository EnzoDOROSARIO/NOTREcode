import { describe, it } from '@effect/vitest'
import type { Column, Item } from '@maocode/backlog/contracts'
import { Effect } from 'effect'
import { Command } from 'foldkit'
import { Scene } from 'foldkit/test'
import { body } from '../src/web/views/backlog-body.ts'
import { Message, type Model } from '../src/web/views/backlog.ts'

/**
 * Same-name stand-ins for the Commands `backlog-body.ts` builds: Scene matches a pending Command by name, so the board's
 * handlers are exercised without exporting anything from the app or running an Effect. `execute` can only die: the
 * test supplies each result with `Scene.Command.resolve`.
 */
const named = (name: string): Command.CommandDefinitionNoArgs<string, Effect.Effect<Message>> =>
  Command.define(name, {
    messages: [Message.Loaded, Message.Off, Message.Failed],
    execute: Effect.die('scene'),
  })

const column = (id: string, name: string, category: Column['category']): Column => ({ id, name, category })

const todo = column('todo', 'Todo', 'todo')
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

const model = (fields: Partial<Model>): Model => ({
  open: true,
  available: 'loading',
  columns: [],
  items: [],
  selected: '',
  detail: null,
  dragging: '',
  draft: '',
  comment: '',
  busy: false,
  error: '',
  confirming: null,
  ...fields,
})

// `Body.view` is optional because a body may have none; this one does, and Scene needs it to render.
const view = body.view
if (view === undefined) throw new Error('backlog-body.ts has no view')

const scene = (given: Model, ...steps: ReadonlyArray<Scene.SceneStep<Model, Message, undefined>>) =>
  Scene.scene({ update: body.update, view }, Scene.given(given), ...steps)

describe('web: backlog board (Scene)', () => {
  it('turning the plugin on from the board shows the columns', () => {
    scene(
      model({ available: 'off' }),
      Scene.expect(Scene.text('The backlog plugin is off.')).toExist(),
      Scene.click(Scene.role('button', { name: 'Turn on' })),
      Scene.Command.expectExact(named('EnableBacklog')),
      Scene.Command.resolve(named('EnableBacklog'), Message.Loaded({ columns: [todo], items: [] })),
      Scene.expect(Scene.role('button', { name: 'Turn on' })).toBeAbsent(),
      Scene.expect(Scene.role('region', { name: 'Todo, 0 items' })).toExist(),
    )
  })

  it('adding an item sends one create with the trimmed title', () => {
    scene(
      model({ available: 'on', columns: [todo] }),
      Scene.type(Scene.label('New item title'), '  Ship it  '),
      Scene.click(Scene.role('button', { name: 'Add' })),
      Scene.Command.expectExact(named('CreateItem')),
      Scene.Command.resolve(named('CreateItem'), Message.Loaded({ columns: [todo], items: [item({ id: 'k3f9', title: 'Ship it', status: 'todo' })] })),
      // The trimmed title rides inside the Command's Effect, which Scene never runs; the cleared field and the card are
      // what the tree can show. The next scene proves the whitespace-only draft the trim rejects.
      Scene.expect(Scene.label('New item title')).toHaveValue(''),
      Scene.expect(Scene.text('Ship it')).toExist(),
    )
  })

  it('a blank draft sends nothing', () => {
    scene(
      model({ available: 'on', columns: [todo], draft: '  ' }),
      Scene.click(Scene.role('button', { name: 'Add' })),
      Scene.Command.expectNone(),
      // Nothing was sent, so nothing was cleared: the whitespace stays in the field.
      Scene.expect(Scene.label('New item title')).toHaveValue('  '),
    )
  })

  it('moving a card to done while its review waits asks first', () => {
    const held = item({ id: 'x2ct', title: 'Fix login', status: 'todo', attention: 'review' })
    const moved = { ...held, status: 'done', revision: 1 }
    scene(
      model({ available: 'on', columns: [todo, done], items: [held] }),
      Scene.keydown(Scene.selector('#backlog-card-x2ct'), 'ArrowRight'),
      Scene.expect(Scene.role('alertdialog', { name: 'Accept the review' })).toContainText('b:x2ct Fix login: accept the review and move to done?'),
      Scene.Command.expectNone(),
      Scene.click(Scene.role('button', { name: 'Accept and move' })),
      Scene.Command.expectExact(named('MoveItem')),
      Scene.Command.resolve(named('MoveItem'), Message.Loaded({ columns: [todo, done], items: [moved] })),
      Scene.expect(Scene.within(Scene.selector('#backlog-column-done'), Scene.selector('#backlog-card-x2ct'))).toExist(),
    )
  })
})
