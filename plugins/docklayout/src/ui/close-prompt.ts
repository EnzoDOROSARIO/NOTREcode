import { Component, Mount } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { Effect } from 'effect'
import type { LayoutMessage as Messages, LayoutModel } from './model.ts'

/**
 * The question a costly close asks first (VS Code's and iTerm's "terminate the running process?"): Close closes what the
 * close named, Cancel or Escape keeps it, and Close has the focus, as VS Code's Terminate does. A lazy chunk, fetched the
 * first time a close asks (`view.ts` draws nothing until then), so a page nobody closes a busy view on carries none of it.
 */

const styles = {
  /** The layout dims under the question and takes no press. */
  scrim: css.class({
    position: 'absolute',
    inset: 0,
    zIndex: 60,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 2,
    backgroundColor: 'backdrop',
  }),
  prompt: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    maxWidth: '360px',
    padding: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
  }),
  text: css.class({ margin: 0, color: 'fg', fontSize: 'sm', lineHeight: 'normal' }),
  actions: css.class({ display: 'flex', justifyContent: 'flex-end', gap: 1 }),
}

const FocusClose = Mount.make('LayoutFocusClose', { args: {} }, (node: HTMLElement) => Effect.sync(() => node.focus()).pipe(Effect.as(Component.noop)))

const view = <M>(inputs: {
  readonly h: Html.H<M>
  readonly closing: NonNullable<LayoutModel['closing']>
  readonly wrap: (message: Messages) => M
  /** The layout's Message constructors, lent so this chunk shares no module with the page's first load. */
  readonly messages: typeof Messages
}) => {
  const { h, closing, wrap, messages } = inputs
  return h.div
    .key('close-prompt')
    .class(styles.scrim)
    .children(
      h.div
        .attr('role', 'alertdialog')
        .attr('aria-modal', 'true')
        .attr('aria-labelledby', 'wb-close-prompt-question')
        .attr('data-wb-close-prompt', '')
        .class(styles.prompt)
        .children(
          h.p.attr('id', 'wb-close-prompt-question').class(styles.text).children(closing.question),
          h.div.class(styles.actions).children(
            h.button
              .attr('type', 'button')
              .class(buttonClasses.secondarySm)
              .attr('data-wb-close-cancel', '')
              .on('click', wrap(messages.CancelledClose()))
              .children('Cancel'),
            h.button
              .attr('type', 'button')
              .class(buttonClasses.danger)
              .attr('data-wb-close-confirm', '')
              .onMount(FocusClose())
              .on('click', wrap(messages.ConfirmedClose()))
              .children(closing.panels.length > 1 ? `Close ${closing.panels.length} tabs` : 'Close'),
          ),
        ),
    )
}

export class ClosePrompt {
  static readonly view = view
  static readonly focus = FocusClose
}
