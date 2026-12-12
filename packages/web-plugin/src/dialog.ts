import { makeDialogHost } from '@notrecode/ui-control/dialog'
import { Context, Layer } from 'effect'

/**
 * The page's one dialog surface (`@notrecode/ui-control/dialog`): a view, an island or a plugin's Command asks a question
 * through it and resumes with the decision. The shell draws the open one and settles it through the page commands
 * `page.dialog.answer` (a person) and `page.dialog.choose` (anyone the question allows). One host for the page, so two
 * questions never stack where a person cannot see the first; a plugin module or frame reaches the same host through
 * `api.dialog` (`@notrecode/docklayout`'s plugin bridge).
 */
export const pageDialogs = makeDialogHost()

export class PageDialog extends Context.Service<PageDialog, typeof pageDialogs>()('notrecode/web/PageDialog') {
  /** The page's host, for a component that asks: provided with its other Commands. */
  static readonly layer = Layer.succeed(PageDialog, pageDialogs)
}
