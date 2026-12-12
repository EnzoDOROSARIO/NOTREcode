import { grabHandle, gripGlyph } from './grip.ts'
import { type KitEntry, kitLayout } from './kit.ts'

export const gripKit: KitEntry = {
  id: 'grip',
  title: 'Grip',
  group: 'Layout',
  source: "import { grabHandle, gripGlyph } from '@notrecode/web-plugin/grip'",
  covers: ['@notrecode/web-plugin/grip'],
  description: 'What a drag starts from (a header, a tile, a row): an open hand under a mouse, a closed one while pressed; the six-dot glyph marks a handle.',
  keywords: ['drag', 'handle', 'reorder', 'cursor'],
  usage: "h.div.class(grabHandle).children(h.span.class(gripGlyph).attr('aria-hidden', 'true'), title)",
  examples: [
    {
      id: 'handle',
      label: 'A row with a grip',
      states: ['default'],
      code: "h.div.class(grabHandle).children(h.span.class(gripGlyph).attr('aria-hidden', 'true'), 'Drag me')",
      render: h => h.div.class(`${kitLayout.row} ${grabHandle}`).children(h.span.class(gripGlyph).attr('aria-hidden', 'true'), 'Drag me'),
    },
  ],
}
