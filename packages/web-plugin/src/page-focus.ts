/**
 * The thread the page's chrome acts on (the focused thread tab; `''` on the new-thread page or with no thread tab), for
 * any view that follows it without the shell knowing that view, as `PagePanels` gives the page's views. The shell
 * writes it on `<html>` under this attribute, as it writes `data-scheme` and `data-theme`; a view reads it through
 * `FocusedThread` (`./focused-thread`). Its own module, so the page's entry, which only writes it, carries no reader.
 */
export const focusedThreadAttribute = 'data-focused-thread'
