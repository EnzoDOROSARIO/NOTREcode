import { iconMasks } from './icons.ts'
import { type KitEntry, kitLayout } from './kit.ts'

export const iconsKit: KitEntry = {
  id: 'icons',
  title: 'Icons',
  group: 'Display',
  source: "import { iconMasks } from '@notrecode/web-plugin/icons'",
  covers: ['@notrecode/web-plugin/icons'],
  description:
    "The page's 16 px glyphs as masks painted in the text colour of where they sit. Decorative ones are aria-hidden; an icon-only control names itself.",
  keywords: ['glyph', 'svg', 'mask', 'symbol'],
  usage: "h.span.class(iconMasks.search).attr('aria-hidden', 'true')",
  examples: [
    {
      id: 'all',
      label: 'Every glyph',
      states: ['default'],
      code: "h.span.class(iconMasks.search).attr('aria-hidden', 'true')",
      render: h =>
        h.div
          .class(kitLayout.grid)
          .children(
            ...Object.entries(iconMasks).map(([name, mask]) =>
              h.div.key(name).class(kitLayout.cell).children(h.span.class(mask).attr('aria-hidden', 'true'), h.span.class(kitLayout.cut).children(name)),
            ),
          ),
    },
  ],
}
