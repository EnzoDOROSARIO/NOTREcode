import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { Match } from 'effect'
import { classes } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { overlayStyles } from '../views/overlay-styles.ts'
import type { PaletteCommand } from '@notrecode/web-plugin/palette-command'
import type { PaletteContext, PaletteState } from '../views/palette.ts'
import { PaletteChild } from './children.ts'

/**
 * The palette's frame (`views/palette.ts`'s `paletteView`, translated): the backdrop, the dialog, the body and the
 * plugin slot under it. The body (`palette-component.ts`) is a child keyed by the shell's revision, so a command that
 * reseeds an open palette (a typed query, a tool's form, a refusal to show) mounts it afresh with that seed.
 */

const styles = {
  panel: css.class({
    position: 'absolute',
    top: '11dvh',
    left: '50%',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    // Linear's 640 at a laptop's 1280 (Raycast 750, VS Code 600), half the window up to 720 on a wide screen.
    width: 'min(clamp(560px, 50vw, 720px), calc(100vw - 32px))',
    maxHeight: 'min(480px, calc(100dvh - 120px))',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'palette',
    transform: 'translateX(-50%)',
    phone: { top: '8px', right: '8px', left: '8px', width: 'auto', maxHeight: '82dvh', transform: 'none' },
  }),
  /** A row's actions on a phone: a sheet from the bottom edge, under the thumb that long-pressed the row (iOS's menus). */
  sheet: css.class({ phone: { top: 'auto', bottom: '8px' } }),
  /** The body's host passes the panel's column on, so the rows scroll inside the dialog. */
  host: css.class({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }),
}

export interface PaletteFrameInputs<M, R> {
  readonly palette: PaletteState
  readonly context: PaletteContext
  /** A phone draws a row's actions as a bottom sheet. */
  readonly phone: boolean
  readonly onClose: M
  readonly onRan: (command: PaletteCommand) => M
  /**
   * The highlight moved onto a row that previews what it would run, or off it (the theme quick pick): the shell paints it
   * or puts the page back (`ShellAction.preview`).
   */
  readonly onPreview: (event: { readonly _tag: 'Previewed' | 'Unpreviewed'; readonly command: PaletteCommand }) => M
  /** Plugin controls (`palette.actions`), drawn under the rows; omitted when nothing is contributed. */
  readonly pluginActions: View.Content<M, R> | null
}

export const paletteFrame = <M, R>(h: Html.H<M>, inputs: PaletteFrameInputs<M, R>) => {
  const key = `palette:${String(inputs.palette.open)}:${inputs.palette.revision}`
  if (!inputs.palette.open) return h.div.key(key).attr('hidden', '')
  return h.div
    .key(key)
    .attr('id', 'palette-layer')
    .class(overlayStyles.layer)
    .children(
      h.div.class(overlayStyles.dimmedBackdrop).attr('aria-hidden', 'true').on('click', inputs.onClose),
      h.div
        .attr('id', 'palette')
        .class(classes(styles.panel, inputs.palette.objectOnly && styles.sheet))
        .attr('role', 'dialog')
        .attr('aria-label', inputs.palette.objectOnly ? 'Row actions' : 'Commands')
        .attr('data-object', inputs.palette.object === null ? undefined : inputs.palette.object.kind)
        .children(
          h.div
            .attr('id', 'palette-island')
            .class(styles.host)
            .children(
              PaletteChild(h, {
                key,
                props: {
                  query: inputs.palette.query,
                  tool: inputs.palette.tool,
                  error: inputs.palette.error,
                  context: inputs.context,
                  object: inputs.palette.object,
                  objectOnly: inputs.palette.objectOnly,
                  sheet: inputs.palette.objectOnly && inputs.phone,
                  capture: inputs.palette.capture,
                },
                onEmit: event =>
                  Match.typeTags<typeof event, M>()({
                    Closed: () => inputs.onClose,
                    Ran: event => inputs.onRan(event.command),
                    Previewed: event => inputs.onPreview(event),
                    Unpreviewed: event => inputs.onPreview(event),
                  })(event),
              }),
            ),
          inputs.pluginActions,
        ),
    )
}
