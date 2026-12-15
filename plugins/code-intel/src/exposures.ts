import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** The harness catalog’s code-intel rows, moved next to the plugin that owns them (composition wave 6c). */
export const entries: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: 'code.diagnostics',
    cli: { capabilities: ['tools', 'code-intel'], flags: { paths: 'file' }, positional: ['paths'] },
    render: {
      _tag: 'Text',
      lines: [
        { each: 'diagnostics', lines: ['{file}:{line}:{col}\t{severity}\t{message}'] },
        '[[{diagnostics|count|map:0=1,*=|guard}{checked|count|unless:0|guard}no diagnostics in {checked|count} file(s).]]',
        { status: '{truncated|yes:more diagnostics than the cap; fix these first.}' },
        { each: 'unchecked', lines: [{ status: 'unchecked {file}: {reason}' }] },
      ],
    },
  },

  { _tag: 'Tool', operation: 'code.symbols' },

  { _tag: 'Tool', operation: 'code.renamePreview' },

  { _tag: 'Tool', operation: 'code.rename' },

  { _tag: 'Tool', operation: 'code.actions' },

  { _tag: 'Tool', operation: 'code.applyAction' },
]
