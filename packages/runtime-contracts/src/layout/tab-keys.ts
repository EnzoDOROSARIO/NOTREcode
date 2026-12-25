/** The two tab keys, for the layout's key table and the page's shortcut sheet: `installed` works in the installed window only. */
export const tabKeys = [
  { command: 'reopenTab', installed: 'Mod+Shift+T', keys: 'Ctrl+Alt+Shift+T', title: 'Reopen closed tab' },
  { command: 'closeTab', installed: 'Mod+W', keys: 'Ctrl+Alt+W', title: 'Close tab' },
] as const
