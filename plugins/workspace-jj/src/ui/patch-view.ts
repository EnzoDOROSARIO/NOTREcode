import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'

/**
 * A git-format patch drawn as DSH's Version control draws one under a revision: monospace lines, added ones green,
 * removed ones red, hunk headers muted, file headers left out (the file row above names the file).
 */

const styles = {
  patch: css.class({
    margin: 0,
    paddingBlock: 0.5,
    overflowX: 'auto',
    maxHeight: '480px',
    overflowY: 'auto',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'code',
  }),
  line: css.class({
    display: 'block',
    paddingInline: 1,
    whiteSpace: 'pre',
    '&[data-line="add"]': { backgroundColor: 'success-subtle', color: 'success-ink' },
    '&[data-line="del"]': { backgroundColor: 'danger-subtle', color: 'danger-ink' },
    '&[data-line="hunk"]': { color: 'fg-muted' },
  }),
}

type LineKind = 'add' | 'del' | 'hunk' | 'context'

const headers = [
  'diff --git ',
  'index ',
  '--- ',
  '+++ ',
  'new file mode',
  'deleted file mode',
  'similarity index',
  'rename from',
  'rename to',
  'old mode',
  'new mode',
]

const kindOf = (line: string): LineKind | null => {
  if (headers.some(header => line.startsWith(header))) return null
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'context'
}

/** The drawn lines of a patch; a file of headers alone (a binary or mode change) says so. */
export const patchView = <M>(h: Html.H<M>, input: { readonly patch: string; readonly truncated: boolean; readonly label: string }) => {
  const drawn = input.patch.split('\n').flatMap(line => {
    const kind = kindOf(line)
    return kind === null ? [] : [{ line, kind }]
  })
  return h.pre
    .attr('data-vcs-patch', input.label)
    .attr('aria-label', input.label)
    .class(styles.patch)
    .children(
      ...(drawn.length === 0 ? [h.span.class(styles.line).attr('data-line', 'hunk').children('No text change (a binary file or a mode change).')] : []),
      ...drawn.map(({ line, kind }) =>
        h.span
          .class(styles.line)
          .attr('data-line', kind)
          .children(line === '' ? ' ' : line),
      ),
      ...(input.truncated ? [h.span.class(styles.line).attr('data-line', 'hunk').children('… cut at 512 KB: open one file to read it whole.')] : []),
    )
}
