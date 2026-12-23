import { type KitEntry, kitLayout } from './kit.ts'
import { Ui } from './parts.ts'

const tones = ['neutral', 'accent', 'success', 'warning', 'danger'] as const

export const partsKit: KitEntry = {
  id: 'parts',
  title: 'View primitives',
  group: 'Layout',
  source: "import { Ui } from '@notrecode/web-plugin/parts'",
  covers: ['@notrecode/web-plugin/parts'],
  description: 'The class strings a view puts on its own elements: badge, card, field, list row, key cap, and the empty, error and loading states.',
  keywords: ['badge', 'card', 'field', 'input', 'row', 'kbd', 'skeleton', 'empty state'],
  usage: 'h.div.class(Ui.card).children(h.h3.class(Ui.cardTitle).children(title), h.p.class(Ui.cardMeta).children(meta))',
  examples: [
    {
      id: 'badges',
      label: 'Badges',
      states: ['variant'],
      code: "h.span.class(Ui.badgeTones.success).children('success')",
      render: h => h.div.class(kitLayout.row).children(...tones.map(tone => h.span.class(Ui.badgeTones[tone]).children(tone))),
    },
    {
      id: 'card',
      label: 'Card',
      states: ['default'],
      code: "h.div.class(Ui.card).children(h.h3.class(Ui.cardTitle).children('Release'), h.p.class(Ui.cardMeta).children('Waits for an answer'))",
      render: h => h.div.class(Ui.card).children(h.h3.class(Ui.cardTitle).children('Release'), h.p.class(Ui.cardMeta).children('Waits for an answer')),
    },
    {
      id: 'fields',
      label: 'Fields: text, disabled, refused, several lines',
      states: ['default', 'disabled', 'error'],
      code: "h.label.class(Ui.fieldBox).children(h.span.class(Ui.fieldLabel).children('Name'), h.input.class(Ui.input))",
      render: h =>
        h.div
          .class(kitLayout.stack)
          .children(
            h.label.class(Ui.fieldBox).children(h.span.class(Ui.fieldLabel).children('Name'), h.input.class(Ui.input).attr('placeholder', 'build-box')),
            h.label.class(Ui.fieldBox).children(h.span.class(Ui.fieldLabel).children('Address'), h.input.class(Ui.input).attr('disabled', '')),
            h.label
              .class(Ui.fieldBox)
              .children(
                h.span.class(Ui.fieldLabel).children('Port'),
                h.input.class(Ui.input).attr('aria-invalid', 'true'),
                h.span.class(Ui.fieldError).children('Enter a number from 1 to 65535.'),
              ),
            h.label.class(Ui.fieldBox).children(h.span.class(Ui.fieldLabel).children('Script'), h.textarea.class(Ui.textarea)),
          ),
    },
    {
      id: 'rows',
      label: 'List rows and a key cap',
      states: ['default', 'selected'],
      code: "h.div.class(Ui.listRow).attr('aria-current', 'true').children('Threads')",
      render: h =>
        h.div
          .class(kitLayout.stack)
          .children(
            h.div.class(Ui.listRow).attr('aria-current', 'true').children('Threads', h.kbd.class(Ui.kbdKey).children('T')),
            h.div.class(Ui.listRow).children('Runs'),
          ),
    },
    {
      id: 'states',
      label: 'Empty, failed, loading',
      states: ['empty', 'error', 'loading'],
      code: "h.div.class(Ui.stateBox).children(h.p.class(Ui.stateTitle).children('No runs'), h.p.class(Ui.stateText).children('Send a message to start one.'))",
      render: h =>
        h.div.class(kitLayout.stack).children(
          h.div.class(Ui.stateBox).children(h.p.class(Ui.stateTitle).children('No runs'), h.p.class(Ui.stateText).children('Send a message to start one.')),
          h.div.class(Ui.errorBox).children('The server did not answer.', h.p.class(Ui.errorRecovery).children('Start it with notre serve.')),
          h.div
            .class(Ui.skeletonStack)
            .attr('aria-label', 'Loading')
            .children(...Ui.skeletonWidths.map(width => h.div.class(`${Ui.skeletonBar} ${width}`))),
        ),
    },
  ],
}
