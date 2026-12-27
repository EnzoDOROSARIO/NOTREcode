import { css } from '@notrecode/design/css'

/**
 * The anchored panel a small add-flow hangs in from the control that opened it (owner round 37 #7, the composer's MCP
 * servers popover): nothing dims a desktop page, a phone gets a bottom sheet over a scrim, a header with the title and ✕,
 * a body that scrolls in the room the positioning leaves, and a footer with the one action. Add a machine… and Clone a
 * repository… draw it with the kit's Popover. Its own module, so only the lazy popovers load it.
 */
export const anchoredPanel = {
  layer: css.class({ position: 'fixed', inset: 0, pointerEvents: 'none', phone: { backgroundColor: 'backdrop', pointerEvents: 'auto' } }),
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    width: 'min(420px, calc(100vw - 24px))',
    maxHeight: 'min(70vh, 36rem, var(--available-height, 36rem))',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    phone: {
      position: 'fixed',
      right: 0,
      left: 0,
      bottom: 0,
      width: 'auto',
      maxHeight: '85dvh',
      borderBottomWidth: 0,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      $raw: { paddingBottom: 'env(safe-area-inset-bottom)' },
    },
  }),
  /** The bar on top of a phone's sheet, for a panel tall enough to be pushed away; a wide page draws none. */
  handle: css.class({
    display: 'none',
    phone: {
      display: 'block',
      flex: 'none',
      width: '36px',
      height: '4px',
      marginInline: 'auto',
      marginTop: 1,
      borderRadius: 'full',
      backgroundColor: 'border-strong',
    },
  }),
  header: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1.5,
    paddingBlock: 1,
    paddingLeft: 2,
    paddingRight: 1,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  title: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'semibold', color: 'fg' }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 2, minHeight: 0, overflowY: 'auto', padding: 2 }),
  footer: css.class({
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 1,
    padding: 1.25,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    phone: { '& > button': { width: '100%' } },
  }),
}
