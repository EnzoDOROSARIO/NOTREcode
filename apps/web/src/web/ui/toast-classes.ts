import { css } from '@notrecode/design/css'

/**
 * The page's toast: what happened and its one action (Undo), in the window's bottom corner (VS Code's notifications,
 * Linear's and DSH's undo toast), gone after a few seconds. The rail's hide and Discover's Enable / Disable draw it.
 */
export const toastClasses = {
  toast: css.class({
    position: 'fixed',
    right: '16px',
    bottom: '16px',
    zIndex: 60,
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    maxWidth: 'calc(100vw - 16px)',
    paddingBlock: 1,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    color: 'fg',
    fontSize: 'sm',
    animation: 'rise 160ms var(--notre-ease-out) both',
    phone: { left: '8px', bottom: '8px' },
  }),
  message: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
}
