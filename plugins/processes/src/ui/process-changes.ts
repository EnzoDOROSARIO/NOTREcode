import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { watchOf } from '@notrecode/web-plugin/followed-watch'
import { processesWatch } from '../contracts.ts'

/**
 * Every change to the processes, unsettled, for a view's live read (`LiveRead` paces it): one started, stopped, exited
 * or was heard of from another machine (`processes.watch`, one stream however many views of the page follow it), or the
 * connection is back after a drop.
 */
// The badge may have heard the first table mark already. Its latest mark starts this view's own read immediately.
export const processChanges = changeEvents({ watch: [watchOf(processesWatch, { retried: true, replay: 'latest' })] })
