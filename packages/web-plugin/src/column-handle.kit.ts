import { ColumnHandle } from './column-handle.ts'
import { type KitEntry, kitLayout } from './kit.ts'

/**
 * The width handle a column of the page draws on its edge: the Files panel's tree column, a panel page's centred page
 * and the thread panel's conversation column (`apps/web/src/web/views/column-handle-component.ts`).
 */
export const columnHandleKit: KitEntry = {
  id: 'column-handle',
  title: 'Width handle',
  group: 'Layout',
  source: "import { ColumnHandle } from '@notrecode/web-plugin/column-handle'",
  covers: ['@notrecode/web-plugin/column-handle'],
  description:
    'The one width handle: a separator on a column’s edge, dragged, nudged with the arrow keys and reset with a double-click or Home; `anchor` says which edge the width grows from.',
  keywords: ['resize', 'width', 'separator', 'split', 'drag', 'column', 'sidebar', 'tree'],
  props: [
    { name: 'id', type: 'string', description: 'The element id.' },
    { name: 'width', type: 'number', description: 'The width the column carries now, and what `aria-valuenow` says.' },
    { name: 'min', type: 'number', description: 'The narrowest it may be dragged or nudged to.' },
    { name: 'max', type: 'number', description: 'The widest, and the cap of a drag in a box measured as nothing.' },
    { name: 'scope', type: 'string', description: 'The element the column sits in, as a selector (`[data-files-panel]`).' },
    { name: 'track', type: 'string | null', description: 'Inside `scope`, the box measured when it is not the scope itself; `null` is the scope.' },
    {
      name: 'anchor',
      type: "'centre' | 'start'",
      description: 'A centred column (its width is twice the distance from the centre), or one hanging from the box’s start edge.',
    },
    { name: 'label', type: 'string', description: 'Its name for assistive technology.' },
    { name: 'tip', type: 'string', description: 'What the pointer shows on it.' },
  ],
  usage:
    "ColumnHandle(h, { props: { id: 'files-tree-handle', width, min: 180, max: 560, scope: '[data-files-panel]', track: null, anchor: 'start', label: 'File tree width', tip: 'Drag to widen or narrow the file tree; double-click to reset' }, onEmit })",
  examples: [
    {
      id: 'start',
      label: 'A column hanging from its start edge',
      states: ['default'],
      code: "ColumnHandle(h, { props: { id, width: 260, min: 180, max: 560, scope: '[data-wb-body]', track: null, anchor: 'start', label: 'Column width', tip }, onEmit })",
      render: (h, act) =>
        h.div.class(kitLayout.row).children(
          h.div
            .style({
              position: 'relative',
              width: '260px',
              height: '96px',
              borderRightWidth: '1px',
              borderRightStyle: 'solid',
              borderRightColor: 'var(--notre-color-border)',
            })
            .children(
              ColumnHandle(h, {
                key: 'kit-column-handle-start',
                props: {
                  id: 'kit-column-handle-start',
                  width: 260,
                  min: 180,
                  max: 560,
                  scope: '[data-wb-body]',
                  track: null,
                  anchor: 'start',
                  label: 'Column width',
                  tip: 'Drag, nudge with the arrows, or double-click to reset',
                },
                onEmit: event => act(`Resized to ${event.width === null ? 'the default' : `${event.width}px`}`),
              }),
            ),
        ),
    },
  ],
}
