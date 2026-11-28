import { describe, it } from '@effect/vitest'
import type { HtmlBuilder } from 'foldkit/html'
import { Effect, Option, Stream } from 'effect'
import { Command, Mount } from 'foldkit'
import { Scene } from 'foldkit/test'
import { body as backlogBody } from '../src/web/views/backlog-body.ts'
import { Message as BacklogMessage, type Model as BacklogModel } from '../src/web/views/backlog.ts'
import { body as budgetsBody } from '../src/web/views/budgets-body.ts'
import { Message as BudgetsMessage, type Model as BudgetsModel } from '../src/web/views/budgets.ts'
import { body as draftBody, Message as DraftPanelMessage } from '../src/web/views/draft-body.ts'
import { body as pluginsBody } from '../src/web/views/plugins-body.ts'
import { Message as PluginsMessage } from '../src/web/views/plugins.ts'
import { body as threadListBody } from '../src/web/views/thread-list-body.ts'
import { StartedThread as ThreadListStartedThread, Message as ThreadListMessage, ThreadList } from '../src/web/views/thread-list.ts'
import { body as tracesBody } from '../src/web/views/traces-body.ts'
import { Message as TracesMessage } from '../src/web/views/traces.ts'
import { body as usageBody } from '../src/web/views/usage-body.ts'
import { Message as UsageMessage, StartedThread as UsageStartedThread } from '../src/web/views/usage.ts'
import { StartedThread as TracesStartedThread } from '../src/web/views/traces.ts'
import { OpenedInstall as PluginsOpenedInstall } from '../src/web/views/plugins.ts'

/**
 * VISION §2.15: every empty view offers one next action. Each case starts from the empty Model, finds the one action the
 * view offers there, and clicks it: the assertion is the Message, Command or OutMessage that click sends.
 *
 * Same-name stand-ins for the Commands a body builds: Scene matches a pending Command by name, so the handler is
 * exercised without exporting anything from the app or running an Effect.
 */
const loadBudgets = Command.define('LoadBudgets', { messages: [BudgetsMessage.Loaded, BudgetsMessage.Off], execute: Effect.die('scene') })
const createDraft = Command.define('CreateDraft', { messages: [DraftPanelMessage.Failed], execute: Effect.die('scene') })
/** The Usage island's Mount, by name: its own definition lives in a module the island loads lazily. */
const usageIsland = Mount.defineStream('UsageIsland', { messages: [UsageMessage.StartThread], execute: () => Stream.never })
/** The Plugins island's Mount, by name: its own definition lives in a module the island loads lazily. */
const pluginsIsland = Mount.defineStream('PluginsIsland', { messages: [PluginsMessage.Install], execute: () => Stream.never })
/** The Budgets island's Mount, by name: its own definition lives in a module the island loads lazily. */
const budgetsIsland = Mount.defineStream('BudgetsIsland', { messages: [BudgetsMessage.Changed], execute: () => Stream.never })
/** The Traces island's Mount, by name: its own definition lives in a module the island loads lazily. */
const tracesIsland = Mount.defineStream('TracesIsland', { messages: [TracesMessage.StartThread], execute: () => Stream.never })
/** The Backlog island's Mount, by name: its own definition lives in a module the island loads lazily. */
const backlogIsland = Mount.defineStream('BacklogIsland', { messages: [BacklogMessage.Opened, BacklogMessage.Closed], execute: () => Stream.never })
/** The thread list island's Mount, by name: its own definition lives in a module the island loads lazily. */
const threadListIsland = Mount.defineStream('ThreadListIsland', {
  messages: [ThreadListMessage.Selected, ThreadListMessage.StartedNew, ThreadListMessage.Archived],
  execute: () => Stream.never,
})

/** A body's view, refused when a body that must have one lost it: Scene renders through it. */
const viewOf = <View>(body: { readonly view?: View }): View => {
  if (body.view === undefined) throw new Error('the body has no view')
  return body.view
}

const budgetsModel = (fields: Partial<BudgetsModel> = {}): BudgetsModel => ({ statuses: [], ...fields })
const backlogModel: BacklogModel = { open: true }

type DraftState = Parameters<typeof draftBody.update>[0]
type DraftMessage = Parameters<typeof draftBody.update>[1]
const draftInit: DraftState = { draftId: '', title: '', characters: 0, status: 'connecting', error: '', drafts: [] }
/** A hosted body's update returns `Option`, because it refuses a State or Input its Schemas do not accept. */
const draftUpdate = (state: DraftState, message: DraftMessage) => {
  const next = draftBody.update(state, message, {})
  if (Option.isNone(next)) throw new Error('the draft body refused its own State')
  return { model: next.value.state, commands: next.value.commands }
}
const draftView = (state: DraftState, h: HtmlBuilder<DraftMessage>) => {
  const view = draftBody.view
  if (view === undefined) throw new Error('the draft body has no view')
  return view({ state, input: {}, slotId: 'draft', h, wrap: message => message }) ?? h.div([], [])
}

const threadListView = viewOf(threadListBody)
const usageView = viewOf(usageBody)
const pluginsView = viewOf(pluginsBody)
const tracesView = viewOf(tracesBody)
const budgetsView = viewOf(budgetsBody)
const backlogView = viewOf(backlogBody)

