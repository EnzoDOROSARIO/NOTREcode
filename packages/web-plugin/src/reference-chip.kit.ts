import { Html } from '@effect/ui/html'
import { UiSchema } from '@effect/ui'
import { Schema } from 'effect'
import { iconMasks } from './icons.ts'
import { KitAction, type KitEntry, kitLayout } from './kit.ts'
import { refCardChip } from './ref-card-chip.ts'
import { chipStyles } from './reference-chip.ts'

const Message = UiSchema.TaggedEnum({ Toggled: { open: Schema.Boolean }, Pressed: {} })

const RefCard = Html.component({
  name: 'KitRefCardDemo',
  props: Schema.Struct({}),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  events: KitAction,
}).make({
  init: () => ({ open: false }),
  update: {
    Toggled: ($, { open }) => $.evolve({ open }).emit(KitAction.Acted({ label: open ? 'Opened' : 'Closed' })),
    Pressed: $ => $.emit(KitAction.Acted({ label: 'Pressed' })),
  },
  view: (h, model) =>
    refCardChip(h, {
      key: 'kit-ref-card',
      open: model.open,
      attr: 'data-kit-ref',
      id: 'land-4127',
      label: 'Fix the empty board',
      state: 'red',
      glyph: '✕',
      ariaLabel: 'Land: Fix the empty board, red',
      title: 'Fix the empty board',
      facts: [
        { label: 'State', value: 'Red' },
        { label: 'First red', value: 'board.test.ts', danger: true },
      ],
      clicked: Message.Pressed(),
      requestedOpen: Message.Toggled({ open: true }),
      requestedClose: Message.Toggled({ open: false }),
    }),
})

export const referenceChipKit: KitEntry = {
  id: 'reference-chip',
  title: 'Reference chip',
  group: 'Display',
  source: "import { refCardChip } from '@notrecode/web-plugin/ref-card-chip'",
  covers: ['@notrecode/web-plugin/reference-chip', '@notrecode/web-plugin/ref-card-chip'],
  description: 'A thing named in running text (a file, a run, a land): accent text in the line, a tint on hover, its facts in a hover card.',
  keywords: ['mention', 'link', 'inline', 'hover card', 'reference'],
  usage: "refCardChip(h, { key, open, attr: 'data-ask-chip', id, label, state, glyph, ariaLabel, title, facts, clicked, requestedOpen, requestedClose })",
  examples: [
    {
      id: 'states',
      label: 'In a sentence: at rest, pending, gone',
      states: ['default', 'loading', 'error'],
      code: "h.button.attr('type', 'button').class(chipStyles.chip).attr('data-state', 'gone').children(h.span.class(chipStyles.label).children(name))",
      render: (h, act) =>
        h.p.children(
          'See ',
          ...['ready', 'pending', 'gone'].flatMap(state => [
            h.button
              .attr('type', 'button')
              .class(chipStyles.chip)
              .attr('data-state', state)
              .on('click', act(`Pressed ${state}`))
              .children(
                h.span.class(`${chipStyles.icon} ${iconMasks.file}`).attr('aria-hidden', 'true'),
                h.span.class(chipStyles.label).children(`${state}.ts`),
              ),
            ' ',
          ]),
        ),
    },
    {
      id: 'long',
      label: 'A long name cuts at 240 px',
      states: ['long'],
      code: 'h.span.class(chipStyles.label).children(longName)',
      render: (h, act) =>
        h.div
          .class(kitLayout.row)
          .children(
            h.button
              .attr('type', 'button')
              .class(chipStyles.chip)
              .on('click', act('Pressed'))
              .children(h.span.class(chipStyles.label).children('a thread whose title goes on for much longer than one line allows')),
          ),
    },
    {
      id: 'card',
      label: 'Rest on it for its card',
      states: ['open'],
      code: "refCardChip(h, { key, open: model.open, attr: 'data-land-chip', id: 'land-4127', label: 'Fix the empty board', state: 'red', glyph: '✕', ariaLabel, title, facts: [{ label: 'State', value: 'Red' }], clicked, requestedOpen, requestedClose })",
      render: (h, act) => RefCard(h, { key: 'kit-ref-card-demo', props: {}, onEmit: event => act(event.label) }),
    },
  ],
}
