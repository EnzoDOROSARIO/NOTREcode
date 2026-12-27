import type { Html } from '@effect/ui/html'
import { anchoredPanel } from './anchored-panel.ts'
import { classes } from './design.ts'
import { phoneLookCss } from './phone-look-css.ts'
import { phoneLookStore } from './phone-look.ts'
import { isPhoneViewport, swipeDismiss } from './swipe-dismiss.ts'

const styleId = 'notre-phone-look'

const sheet = {
  swipeDismiss,
  /** The bar on top of a sheet; pulled down, it closes the sheet. */
  handle: <M>(h: Html.H<M>, onDismiss: () => M) =>
    h.div.class(classes(anchoredPanel.handle, 'look-sheet-handle')).attr('aria-hidden', 'true').onMount(swipeDismiss(onDismiss)),
  /** The dimmed page behind a sheet whose popup a Combobox or a Menu owns. */
  backdropClass: 'look-sheet-backdrop',
}

/** The look's own chunk (`phone-look.ts` loads it): nothing else may import this module, or its code joins the first load. */
export const phoneLookParts = {
  /** Puts the look on the page or takes it off, and keeps which for this browser's next load. The rules are written once: they match only under the attribute. */
  wear: (on: boolean): void => {
    phoneLookStore.write(on)
    document.documentElement.toggleAttribute('data-phone-look', on)
    if (document.getElementById(styleId) === null)
      document.head.append(Object.assign(document.createElement('style'), { id: styleId, textContent: phoneLookCss }))
  },
  /** What a sheet adds at phone width. */
  sheet: () => (isPhoneViewport() ? sheet : undefined),
}
