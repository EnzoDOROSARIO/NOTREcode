import { headerChip } from './header-chip.ts'
import { iconMasks } from './icons.ts'
import { type KitEntry, kitLayout } from './kit.ts'

export const headerChipKit: KitEntry = {
  id: 'header-chip',
  title: 'Header chip',
  group: 'Actions',
  source: "import { headerChip } from '@notrecode/web-plugin/header-chip'",
  covers: ['@notrecode/web-plugin/header-chip'],
  description:
    "DSH's top-bar chip: the thread header's quiet 28 px control, an icon and a few muted words, a hover fill, a chevron when it opens a list. Status items and the header's plugin chips share it.",
  keywords: ['toolbar', 'status', 'chip', 'header'],
  props: [
    { name: 'chip', type: 'class', description: 'Quiet: no border until hovered.' },
    { name: 'outlined', type: 'class', description: 'With a border at rest.' },
    {
      name: 'split / splitStart / splitEnd',
      type: 'class',
      description: 'A split control: one border around both halves, a hairline between them; the halves draw no border of their own.',
    },
    { name: 'icon', type: 'class', description: 'The 14 px icon box; join a class that sets maskImage.' },
    { name: 'chevron', type: 'class', description: 'The trailing chevron of a chip that opens a list.' },
    { name: 'positioner / popup / entry', type: 'class', description: 'The list it opens.' },
  ],
  usage: "h.button.attr('type', 'button').class(headerChip.chip).children(h.span.class(headerChip.icon, iconMasks.plan).attr('aria-hidden', 'true'), '3 of 5')",
  examples: [
    {
      id: 'quiet',
      label: 'Quiet, outlined, opening a list',
      states: ['variant'],
      code: "h.button.attr('type', 'button').class(headerChip.chip).children(h.span.class(headerChip.icon, iconMasks.plan).attr('aria-hidden', 'true'), '3 of 5 steps')",
      render: (h, act) =>
        h.div
          .class(kitLayout.row)
          .children(
            h.button
              .attr('type', 'button')
              .class(headerChip.chip)
              .on('click', act('Pressed 3 of 5 steps'))
              .children(h.span.class(headerChip.icon, iconMasks.plan).attr('aria-hidden', 'true'), '3 of 5 steps'),
            h.button
              .attr('type', 'button')
              .class(headerChip.outlined)
              .on('click', act('Pressed +12 −3'))
              .children(h.span.class(headerChip.icon, iconMasks.branch).attr('aria-hidden', 'true'), '+12 −3'),
            h.button
              .attr('type', 'button')
              .attr('aria-expanded', 'false')
              .class(headerChip.chip)
              .on('click', act('Pressed main'))
              .children(
                h.span.class(headerChip.icon, iconMasks.folder).attr('aria-hidden', 'true'),
                'main',
                h.span.class(headerChip.chevron).attr('aria-hidden', 'true'),
              ),
          ),
    },
    {
      id: 'open',
      label: 'Open: its list is showing',
      states: ['open'],
      code: "h.button.attr('aria-expanded', 'true').class(headerChip.chip).children(…)",
      render: (h, act) =>
        h.button
          .attr('type', 'button')
          .attr('aria-expanded', 'true')
          .class(headerChip.chip)
          .on('click', act('Pressed main'))
          .children(
            h.span.class(headerChip.icon, iconMasks.folder).attr('aria-hidden', 'true'),
            'main',
            h.span.class(headerChip.chevron).attr('aria-hidden', 'true'),
          ),
    },
  ],
}
