import { pagePart } from '@notrecode/web-plugin/page-part'
import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import type { KernelClient } from '../kernel-client.ts'
import type { HistoryEvent } from './history-menu-view.ts'
import { ShellMessage, type ShellModel } from './shell-model.ts'
import { ShellRead, type Place } from './shell-read.ts'

/**
 * The history list beside Back and Forward (DSH's GUI history dropdown, owner request): a small chevron next to the two
 * arrows opens the places this page showed, newest first, and a row goes back to one. What it lists is the navigation
 * history the arrows walk — `history.back` and `history.forward` step the browser's own entries — recorded as the page
 * writes each place to the address bar (`shell-subscriptions.ts`), so its rows name the entries a person really visited
 * rather than a route the page guessed.
 */

/** How many places the list keeps: a browser's own history menu is a handful, not the whole session. */
const keptVisits = 25

/** `visit` newest first, without a second row for the place already on top (its name may have changed), capped. */
const visited = (visits: ReadonlyArray<ShellModel['history'][number]>, visit: ShellModel['history'][number]) =>
  (visits[0]?.search === visit.search ? [{ ...visit }, ...visits.slice(1)] : [visit, ...visits]).slice(0, keptVisits)

/**
 * What a place is called in the list: Settings, else the thread's title (the thread list's, `threads.watch` keeps it
 * current, and it is the one the entry's address names), else the panel kind's. `''` for a place that names nothing,
 * which is no location to list.
 */
const labelOf = (model: ShellModel, place: Place, kindTitle: (kind: string) => string | undefined): string => {
  if (place.thread === '' && place.panel === '' && place.settings === '') return ''
  if (place.settings !== '') return 'Settings'
  const listed = place.thread === '' ? undefined : model.threadTitles.find(thread => thread.threadId === place.thread)?.title
  if (listed !== undefined && listed !== '') return listed
  const panel = model.panels.layout.panels[place.panel]
  const thread = panel === undefined ? undefined : ShellRead.panelTitle(model, panel)
  if (thread !== undefined && thread !== '') return thread
  return kindTitle(place.view) ?? kindTitle(panel?.kind ?? '') ?? 'The view'
}

/** ui-kit's Menu loads with the first press on the chevron, not with the page (it stays out of the entry chunk). */
const HistoryMenuChild = pagePart('HistoryMenu', () => import('./history-menu-view.ts').then(module => module.HistoryMenuView))

export type HistoryMenuNode = View.Content<ShellMessage, KernelClient> | null

/** The list, against the chevron's id; nothing while it is closed (as the status bar's items popover does). */
const menu = (h: Html.H<ShellMessage>, model: ShellModel): View.Content<ShellMessage, KernelClient> | null =>
  model.historyMenu
    ? HistoryMenuChild(h, {
        key: 'history-menu',
        props: {
          anchor: 'history-menu',
          items: model.history.map(visit => ({ value: visit.search, label: visit.label })),
          here: model.history[0]?.search ?? '',
        },
        onEmit: (event: HistoryEvent) =>
          event._tag === 'Picked' ? ShellMessage.PickedVisit({ search: event.value }) : ShellMessage.ToggledHistoryMenu({ open: false }),
      })
    : null

export class HistoryMenu {
  static readonly keptVisits = keptVisits
  static readonly visited = visited
  static readonly labelOf = labelOf
  static readonly menu = menu
}
