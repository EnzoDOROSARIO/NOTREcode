import { makeDialogHost } from '@maocode/ui-control/dialog'
import { Context, Layer } from 'effect'

/**
 * The page's one dialog surface (`@maocode/ui-control/dialog`): a view or a Command asks a question through it and
 * resumes with the decision, the shell draws the open one (`page-dialog-view.ts`) and settles it through the commands
 * `page.dialog.answer` (a person) and `page.dialog.choose` (anyone the dialog allows). One host for the page, like
 * `pageRegistry`, so two questions never stack where a person cannot see the first.
 */
export const pageDialogs = makeDialogHost()

export class PageDialog extends Context.Service<PageDialog, typeof pageDialogs>()('maocode/web/PageDialog') {
  /** The page's host, for a child that asks: provided with the child's other Commands. */
  static readonly layer = Layer.succeed(PageDialog, pageDialogs)
}
