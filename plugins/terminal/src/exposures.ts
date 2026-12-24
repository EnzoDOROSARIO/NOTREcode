import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** The harness catalog’s terminal rows, moved next to the plugin that owns them (composition wave 6c). */
export const entries: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: 'terminal.list',
    render: {
      _tag: 'Text',
      lines: [
        {
          each: '',
          lines: ['{name}\t{status}\t{pid|default:-}\t{cwd}'],
          empty: 'no terminals yet; open one from the palette (Terminal) or `notre terminal open`.',
        },
      ],
    },
  },

  { _tag: 'Tool', operation: 'terminal.open', render: { _tag: 'Text', lines: ['{name}\t{status}\t{pid|default:-}\t{cwd}'] } },

  { _tag: 'Tool', operation: 'terminal.input', cli: { positional: ['name', 'data'] } },

  {
    _tag: 'Tool',
    operation: 'terminal.run',
    cli: { positional: ['thread', 'text'] },
    render: { _tag: 'Text', lines: ['{name}\t{status}\t{pid|default:-}\t{cwd}'] },
  },

  { _tag: 'Tool', operation: 'terminal.resize', cli: { positional: ['name'] } },

  { _tag: 'Tool', operation: 'terminal.close', cli: { positional: ['name'] }, render: { _tag: 'Text', lines: ['{name}\t{status}'] } },

  { _tag: 'Internal', operation: 'terminal.follow', reason: 'subscription: the terminal panel streams its screen; processes.logs is the exposed read' },
]
