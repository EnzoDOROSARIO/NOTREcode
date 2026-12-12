import { inlineError, phoneTargets, settingsNote, srOnly, truncate } from './design.ts'
import { type KitEntry, kitLayout } from './kit.ts'

export const designKit: KitEntry = {
  id: 'design-utilities',
  title: 'Design utilities',
  group: 'Layout',
  source: "import { truncate, srOnly, inlineError, phoneTargets, classes } from '@notrecode/web-plugin/design'",
  covers: ['@notrecode/web-plugin/design'],
  description:
    'Styles more than one view draws with: one line cut with an ellipsis, words only a screen reader reads, an inline error, 44 px targets on a phone, a settings note.',
  keywords: ['truncate', 'ellipsis', 'screen reader', 'a11y', 'error', 'touch'],
  usage: 'h.span.class(truncate).children(title)',
  examples: [
    {
      id: 'truncate',
      label: 'truncate: one line, cut',
      states: ['long'],
      code: 'h.span.class(truncate).children(title)',
      render: h =>
        h.div
          .class(kitLayout.stack)
          .children(
            h.span
              .class(truncate)
              .children('Aleksandra Wiśniewska-Kowalczyk’s very long thread title that must truncate before it pushes the row wider than the pane'),
          ),
    },
    {
      id: 'inline-error',
      label: 'inlineError: what failed, in danger ink',
      states: ['error'],
      code: "h.p.attr('role', 'alert').class(inlineError).children('Use at least 50 ms, or unset it to go back to 250 ms')",
      render: h => h.p.attr('role', 'alert').class(inlineError).children('Use at least 50 ms, or unset it to go back to 250 ms'),
    },
    {
      id: 'sr-only',
      label: 'srOnly: read, not shown',
      states: ['default'],
      code: "h.span.class(srOnly).children('3 unread')",
      render: h => h.p.class(settingsNote).children('The words after this line are read by a screen reader only.', h.span.class(srOnly).children('3 unread')),
    },
    {
      id: 'phone-targets',
      label: 'phoneTargets: every control 44 px on a phone',
      states: ['size'],
      code: 'h.div.class(phoneTargets).children(h.button…)',
      render: h =>
        h.div
          .class(`${kitLayout.row} ${phoneTargets}`)
          .children(h.button.attr('type', 'button').children('One'), h.button.attr('type', 'button').children('Two')),
    },
  ],
}