describe('web: every empty view offers one next action (Scene)', () => {
  // Usage's own next action lives inside the island now: `usage.effect.test.ts` clicks its Start a thread. The page's
  // half is the host element the Foldkit view renders for the Mount.
  it('usage is an Effect UI island whose Start a thread the shell turns into a new thread', () => {
    Scene.scene(
      { update: usageBody.update, view: (_model, h) => usageView({}, { titles: {} }, h) },
      Scene.given({}),
      Scene.expect(Scene.selector('#usage-island')).toExist(),
      Scene.Mount.expectHas(usageIsland),
      Scene.Mount.resolve(usageIsland, UsageMessage.StartThread()),
      Scene.expectOutMessage(UsageStartedThread.make({})),
    )
  })

  // Plugins' own next action lives inside the island now: `plugins.effect.test.ts` clicks its Install a plugin. The page's
  // half is the host element the Foldkit view renders for the Mount.
  it('plugins is an Effect UI island whose Install a plugin the shell opens the manager with', () => {
    Scene.scene(
      { update: pluginsBody.update, view: pluginsView },
      Scene.given({}),
      Scene.expect(Scene.selector('#plugins-island')).toExist(),
      Scene.Mount.expectHas(pluginsIsland),
      Scene.Mount.resolve(pluginsIsland, PluginsMessage.Install()),
      Scene.expectOutMessage(PluginsOpenedInstall.make({})),
    )
  })

  // Traces' own next action lives inside the island now: `traces.effect.test.ts` clicks its Start a thread. The page's
  // half is the host element the Foldkit view renders for the Mount.
  it('traces is an Effect UI island whose Start a thread the shell turns into a new thread', () => {
    Scene.scene(
      { update: tracesBody.update, view: tracesView },
      Scene.given({}),
      Scene.expect(Scene.selector('#traces-island')).toExist(),
      Scene.Mount.expectHas(tracesIsland),
      Scene.Mount.resolve(tracesIsland, TracesMessage.StartThread()),
      Scene.expectOutMessage(TracesStartedThread.make({})),
    )
  })

  // Budgets' own next action lives inside the island now: `budgets.effect.test.ts` clicks its Add a budget. The page's
  // half is the host element the Foldkit view renders for the Mount, and the reload its events ask for.
  it('budgets is an Effect UI island whose writes the shell rereads for its header chip', () => {
    Scene.scene(
      { update: budgetsBody.update, view: budgetsView },
      Scene.given(budgetsModel()),
      Scene.expect(Scene.selector('#budgets-island')).toExist(),
      Scene.Mount.expectHas(budgetsIsland),
      Scene.Mount.resolve(budgetsIsland, BudgetsMessage.Changed()),
      Scene.Command.expectExact(loadBudgets),
      Scene.Command.resolve(loadBudgets, BudgetsMessage.Loaded({ statuses: [] })),
    )
  })

  // The board's own next action (Add an item, which focuses its title field) lives inside the island now:
  // `backlog.effect.test.ts` clicks it. The page keeps the host and its Mount while the board is open.
  it('the backlog board is an island, whose Mount the page draws while open and drops when closed', () => {
    Scene.scene(
      { update: backlogBody.update, view: backlogView },
      Scene.given(backlogModel),
      Scene.expect(Scene.selector('#backlog-island')).toExist(),
      Scene.Mount.expectHas(backlogIsland),
      // The board's own body is an Effect UI root: the page's half ends where the mount begins. Closed, the island is
      // gone (its `hidden` host alone, no Mount): a host left `hidden` around the open board kept it off the screen.
      Scene.Mount.resolve(backlogIsland, BacklogMessage.Closed()),
      Scene.Mount.expectEnded(backlogIsland),
      Scene.expect(Scene.selector('#backlog-island')).toHaveAttr('hidden'),
    )
  })

  it('the shared drafts picker with no draft offers New draft', () => {
    Scene.scene(
      { update: draftUpdate, view: draftView },
      Scene.given(draftInit),
      Scene.expect(Scene.text('No shared drafts yet.')).toExist(),
      Scene.expect(Scene.role('button', { name: 'New draft' })).toExist(),
      Scene.click(Scene.role('button', { name: 'New draft' })),
      Scene.expectHandled(),
      Scene.Command.expectExact(createDraft),
      Scene.Command.resolve(createDraft, DraftPanelMessage.Failed({ message: 'scene' })),
    )
  })

  // The list's own next action lives inside the island now: `thread-list.effect.test.ts` clicks its Clear search. The
  // page's half is the host element the Foldkit view renders for the Mount.
  it('the thread list is an Effect UI island whose host the shell mounts', () => {
    Scene.scene(
      {
        update: (model: typeof ThreadList.Model.Type, message: typeof ThreadList.Message.Type) => threadListBody.update(model, message, undefined),
        view: (model: typeof ThreadList.Model.Type, h) => threadListView(model, { activeId: '', openIds: [] }, h),
      },
      Scene.given(ThreadList.init().model),
      Scene.expect(Scene.selector('#thread-list-island')).toExist(),
      Scene.Mount.expectHas(threadListIsland),
      Scene.Mount.resolve(threadListIsland, ThreadListMessage.StartedNew()),
      Scene.expectOutMessage(ThreadListStartedThread.make({})),
    )
  })
})
