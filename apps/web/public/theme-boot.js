// The stored theme on <html> before the first frame: a classic script in <head> runs before the body is parsed, which
// the app's module script does not (the served CSP refuses inline scripts, so it is a file). It mirrors
// `PageTheme.apply` in src/web/theme.ts; the module repaints with the installation's `web.theme` once connected.
;(() => {
  try {
    const theme = JSON.parse(localStorage.getItem('notrecode.theme') ?? 'null')
    const modes = ['system', 'light', 'dark']
    const names = ['default', 'warm', 'contrast']
    if (theme === null || !modes.includes(theme.mode) || !names.includes(theme.name)) return
    const root = document.documentElement
    const scheme = theme.mode === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme.mode
    root.dataset.scheme = scheme
    root.dataset.schemeMode = theme.mode
    if (theme.name !== 'default') root.dataset.theme = theme.name
    root.style.colorScheme = scheme
  } catch {
    // Storage refused or a stale value: the module paints the default and the installation's choice.
  }
})()
