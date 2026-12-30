import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** The harness catalog’s whiteboard rows, moved next to the plugin that owns them (composition wave 6c). */
export const entries: ReadonlyArray<Exposure> = [
  { _tag: 'Tool', operation: 'whiteboard.list' },

  { _tag: 'Tool', operation: 'whiteboard.read' },

  { _tag: 'Tool', operation: 'whiteboard.create' },

  { _tag: 'Tool', operation: 'whiteboard.update' },

  { _tag: 'Tool', operation: 'whiteboard.draw' },

  { _tag: 'Tool', operation: 'whiteboard.export' },

  { _tag: 'Tool', operation: 'whiteboard.remove', destructive: true },

  { _tag: 'Tool', operation: 'whiteboard.restore' },

  {
    _tag: 'View',
    operation: 'whiteboard.open',
    reason: 'the Whiteboards panel opens a board to draw on it together; an agent reads it with whiteboard.read and draws with whiteboard.draw',
  },
]
