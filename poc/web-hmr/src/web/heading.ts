import type { Html, HtmlBuilder } from 'foldkit/html'

/** The module the HMR proof edits: a plain view function with no state of its own. */
export const headingView = <Message>(h: HtmlBuilder<Message>): Html => h.h1([h.Id('heading')], ['Threads'])
