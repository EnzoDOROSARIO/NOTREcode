import { buttonClasses } from './button-classes.ts'
import { closeButton, dialogClasses } from './dialog-chrome.ts'
import type { KitEntry } from './kit.ts'

export const dialogChromeKit: KitEntry = {
  id: 'dialog-chrome',
  title: 'Dialog chrome',
  group: 'Overlays',
  source: "import { dialogClasses, closeButton, closeGlyph } from '@notrecode/web-plugin/dialog-chrome'",
  covers: ['@notrecode/web-plugin/dialog-chrome'],
  description:
    'One frame for every dialog and sheet a view draws itself: the layer and its backdrop, the card, the title row with a ghost × in its corner, and the footer of actions. A bottom sheet on a phone.',
  keywords: ['modal', 'sheet', 'close', 'card', 'footer'],
  props: [
    { name: 'dialogClasses', type: 'layer · backdrop · sheet · head · title · actions · close', description: 'The parts, as class strings.' },
    { name: 'closeButton', type: '(h, { onPress, label? })', description: 'The ghost × button; its name defaults to Close.' },
  ],
  usage:
    'h.div.class(dialogClasses.sheet).children(h.div.class(dialogClasses.head).children(h.h2.class(dialogClasses.title).children(title), closeButton(h, { onPress })), body, h.div.class(dialogClasses.actions).children(…))',
  examples: [
    {
      id: 'card',
      label: 'The card: title, ghost close, body, actions',
      states: ['default'],
      code: "h.div.class(dialogClasses.sheet).children(h.div.class(dialogClasses.head).children(h.h2.class(dialogClasses.title).children('Rename board'), closeButton(h, { onPress: Message.Closed() })), h.p.children('A new title for the board.'), h.div.class(dialogClasses.actions).children(cancel, save))",
      render: (h, act) =>
        h.div
          .class(dialogClasses.sheet)
          .children(
            h.div
              .class(dialogClasses.head)
              .children(h.h2.class(dialogClasses.title).children('Rename board'), closeButton(h, { onPress: act('Pressed Close') })),
            h.p.children('A new title for the board.'),
            h.div
              .class(dialogClasses.actions)
              .children(
                h.button.attr('type', 'button').class(buttonClasses.secondary).on('click', act('Pressed Cancel')).children('Cancel'),
                h.button.attr('type', 'button').class(buttonClasses.primary).on('click', act('Pressed Save')).children('Save'),
              ),
          ),
    },
    {
      id: 'close',
      label: 'The close button alone, named by its label',
      states: ['variant'],
      code: "closeButton(h, { onPress: Message.Closed(), label: 'Close the preview' })",
      render: (h, act) => closeButton(h, { onPress: act('Pressed Close the preview'), label: 'Close the preview' }),
    },
  ],
}
