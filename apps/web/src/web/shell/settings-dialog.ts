import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { Dialog } from '@effect/ui-kit'
import { classes, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '../icons.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { ShellChrome, shellStyles } from './chrome.ts'
import { SettingsDialogMessage } from './chrome-parts.ts'
import { ShellMessage, type ShellModel } from './shell-model.ts'

/**
 * Settings opens as a dialog (VS Code's): Expand fills the window, Open as tab moves it into the layout as a Settings
 * panel that splits, moves and docks like any other. The ui-kit dialog keeps the focus inside while open, answers
 * Escape and a press outside, and gives the focus back to what opened it.
 */

const styles = {
  viewport: css.class({ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center' }),
  backdrop: css.class({ position: 'fixed', inset: 0, backgroundColor: 'scrim' }),
  popup: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: 'min(48rem, calc(100vw - 2rem))',
    maxHeight: 'calc(100dvh - 2rem)',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    padding: 3,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    '&[data-expanded="true"]': { maxWidth: 'calc(100vw - 2rem)', height: 'calc(100dvh - 2rem)' },
    // A phone's dialog is the sheet itself: the box a person and an assistive tool read as the dialog has to be the one
    // that covers the screen, which it did not while the sheet alone was the fixed layer and the popup stayed a 50 px
    // card in the middle. Expand has nothing left to grow into on a phone, so the expanded rule does not shrink it.
    phone: {
      position: 'fixed',
      inset: 0,
      maxWidth: '100vw',
      maxHeight: '100dvh',
      padding: 0,
      borderWidth: 0,
      borderRadius: 0,
      '&[data-expanded="true"]': { maxWidth: '100vw', height: '100dvh' },
    },
  }),
  // The dialog's content: a vertical section list beside the shown section on a wide screen, one full-screen list or
  // section on a phone. Capped to the dialog's own height, so the section panel scrolls inside; a phone's sheet fills the
  // popup, which owns the screen.
  sheet: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    minWidth: 0,
    maxHeight: 'calc(100dvh - 48px)',
    overflow: 'hidden',
    phone: {
      boxSizing: 'border-box',
      height: '100%',
      maxHeight: '100dvh',
      paddingInline: 2,
      $raw: { paddingTop: 'max(16px, env(safe-area-inset-top))', paddingBottom: 'max(16px, env(safe-area-inset-bottom))' },
      gap: 1,
    },
  }),
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold' }),
}

const settingsTitleId = 'settings-title'

export const settingsDialog = <M, R>(
  h: Html.H<M>,
  model: ShellModel,
  inputs: { readonly sections: View.Content<M, R>; readonly wrap: (message: ShellMessage) => M },
) => {
  const expanded = model.settingsExpanded
  const wrap = inputs.wrap
  return Dialog(h, {
    props: { open: model.settings.isOpen, id: model.settings.id },
    onEmit: {
      RequestedOpen: () => wrap(ShellMessage.GotSettingsMessage({ message: SettingsDialogMessage.RequestedOpen() })),
      RequestedClose: () => wrap(ShellMessage.GotSettingsMessage({ message: SettingsDialogMessage.RequestedClose() })),
      Settled: () => undefined,
    },
    view: dialog =>
      h.div.attr('data-settings-dialog', '').children(
        // The portal is a zero-size top-layer box; the popup is what a person (and an assistive tool) sees as the dialog,
        // so the popup carries the role and the title, and the portal none (a title part would label the portal).
        dialog.portal(h.dialog.attr('role', 'presentation'))?.children(
          dialog.backdrop(h.div.class(styles.backdrop)),
          dialog.viewport(h.div.class(styles.viewport)).children(
            dialog
              .popup(
                h.div
                  .class(styles.popup)
                  .attr('role', 'dialog')
                  .attr('aria-modal', 'true')
                  .attr('aria-labelledby', settingsTitleId)
                  .attr('data-expanded', String(expanded)),
              )
              .children(
                h.div
                  .class(classes(styles.sheet, phoneTargets))
                  .attr('data-settings-expanded', String(expanded))
                  .children(
                    h.div.class(styles.head).children(
                      h.h2.class(styles.title).attr('id', settingsTitleId).children('Settings'),
                      h.div.class(shellStyles.settingsActions).children(
                        ShellChrome.button(h, {
                          label: expanded ? 'Restore size' : 'Expand',
                          icon: expanded ? 'collapse' : 'expand',
                          variant: 'icon',
                          onClick: wrap(ShellMessage.ToggledSettingsSize()),
                          id: 'settings-expand',
                        }).attr('title', expanded ? 'Restore size' : 'Expand'),
                        ShellChrome.button(h, {
                          label: 'Open as tab',
                          icon: 'tab',
                          variant: 'icon',
                          onClick: wrap(ShellMessage.OpenedSettingsTab()),
                          id: 'settings-as-tab',
                        }).attr('title', 'Open as tab'),
                        // The close button carries the same icon square as Expand and Open as tab: an unstyled one drew a
                        // 24 px dismiss beside two 36 px controls, and 31 px wide under a finger.
                        dialog
                          .close(h.button.attr('type', 'button').class(buttonClasses.icon).attr('aria-label', 'Close settings'))
                          .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
                      ),
                    ),
                    inputs.sections,
                  ),
              ),
          ),
        ),
      ),
  })
}
