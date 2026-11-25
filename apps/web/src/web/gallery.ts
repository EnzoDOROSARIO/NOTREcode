import { Schema } from 'effect'
import type { Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { Button } from 'foldkit-mixins-ui'
import { classes, truncate } from './design/common.ts'
import { css } from './design/css.ts'
import { icon } from './icons.ts'
import { ButtonStyles, pressable } from './ui/button.ts'
import { Ui } from './ui/parts.ts'

/**
 * The primitives gallery (`/?gallery`): every component of DESIGN.md in its states, with no kernel connection, so a
 * design change is checked on one page in both schemes before it reaches the views. Loaded only on that path.
 */
const Model = Schema.Struct({ pressed: Schema.Number, draft: Schema.String })
type Model = typeof Model.Type

const Message = defineMessageUnion({
  Pressed: {},
  Typed: { value: Schema.String },
})
type Message = typeof Message.Type

const update = (model: Model, message: Message): Update.Return<Model, Message> => {
  if (message._tag === 'Pressed') return { model: { ...model, pressed: model.pressed + 1 } }
  return { model: { ...model, draft: message.value } }
}

const styles = {
  page: css.class({
    boxSizing: 'border-box',
    maxWidth: '960px',
    marginInline: 'auto',
    paddingBlock: 4,
    paddingInline: 3,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    phone: { paddingInline: 2, paddingBlock: 3 },
  }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  row: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  grid: css.class({ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 2 }),
  swatch: css.class({ display: 'flex', alignItems: 'center', gap: 1, fontSize: 'sm', color: 'fg-muted' }),
  code: css.class({
    margin: 0,
    paddingBlock: 1.5,
    paddingInline: 2,
    overflowX: 'auto',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-code',
    fontFamily: 'mono',
    fontSize: 'sm',
    lineHeight: 'code',
  }),
  diffAdd: css.class({ display: 'block', backgroundColor: 'success-subtle', color: 'fg' }),
  diffDel: css.class({ display: 'block', backgroundColor: 'danger-subtle', color: 'fg' }),
  diffCtx: css.class({ display: 'block', color: 'fg-muted' }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, margin: 0, padding: 0, listStyle: 'none' }),
  grow: css.class({ flex: 1, minWidth: 0 }),
  prose: css.class({ margin: 0, maxWidth: '65ch', fontSize: 'base', lineHeight: 'base', color: 'fg' }),
  inlineCode: css.class({ paddingInline: 0.5, borderRadius: 'xs', backgroundColor: 'bg-muted', fontFamily: 'mono', fontSize: 'code' }),
}

const section = (title: string, children: ReadonlyArray<Html>, h: HtmlBuilder<Message>): Html =>
  h.section([h.Class(styles.section), h.AriaLabel(title)], [h.h2([h.Class(Ui.sectionTitle)], [title]), ...children])

const buttonOf = (label: string, style: (typeof ButtonStyles)[keyof typeof ButtonStyles], h: HtmlBuilder<Message>, disabled = false): Html =>
  Button.view({ label, style, disabled, onClick: Message.Pressed(), attributes: { button: [h.Class(pressable)] } }, h)

const view = (model: Model, h: HtmlBuilder<Message>) => ({
  title: 'Gallery · maocode',
  body: h.main(
    [h.Id('gallery'), h.Class(styles.page)],
    [
      h.h1([h.Class(Ui.viewTitle)], ['Primitives']),
      section(
        'Buttons',
        [
          h.div(
            [h.Class(styles.row)],
            [
              buttonOf('Approve', ButtonStyles.primary, h),
              buttonOf('Reject', ButtonStyles.secondary, h),
              buttonOf('Next step', ButtonStyles.accent, h),
              buttonOf('Cancel', ButtonStyles.ghost, h),
              buttonOf('Remove plugin', ButtonStyles.danger, h),
              buttonOf('Disabled', ButtonStyles.primary, h, true),
              Button.view(
                {
                  label: 'Search',
                  icon: icon('search', h),
                  style: ButtonStyles.icon,
                  onClick: Message.Pressed(),
                  attributes: { button: [h.Class(pressable)] },
                },
                h,
              ),
            ],
          ),
          h.p([h.Class(Ui.meta), h.Id('gallery-pressed')], [`pressed ${model.pressed}`]),
        ],
        h,
      ),
      section(
        'Fields',
        [
          h.div(
            [h.Class(styles.grid)],
            [
              Ui.field(
                {
                  id: 'gallery-name',
                  label: 'Device name',
                  control: h.input([
                    h.Id('gallery-name'),
                    h.Class(Ui.input),
                    h.Value(model.draft),
                    h.Placeholder('Phone'),
                    h.OnInput(value => Message.Typed({ value })),
                  ]),
                },
                h,
              ),
              Ui.field(
                {
                  id: 'gallery-port',
                  label: 'Poll interval',
                  control: h.input([h.Id('gallery-port'), h.Class(Ui.input), h.Value('20'), h.AriaInvalid(true)]),
                  error: 'Use at least 50 ms, or unset it to go back to 250 ms',
                },
                h,
              ),
              Ui.field(
                {
                  id: 'gallery-model',
                  label: 'Model',
                  control: h.select([h.Id('gallery-model'), h.Class(Ui.select)], [h.option([], ['scripted/default']), h.option([], ['scripted/alt'])]),
                },
                h,
              ),
              Ui.field(
                {
                  id: 'gallery-json',
                  label: 'Probation',
                  control: h.textarea([h.Id('gallery-json'), h.Class(Ui.textarea), h.Value('{ "windowSeconds": 120 }')]),
                },
                h,
              ),
            ],
          ),
        ],
        h,
      ),
      section(
        'Badges, Ui.dots and keycaps',
        [
          h.div(
            [h.Class(styles.row)],
            [
              Ui.badge('2 unread', 'accent', h),
              Ui.badge('Done', 'success', h),
              Ui.badge('Needs approval', 'warning', h),
              Ui.badge('Failed', 'danger', h),
              Ui.badge('Off', 'neutral', h),
            ],
          ),
          h.div(
            [h.Class(styles.row)],
            (['neutral', 'accent', 'success', 'warning', 'danger', 'live'] as const).map(tone =>
              h.span([h.Class(styles.swatch)], [h.span([h.Class(Ui.dots[tone])], []), tone]),
            ),
          ),
          h.div([h.Class(styles.row)], [Ui.kbd(['⌘', 'K'], h), Ui.kbd(['Enter'], h), Ui.kbd(['Esc'], h), Ui.kbd(['⇧', 'Enter'], h)]),
        ],
        h,
      ),
      section(
        'Cards',
        [
          h.div(
            [h.Class(styles.grid)],
            [
              h.article(
                [h.Class(classes(Ui.card, Ui.cardTones.warning))],
                [
                  h.h3([h.Class(Ui.cardTitle)], ['Allow Demo write?']),
                  h.pre([h.Class(styles.code)], ['{ "text": "hello" }']),
                  h.p([h.Class(Ui.cardMeta)], ['default wants to run demo.write; approve to let the turn continue']),
                  h.div([h.Class(Ui.cardActions)], [buttonOf('Reject', ButtonStyles.secondarySm, h), buttonOf('Approve', ButtonStyles.primarySm, h)]),
                ],
              ),
              h.article(
                [h.Class(classes(Ui.card, Ui.cardTones.accent))],
                [h.h3([h.Class(Ui.cardTitle)], ['Review ready']), h.p([h.Class(Ui.cardMeta)], ['3 files changed, 2 comments'])],
              ),
            ],
          ),
        ],
        h,
      ),
      section(
        'List rows',
        [
          h.ul(
            [h.Class(styles.list)],
            [
              h.li(
                [],
                [
                  h.a(
                    [h.Href('#'), h.Class(Ui.listRow), h.AriaCurrent('true')],
                    [h.span([h.Class(styles.grow)], ['Fix the login cookie path']), h.span([h.Class(Ui.meta)], ['now'])],
                  ),
                ],
              ),
              h.li(
                [],
                [
                  h.a(
                    [h.Href('#'), h.Class(Ui.listRow)],
                    [h.span([h.Class(styles.grow)], ['Release notes for 0.4']), Ui.badge('2', 'accent', h), h.span([h.Class(Ui.meta)], ['3h'])],
                  ),
                ],
              ),
              h.li(
                [],
                [
                  h.a(
                    [h.Href('#'), h.Class(Ui.listRow)],
                    [h.span([h.Class(classes(styles.grow, truncate))], ['Aleksandra Wiśniewska-Kowalczyk’s very long thread title that must truncate'])],
                  ),
                ],
              ),
            ],
          ),
        ],
        h,
      ),
      section(
        'Code, diff and prose',
        [
          h.p(
            [h.Class(styles.prose)],
            ['The helper lives in ', h.code([h.Class(styles.inlineCode)], ['src/add.ts']), ' and adds two numbers; the test covers the overflow case.'],
          ),
          h.pre([h.Class(styles.code)], ['export const add = (a: number, b: number) => a + b']),
          h.pre(
            [h.Class(styles.code)],
            [
              h.span([h.Class(styles.diffCtx)], ['  const path = "/"']),
              h.span([h.Class(styles.diffDel)], ['- cookie.path = "/api"']),
              h.span([h.Class(styles.diffAdd)], ['+ cookie.path = path']),
            ],
          ),
        ],
        h,
      ),
      section(
        'Empty, loading and error',
        [
          Ui.emptyState(
            { title: 'No threads yet', text: 'A thread starts with its first message.', action: buttonOf('New thread', ButtonStyles.secondarySm, h) },
            h,
          ),
          Ui.loadingRows(3, h),
          Ui.errorNotice({ message: 'The connection closed.', recovery: 'Restart `pnpm run dev`, then reload this page.' }, h),
        ],
        h,
      ),
    ],
  ),
})

export const galleryApplication = {
  Model,
  init: (): Update.Return<Model, Message> => ({ model: { pressed: 0, draft: '' } }),
  update,
  view,
}
