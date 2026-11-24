import { css } from '@maocode/design'
import { Match, Schema } from 'effect'
import type { HtmlBuilder } from 'foldkit/html'
import { Bundle, type AnyMessage, type BundleShape, type Helper, type ResourceEntries } from 'foldkit-bundle'
import { documentVersion, emptyLayout, type WorkbenchDocument, Layouts } from '../../src/layout/index.ts'
import { createRegistry } from '../../src/registry.ts'
import type { WorkbenchStore } from '../../src/store.ts'
import { makeWorkbench } from '../../src/workbench.ts'

/**
 * The workbench demo page: a toolbar that opens panels, the workbench, and a status bar drawn from the
 * `statusbar.items` slot. Notes and Counter are hosted kinds (each instance keeps its own state); About is drawn by
 * the page through `panelView`, the way the web shell draws its own views.
 */

const placeable = <
  Name extends string,
  Args,
  Model,
  Message extends AnyMessage,
  OutMessage,
  R,
  S,
  ViewInputs,
  Resources extends ResourceEntries<Model, Message>,
  Helpers extends Readonly<Record<string, Helper<Model, Message, OutMessage, R>>>,
>(
  lazy: Bundle.Lazy<Name, Args, Model, Message, OutMessage, R, S, ViewInputs, Resources, Helpers>,
): BundleShape<Name, Args, Model, Message, OutMessage, R, S, ViewInputs, Resources, Helpers> => lazy

export const registry = createRegistry()
registry.registerKind({ id: 'notes', title: 'Notes', body: () => import('./panels.ts').then(chunk => chunk.notesBody) })
registry.registerKind({ id: 'counter', title: 'Counter', body: () => import('./panels.ts').then(chunk => chunk.counterBody) })
registry.registerKind({ id: 'about', title: 'About', multiple: false })
registry.registerSlotItem({ slot: 'statusbar.items', id: 'panel-count', body: () => import('./panels.ts').then(chunk => chunk.statusBody) })

export const defaultDocument = (): WorkbenchDocument => {
  const opened = [
    { kind: 'notes', params: { topic: 'a' }, title: 'Notes a' },
    { kind: 'counter', params: {} },
    { kind: 'notes', params: { topic: 'b' }, title: 'Notes b' },
  ].reduce((layout, panel) => Layouts.openPanel(layout, panel), emptyLayout)
  return { version: documentVersion, layout: Layouts.movePanel(opened, { panel: 'p3', to: { _tag: 'Edge', group: 'g1', edge: 'right' } }), states: {} }
}

const { Workbench } = makeWorkbench({ registry, defaultDocument, saveDelay: 50 })

const styles = {
  page: css.class({ display: 'flex', flexDirection: 'column', height: '100dvh', minHeight: 0 }),
  toolbar: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    paddingInline: 1,
    paddingBlock: 0.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-sidebar',
    overflowX: 'auto',
  }),
  title: css.class({ margin: 0, marginRight: 1, fontSize: 'md', fontWeight: 'semibold', whiteSpace: 'nowrap' }),
  button: css.class({
    minHeight: '32px',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    touch: { minHeight: '44px' },
    phone: { minHeight: '44px' },
  }),
  main: css.class({ display: 'flex', flex: '1 1 auto', minHeight: 0 }),
  status: css.class({
    display: 'flex',
    gap: 1,
    paddingInline: 1.5,
    paddingBlock: 0.5,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    color: 'fg-muted',
    fontSize: 'xs',
  }),
  about: css.class({ padding: 2, margin: 0, color: 'fg-muted' }),
}

const Page = Bundle.compose({}).pipe(
  Bundle.withMessages({ ClickedOpen: { kind: Schema.String }, ClickedReset: {} }),
  Bundle.withServices<WorkbenchStore>(),
  Bundle.withChild('workbench', placeable(Workbench)),
)
type Model = typeof Page.Model.Type
type Message = typeof Page.Message.Type
const { children, placements } = Page

const openButton = (h: HtmlBuilder<Message>, kind: string, label: string) =>
  h.button([h.Type('button'), h.Class(styles.button), h.DataAttribute('open', kind), h.OnClick(Page.Message.ClickedOpen({ kind }))], [label])

const view = (model: Model, h: HtmlBuilder<Message>) => ({ title: 'Workbench demo', body: page(model, h) })

const page = (model: Model, h: HtmlBuilder<Message>) =>
  h.div(
    [h.Class(styles.page)],
    [
      h.header(
        [h.Class(styles.toolbar)],
        [
          h.h1([h.Class(styles.title)], ['Workbench demo']),
          openButton(h, 'notes', 'New notes'),
          openButton(h, 'counter', 'New counter'),
          openButton(h, 'about', 'About'),
          h.button([h.Type('button'), h.Class(styles.button), h.DataAttribute('reset', ''), h.OnClick(Page.Message.ClickedReset())], ['Reset layout']),
        ],
      ),
      h.main(
        [h.Class(styles.main)],
        [
          children.workbench.view(model, h, {
            panelView: panel =>
              h.p([h.Class(styles.about), h.DataAttribute('about', panel.id)], ['Drawn by the page: kinds without a hosted body use the shell’s own views.']),
          }),
        ],
      ),
      h.footer(
        [h.Class(styles.status)],
        [
          children.workbench.viewIn('status')(model, h, {
            slot: { name: 'statusbar.items', input: { panels: Object.keys(model.workbench.layout.panels).length } },
          }),
        ],
      ),
    ],
  )

let opened = 0

const openNotes = (model: Model) => {
  opened++
  return children.workbench.helpers.open({ kind: 'notes', params: { topic: `n${opened}` }, title: `Notes n${opened}` })(model)
}

export const application = placements.runtime({
  Model: Page.Model,
  initial: {},
  update: placements.update((model, message) =>
    Match.valueTags(message, {
      ClickedOpen: ({ kind }) => (kind === 'notes' ? openNotes(model) : children.workbench.helpers.open({ kind, params: {} })(model)),
      ClickedReset: () => children.workbench.helpers.reset()(model),
    }),
  ),
  view,
})
