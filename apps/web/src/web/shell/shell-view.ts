import { Component, type View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import type { Panel } from '@maocode/docklayout/tree'
import { Layouts } from '@maocode/docklayout/tree'
import { LayoutMessage } from '@maocode/docklayout/ui/model'
import type { makeLayoutView } from '@maocode/docklayout/ui/view'
import { ModelChanges } from '@maocode/threads/contracts'
import type { Schema } from 'effect'
import { classes, phoneTargets, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { shellChannel } from '../effect-ui/shell-channel.ts'
import { islands } from '../effect-ui/islands.ts'
import { EmptyActions } from '../empty-actions.ts'
import { scopedId, withIdScope } from '../id-scope.ts'
import { iconMasks } from '../icons.ts'
import { providerIcon } from '@maocode/web-plugin/provider-icon'
import type { KernelClient } from '../kernel-client.ts'
import { viewer } from '../viewer.ts'
import { maxPending } from '../views/attachments.ts'
import { connectionNotice } from '../views/connection-notice.ts'
import type { PaletteContext } from '../views/palette.ts'
import { pickerChannel } from '../views/picker-facts.ts'
import {
  BudgetsChild,
  ConfigChild,
  DraftChild,
  islandChild,
  OnboardingChild,
  PickerChild,
  SetupNoticeChild,
  PluginManagerChild,
  PluginsChild,
  ProfilesChild,
  ShortcutsChild,
  ThreadListChild,
  TracesChild,
  UsageChild,
} from './children.ts'
import { type CommandItem, ShellChrome, shellStyles } from './chrome.ts'
import {
  BudgetsMessage,
  IslandHostMessage,
  OnboardingMessage,
  PluginManagerMessage,
  PluginsMessage,
  ProfilesMessage,
  SettingsDialogMessage,
  ShortcutsMessage,
  ThreadListMessage,
  TracesMessage,
  UsageMessage,
} from './chrome-parts.ts'
import { PanelBadgeCounts } from './panel-badges.ts'
import { RailOrganize } from './rail-organize.ts'
import { paletteFrame } from './palette-frame.ts'
import { draftKind } from './plugin-contributions.ts'
import { makeRegion, ShellRegions } from './regions.ts'
import { SettingsSectionsPart } from './settings-sections-part.ts'
import { TabMenu } from './tab-menu.ts'
import { type ShellBodyRequirements, type ShellRegistry, shellKinds, shellSlots } from './shell-layout.ts'
import { ShellMessage, type ShellModel } from './shell-model.ts'
import { ShellRead } from './shell-read.ts'
import { sidebarView } from './sidebar.ts'
import { type ThreadPanelModel, ThreadPanelPart } from './thread/thread-panel-part.ts'
import type { ThreadRegionName } from './thread/thread-regions.ts'

/**
 * The Effect UI shell root's view (`main.ts`'s `view`): the phone's drawer, the WebMCP strip, the layout with the
 * shell's own panel kinds, Settings, the board, the picker, the palette and the `?` sheet. Every view that was an island
 * is a child here, with the props and events its island host passed.
 */

type H = Html.H<ShellMessage>
type Content = View.Content<ShellMessage, KernelClient>

/** The WebMCP strip (`webmcp-strip.ts`): its own chunk, loaded with the pairing that draws it. */
const WebMcpStripChild = Component.lazy('WebMcpStrip', () => import('./webmcp-strip.ts').then(module => module.WebMcpStrip))

/**
 * The Settings dialog's frame (`settings-dialog.ts`): its own chunk, loaded with the first open. The sections stay the
 * shell's content (the `sections` slot), so the frame can move out of the page without them.
 */
const PageDialogChild = Component.lazy('PageDialog', () => import('./page-dialog-view.ts').then(module => module.PageDialogView))
const TipsHostChild = Component.lazy('TipsHost', () => import('./tips-host.ts').then(module => module.TipsHost))
const RailUndo = Component.lazy('RailUndo', () => import('../views/rail-undo-toast.ts').then(module => module.RailUndo))
const SettingsDialogChild = Component.lazy('SettingsDialog', () => import('./settings-dialog.ts').then(module => module.SettingsDialog))

const identity = (message: ShellMessage) => message
/** Whether the right side area holds a panel and shows it: DSH's top bar toggle says Hide then. */
const rightDockOpen = (model: ShellModel) => {
  const right = Layouts.docksOf(model.panels.layout).right
  return right.group !== null && !right.collapsed
}

const toPanels = (message: Parameters<typeof ShellMessage.GotPanelsMessage>[0]['message']) => ShellMessage.GotPanelsMessage({ message })

const styles = {
  /** The thread list fills the panel it is drawn in: its host passes the column on. */
  threadListHost: css.class({ display: 'flex', flex: 1, flexDirection: 'column', minHeight: 0, minWidth: 0 }),
  seat: css.class({ display: 'contents' }),
  settingsSubhead: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  /**
   * What `shellStyles.main` puts on the work area's own children. Those are now a region's items, and a region and its
   * items are `display: contents` wrappers, so the rule follows both wrappers down to the boxes it still styles.
   */
  mainRegions: css.class({
    '& > [data-ui-region] > [data-ui-item] > *': { flex: 1, width: '100%', minWidth: 0, minHeight: 0 },
    '& > [data-ui-region] > [data-ui-item] > [data-webmcp-pairing]': { flex: '0 0 auto' },
    '& > [data-ui-region] > [data-ui-item] > #connection-notice': { flex: '0 0 auto' },
  }),
}

export interface ShellViewOptions {
  readonly registry: ShellRegistry
  readonly layoutView: ReturnType<typeof makeLayoutView<ShellBodyRequirements>>
}

export const makeShellView = (options: ShellViewOptions) => {
  const { registry, layoutView } = options

  /** A slot's items, drawn by the layout (`contributeUi`); a slot nothing fills draws nothing. */
  const filled = (name: string) => registry.slotItems(name).length > 0
  const slot = (h: H, model: ShellModel, input: { readonly name: string; readonly input: Panel['params']; readonly key?: string; readonly item?: string }) =>
    layoutView(h, model.panels, { wrap: toPanels, slot: input })

  /** The kind a `page.panel.open` command item opens, if it names one the page knows. */
  const openedKind = (item: CommandItem) => {
    const kind = item.command.command === 'page.panel.open' ? item.command.input['kind'] : undefined
    return typeof kind === 'string' ? registry.kind(kind) : undefined
  }

  /** One of the shell's regions (`regions.ts`): the slot's items, the shell's own among them as core items. */
  const { region } = makeRegion({ registry })

  /**
   * The rail foot's slot (`shell.rail-foot`): one item per control, the shell's and the plugins' in rank order. The left
   * rail's foot draws them as 30 px squares (`compact`); a phone, which draws no rail, lists the same items as its menu's rows.
   */
  const railFoot = (h: H, model: ShellModel, options: { readonly compact: boolean }) =>
    region(h, model, {
      name: ShellRegions.railFoot,
      // A plugin's island here draws the rail's square or the menu's row by this (the inbox's bell).
      input: { compact: String(options.compact) },
      key: options.compact ? 'rail-foot' : 'menu-foot',
      core: ShellChrome.footControls(h, model, options),
      // A launcher that opens a panel wears that panel's pill (Notifications' unread count).
      command: item => ShellChrome.commandButton(h, item, { ...options, badge: PanelBadgeCounts.badgeOf({ counts: model.badges, kind: openedKind(item) }) }),
    })

  /**
   * The thread list, its host publishing the shell's facts (the thread shown, the threads open in any panel). `compact`
   * is the phone's landing: the rows and the search, without the dock's sort and filter. The child reads its props at
   * mount, so the key names the variant.
   */
  const threadList = (h: H, inputs: { readonly activeId: string; readonly openIds: ReadonlyArray<string>; readonly compact: boolean }) => {
    shellChannel.publish({ activeThreadId: inputs.activeId, openThreadIds: [...inputs.openIds] })
    const key = `thread-list:${String(inputs.compact)}`
    return h.div
      .attr('id', 'thread-list-island')
      .class(styles.threadListHost)
      .children(
        ThreadListChild(h, {
          key,
          props: { compact: inputs.compact },
          onEmit: event => {
            switch (event._tag) {
              case 'Selected':
                return ShellMessage.GotThreadListMessage({
                  message: ThreadListMessage.Selected({ threadId: event.threadId, title: event.title, newTab: event.newTab }),
                })
              // The layout takes the press: past the drag threshold the row is dragged over its drop targets.
              case 'Pressed':
                return toPanels(
                  LayoutMessage.PressedSource({
                    source: { kind: shellKinds.thread, params: { threadId: event.threadId }, title: event.title },
                    x: event.x,
                    y: event.y,
                  }),
                )
              case 'Archived':
                return ShellMessage.GotThreadListMessage({ message: ThreadListMessage.Archived({ threadId: event.threadId }) })
              case 'StartedNew':
                return ShellMessage.GotThreadListMessage({ message: ThreadListMessage.StartedNew() })
              case 'StartedIn':
                return ShellMessage.GotThreadListMessage({ message: ThreadListMessage.StartedIn({ project: event.project }) })
            }
          },
        }),
      )
  }

  /**
   * A phone's new-thread page draws the thread list above its composer: agent workbenches on a phone open on the
   * running and recent work beside a way to start new (plans/09-decisions.md, Phone landing).
   */
  const landingThreads = (h: H, model: ShellModel) =>
    model.panels.phone && model.threadTitles.length > 0
      ? h.div
          .class(classes(shellStyles.landing, phoneTargets))
          .attr('data-landing-threads', '')
          .children(
            region(h, model, {
              name: ShellRegions.phoneLanding,
              input: {},
              key: 'phone-landing',
              core: {
                'core:thread-list': () => threadList(h, { activeId: '', openIds: ShellRead.openThreadIdsOf(model), compact: true }),
              },
            }),
          )
      : null

  /** The thread list as a panel, with the plugins' sidebar sections and status items. */
  const threadsPanelView = (h: H, model: ShellModel) => {
    const openThreadIds = ShellRead.openThreadIdsOf(model)
    return h.div
      .class(classes(shellStyles.threadsPanel, phoneTargets))
      .attr('data-threads-panel', '')
      .children(
        region(h, model, {
          name: ShellRegions.threads,
          input: { threadId: ShellRead.currentThreadId(model) || openThreadIds[0] || '' },
          key: 'threads',
          core: {
            'core:thread-list': () => threadList(h, { activeId: ShellRead.currentThreadId(model), openIds: openThreadIds, compact: false }),
            'core:sidebar-sections': () =>
              filled(shellSlots.sidebar)
                ? h.div.class(shellStyles.sidebarSlot).children(slot(h, model, { name: shellSlots.sidebar, input: {}, key: 'sidebar' }))
                : null,
          },
        }),
      )
  }

  /** The host's missing required step, named on a page reached from another machine (`views/setup-notice-component.ts`). */
  const hostSetup = (h: H, step: ShellModel['onboarding']['blocking']) =>
    step === null
      ? null
      : h.div
          .key(`setup:${step.title}`)
          .children(SetupNoticeChild(h, { key: `setup:${step.title}`, props: { title: step.title, hint: step.hint, command: step.command ?? 'mao setup' } }))

  /** The first-run card: keyed by each report, so a new one mounts the card with fresh props. */
  const onboardingCard = (h: H, model: ShellModel) => {
    const key = `onboarding:${model.onboarding.placed}:${model.onboarding.dismissed ? 'away' : JSON.stringify(model.onboarding.report)}`
    return h.div
      .key(key)
      .attr('id', 'onboarding-island')
      .children(
        OnboardingChild(h, {
          key,
          props: { report: model.onboarding.report, dismissed: model.onboarding.dismissed },
          onEmit: () => ShellMessage.GotOnboardingMessage({ message: OnboardingMessage.Dismissed() }),
        }),
      )
  }

  /** An effort as the chip says it: `medium` → `Medium`. */
  const effortLabel = (effort: string) => `${effort.slice(0, 1).toUpperCase()}${effort.slice(1)}`

  /** What the shell draws into one thread panel: its chrome and the plugin slots; the rest is the panel's own. */
  const threadInputs = (h: H, model: ShellModel, item: ThreadPanelModel, panel: string) => {
    const threadView = item.threadView
    const threadId = threadView.threadId
    // A picked model wins; otherwise the model the thread last answered on, so the chip never hides what runs.
    const running = ModelChanges.currentOf(threadView.messages)
    const runningLabel = running === null ? '' : ModelChanges.label(running)
    const shownModel = threadView.agent.model !== '' ? threadView.agent.model : runningLabel
    const chipLabel = shownModel !== '' ? shownModel : threadView.agent.id !== '' ? threadView.agent.id : 'Choose model'
    const isCurrent = model.currentPanel === '' || model.threads[model.currentPanel] === item
    // The first-run card belongs to the machine that runs the installation: its steps are that machine's own shell work.
    const gate = { threadId, remote: viewer.remote }
    const setup = EmptyActions.setupPrompt(gate)
    return {
      panel,
      wrap: (message: Parameters<typeof ShellMessage.GotThreadsMessage>[0]['message']) => ShellMessage.GotThreadsMessage({ key: panel, message }),
      // DSH's top bar ends with the right panel's toggle; a phone has no right panel beside the thread.
      trail: (): Content =>
        h.span.style({ display: 'contents' }).children(
          // DSH's ⋯: the thread tab's menu (pin, rename, status, copy, mention, close, layout) under this button.
          ShellChrome.threadMenuButton(h, {
            id: scopedId('thread-menu'),
            open: model.panels.menu === TabMenu.keyFor(panel, scopedId('thread-menu')),
            toggle: toPanels(LayoutMessage.ToggledMenu({ menu: TabMenu.keyFor(panel, scopedId('thread-menu')) })),
          }),
          ShellChrome.panelToggle(h, {
            open: rightDockOpen(model),
            empty: Layouts.docksOf(model.panels.layout).right.group === null,
            toggle: toPanels(LayoutMessage.ToggledDock({ side: 'right' })),
          }),
        ),
      lead: (): Content => ShellChrome.drawerButton(h, model, { id: scopedId('open-sidebar'), wrap: identity }),
      // DSH's model seat beside Send: "model · effort ⌄"; the picker opens above the card, right-aligned, from the focused tab's chip.
      model: (): Content =>
        h.span.class(shellStyles.chipHost).children(
          h.button
            .attr('id', scopedId('model-chip'))
            .class(shellStyles.chip)
            .attr('title', `Agent ${threadView.agent.id === '' ? 'default' : threadView.agent.id}, model ${shownModel === '' ? 'default' : shownModel}`)
            .attr('aria-expanded', String(model.picker.open && isCurrent))
            .attr('aria-haspopup', 'dialog')
            .attr('aria-controls', 'model-picker')
            .on('click', ShellMessage.ToggledPicker())
            .children(
              // DSH's chip: the maker's mark before the model's name.
              providerIcon(h, { agent: threadView.agent.id, provider: '', model: shownModel }),
              h.span.class(shellStyles.chipLabel).attr('data-part', 'chip-label').children(chipLabel),
              ...(threadView.effort === '' ? [] : [h.span.class(shellStyles.chipEffort).children(`· ${effortLabel(threadView.effort)}`)]),
              h.i.class(iconMasks.chevronDown).attr('aria-hidden', 'true'),
            ),
          isCurrent ? picker(h, model, scopedId('')) : null,
        ),
      budget: (): Content => ShellChrome.budgetIndicator(h, model.budgets, threadId),
      // Plugin header actions (`thread.header.actions`), ordered by their before/after; slot keys name the panel too.
      headerSlot: (): Content | null =>
        threadId === '' ? null : slot(h, model, { name: shellSlots.threadHeader, input: { threadId }, key: `${panel}:${threadId}` }),
      headerLead: (): Content | null =>
        threadId === '' ? null : slot(h, model, { name: shellSlots.threadHeaderLead, input: { threadId }, key: `${panel}:${threadId}` }),
      // The first-run checklist sits on the empty page of the current New thread tab only; another machine's browser
      // gets the one line naming the command only the host can run, and only while the installation has work left.
      onboarding: (): Content | null => {
        if (setup === 'none') return null
        if (setup === 'host') return model.onboarding.visible ? hostSetup(h, model.onboarding.blocking) : null
        return isCurrent ? onboardingCard(h, model) : h.p.class(settingsNote).children('Type below to start this thread.')
      },
      landing: (): Content | null => (threadId === '' && isCurrent ? landingThreads(h, model) : null),
      // The first-run card is the empty page's one prompt: while it is on screen the starter tasks wait (VISION §2.13),
      // and a remote view keeps neither — the starters are what the card hands over to.
      showStarters: setup !== 'host' && model.onboarding.placed > 0 && !model.onboarding.visible,
      // The panel's three regions: settled by `resolveSlot` over the panel's own items, keyed by tab and thread so two
      // tabs keep their own plugin items' state.
      region: (
        name: ThreadRegionName,
        core: Readonly<Record<string, () => Content | null>>,
        onItemEvent?: (item: string, event: Schema.Json) => ShellMessage | undefined,
      ): Content => region(h, model, { name, input: { threadId }, key: `${panel}:${threadId}`, core, onItemEvent }),
    }
  }

  // While the chunk loads, the panel's own section and one busy line, so a first open is never a blank box.
  const usage = (h: H, key: string) =>
    h.div
      .key(key)
      .attr('id', 'usage-island')
      .children(
        UsageChild(h, {
          key,
          onEmit: () => ShellMessage.GotUsageMessage({ message: UsageMessage.StartThread() }),
          fallback: result =>
            h.section
              .attr('id', 'usage')
              .class(settingsPanel)
              .children(
                result._tag === 'Failure'
                  ? h.p.attr('role', 'alert').class(settingsNote).children('Usage could not load: reload the page.')
                  : h.p.attr('aria-busy', 'true').class(settingsNote).children('Reading usage…'),
              ),
        }),
      )

  const traces = (h: H, key: string) =>
    h.div
      .key(key)
      .attr('id', 'traces-island')
      .children(TracesChild(h, { key, onEmit: () => ShellMessage.GotTracesMessage({ message: TracesMessage.StartThread() }) }))

  /** One registered island (`effect-ui/islands.ts`) with its params: its one event opens the panel it names. */
  const island = (h: H, entry: (typeof islands)[number], params: Panel['params'], key: string) =>
    h.div
      .key(key)
      .attr('id', `island-${entry.id}`)
      .children(
        islandChild(entry, params)(h, {
          key,
          onEmit: event =>
            event._tag === 'OpenPanel'
              ? ShellMessage.GotIslandHostMessage({ message: IslandHostMessage.OpenPanel({ kind: event.kind, params: event.params }) })
              : undefined,
        }),
      )

  /** Settings' settings form: one plugin's, or every plugin's under the search and the Modified filter. */
  const settingsForm = (h: H, input: { readonly plugin: string; readonly query: string; readonly modified: boolean }) =>
    h.div
      .key(`config:${input.plugin}`)
      .attr('id', input.plugin === '' ? 'config-island' : `config-island-${input.plugin}`)
      // The search results are a form of their own: they read the settings again as they open, so Modified lists what
      // changed since Settings opened (another page, the CLI or an agent wrote it).
      .children(
        ConfigChild(h, {
          key: `config:${input.plugin}:${input.query !== '' || input.modified ? 'search' : 'all'}`,
          props: { plugin: input.plugin, query: input.query, modifiedOnly: input.modified },
        }),
      )

  /** One Settings section's panel: a built-in view, a registered island (`island:<id>`) or a plugin's section (`plugin:<id>`). */
  const settingsSectionPanel = (h: H, model: ShellModel, value: string): Content => {
    if (value === 'general') return settingsForm(h, { plugin: '', query: '', modified: false })
    // The manager first; the hot-plugin versions (history and revert) below it.
    if (value === 'plugins')
      return h.div.class(settingsPanel).children(
        h.div
          .key(`install:${model.pluginManager.installOpen}`)
          .attr('id', 'plugin-manager-island')
          .children(
            PluginManagerChild(h, {
              key: `plugin-manager:${model.pluginManager.installOpen}`,
              props: { openInstall: model.pluginManager.installOpen },
              onEmit: () => ShellMessage.GotPluginManagerMessage({ message: PluginManagerMessage.InstallClosed() }),
            }),
          ),
        h.h3.class(styles.settingsSubhead).children('Plugin file versions'),
        h.div
          .attr('id', 'plugins-island')
          .children(PluginsChild(h, { key: 'plugins', onEmit: () => ShellMessage.GotPluginsMessage({ message: PluginsMessage.Install() }) })),
      )
    if (value === 'usage') return usage(h, 'usage-settings')
    if (value === 'traces') return traces(h, 'traces-settings')
    if (value === 'budgets')
      return h.div
        .attr('id', 'budgets-island')
        .children(BudgetsChild(h, { key: 'budgets', onEmit: () => ShellMessage.GotBudgetsMessage({ message: BudgetsMessage.Changed() }) }))
    if (value === 'profile')
      return h.div
        .attr('id', 'profiles-island')
        .children(
          ProfilesChild(h, { key: 'profiles', onEmit: event => ShellMessage.GotProfilesMessage({ message: ProfilesMessage.Loaded({ look: event.look }) }) }),
        )
    const id = value.slice(7)
    if (value.startsWith('island:')) {
      const entry = islands.find(candidate => candidate.id === id)
      return h.div
        .key(value)
        .class(settingsPanel)
        .children(entry === undefined ? h.div.attr('id', `island-${id}`) : island(h, entry, {}, value))
    }
    return h.div
      .key(value)
      .class(settingsPanel)
      .attr('data-settings-section', id)
      .children(slot(h, model, { name: shellSlots.settings, input: {}, key: 'settings', item: id }))
  }

  /** Settings' sections: the same in the dialog and in the Settings panel (only one of them is ever drawn). */
  const settingsSections = (h: H, model: ShellModel) =>
    SettingsSectionsPart.view(h, model.settingsSections, {
      selected: model.settingsTab,
      phone: model.panels.phone,
      registry,
      index: model.settingsIndex,
      enabled: model.pluginsLoaded ? model.enabledPlugins : undefined,
      draw: value => settingsSectionPanel(h, model, value),
      form: input => settingsForm(h, input),
      wrap: message => ShellMessage.GotSettingsSectionsMessage({ message }),
    })

  /** Draws the shell's panel kinds; a plugin's kind with a body never reaches here. */
  const panelView = (h: H, model: ShellModel, panel: Panel): Content => {
    if (panel.kind === shellKinds.thread) {
      const item = model.threads[panel.id]
      // The moment between a tab opening and its live panel joining (one update): an empty panel, not a flash of another.
      if (item === undefined) return h.div.class(shellStyles.panelPadding).attr('aria-busy', 'true')
      const plain = model.currentPanel === '' ? panel.id : model.currentPanel
      return withIdScope(panel.id === plain ? '' : panel.id, () => ThreadPanelPart.view(h, item, threadInputs(h, model, item, panel.id)))
    }
    if (panel.kind === shellKinds.usage) return h.div.class(shellStyles.panelPadding).children(usage(h, 'usage-panel'))
    if (panel.kind === shellKinds.traces) return h.div.class(shellStyles.panelPadding).children(traces(h, 'traces-panel'))
    if (panel.kind === shellKinds.threads) return threadsPanelView(h, model)
    if (panel.kind === shellKinds.railOrganize)
      return RailOrganize.view(h, model, {
        registry,
        title: shown => ShellRead.panelTitle(model, shown) ?? shown.title ?? registry.kind(shown.kind)?.title ?? shown.kind,
      })
    // The dialog is closed while Settings is a tab (`OpenedSettingsTab`), so its sections are drawn once.
    if (panel.kind === shellKinds.settings)
      return h.div.class(classes(shellStyles.settingsTab, phoneTargets)).attr('data-settings-panel', '').children(settingsSections(h, model))
    // A shared draft: the panel's params name the draft (`''` lists them); picking or starting one retargets this tab.
    if (panel.kind === draftKind) {
      const draftId = typeof panel.params['draftId'] === 'string' ? panel.params['draftId'] : ''
      const draftTitle = typeof panel.params['title'] === 'string' ? panel.params['title'] : ''
      const key = `draft:${panel.id}:${draftId}`
      return h.div.key(key).children(
        DraftChild(h, {
          key,
          props: { draftId, title: draftTitle },
          onEmit: event =>
            toPanels(
              LayoutMessage.OpenedPanel({ kind: draftKind, params: { draftId: event.draftId, title: event.title }, title: event.title, panel: panel.id }),
            ),
        }),
      )
    }
    const entry = islands.find(candidate => candidate.id === panel.kind)
    if (entry !== undefined) return h.div.class(shellStyles.panelPadding).children(island(h, entry, panel.params, panel.id))
    return h.p.class(shellStyles.panelPadding).children(`No view for the ${panel.kind} panel: enable the plugin that provides it, or close this tab.`)
  }

  /** What the palette's rows read: the thread it acts on and what that thread can do now. */
  const paletteContext = (model: ShellModel): PaletteContext => {
    const item = ShellRead.currentThread(model)
    const pending = item?.runControl.pendingApproval ?? null
    const runId = item?.runControl.runId ?? ''
    const review = item?.reviewCard.review ?? null
    return {
      threadId: item?.threadView.threadId ?? '',
      runId,
      busy: item?.threadView.busy ?? false,
      runFailed: item?.runControl.state === 'failed' && runId !== '',
      pendingApproval: pending === null || runId === '' ? null : { runId, approval: pending.key },
      pendingReview: review?.status === 'pending' ? { reviewId: review.id } : null,
      heldBudgets: model.budgets.statuses.flatMap(status => (status.held.length === 0 ? [] : [{ budgetId: status.id, runs: status.held.length }])),
      composerOpen: item !== undefined,
      canSend: item !== undefined && (item.threadView.draft.trim() !== '' || (!item.threadView.busy && item.threadView.pending.length > 0)),
      canAttach: item !== undefined && !item.threadView.busy && item.threadView.pending.length < maxPending,
      enabledPlugins: model.enabledPlugins,
      pluginsLoaded: model.pluginsLoaded,
    }
  }

  /** The picker: the shell's picker state published for it, on the page only while it is open. */
  const picker = (h: H, model: ShellModel, scope: string) => {
    const item = ShellRead.currentThread(model)
    pickerChannel.publish({
      picker: model.picker,
      selectedAgent: item?.threadView.agent.id ?? '',
      selectedModel: item?.threadView.agent.model ?? '',
      selectedEffort: item?.threadView.effort ?? '',
    })
    if (!model.picker.open) return h.div.key('picker:closed').attr('hidden', '')
    return h.div
      .key('picker:open')
      .attr('data-picker-island', '')
      .children(
        PickerChild(h, {
          key: 'picker',
          props: { scope },
          onEmit: event => {
            switch (event._tag) {
              case 'Typed':
                return ShellMessage.PickerTyped({ value: event.value })
              case 'Moved':
                return ShellMessage.PickerMoved({ key: event.key })
              case 'Ran':
                return ShellMessage.PickerRan({ key: event.key })
              case 'Effort':
                return ShellMessage.PickerEffort({ effort: event.effort })
              case 'Closed':
                return ShellMessage.ClosedPicker()
            }
          },
        }),
      )
  }

  const shortcuts = (h: H, model: ShellModel) =>
    model.shortcuts.open
      ? h.div
          .key('shortcuts:open')
          .attr('id', 'shortcuts-island')
          .children(ShortcutsChild(h, { key: 'shortcuts', onEmit: () => ShellMessage.GotShortcutsMessage({ message: ShortcutsMessage.Closed() }) }))
      : h.div.key('shortcuts:closed').attr('id', 'shortcuts-island').attr('hidden', '')

  /** The tab's WebMCP binding, a strip of its own (`webmcp-strip.ts`): loaded with its first draw, so the entry does not carry it. */
  const webmcpStrip = (h: H, model: ShellModel) =>
    model.webmcpRequested || model.webmcpError !== ''
      ? WebMcpStripChild(h, {
          key: 'webmcp-strip',
          props: {
            requested: model.webmcpRequested,
            error: model.webmcpError,
            pairing: model.webmcpPairing,
            phone: model.panels.phone,
            hidden: model.webmcpHidden,
            menuOpen: model.webmcpMenuOpen,
          },
          onEmit: event => {
            switch (event._tag) {
              case 'Ended':
                return ShellMessage.WebMcpPairEnded({ error: event.error })
              case 'Hid':
                return ShellMessage.WebMcpHid()
              case 'Shown':
                return ShellMessage.WebMcpShown()
              case 'MenuToggled':
                return ShellMessage.WebMcpMenuToggled()
            }
          },
        })
      : null

  /** The page title: the thread the chrome acts on, else the app's name. */
  const title = (model: ShellModel) => {
    const item = ShellRead.currentThread(model)
    return item === undefined || item.threadView.threadId === '' ? 'maocode' : `${item.threadView.title} · maocode`
  }

  const view = (h: H, model: ShellModel) => {
    const item = ShellRead.currentThread(model)
    const empty = item === undefined || item.threadView.threadId === ''
    const context = paletteContext(model)
    return (
      h.div
        .class(shellStyles.app)
        .attr('data-sidebar', model.sidebarOpen ? 'open' : 'closed')
        // The shell's controls are settled once `plugins.list` answered: a capture waits for it before pressing a row.
        .attr('data-plugins', model.pluginsLoaded ? 'loaded' : 'pending')
        .children(
          // A phone draws no rail: its app menu is a drawer the switcher's lead button opens.
          region(h, model, {
            name: ShellRegions.drawer,
            input: {},
            key: 'drawer',
            core: { 'core:drawer': () => (model.panels.phone ? sidebarView(h, model, railFoot(h, model, { compact: false })) : null) },
          }),
          region(h, model, {
            name: ShellRegions.scrim,
            input: {},
            key: 'scrim',
            core: {
              'core:scrim': () =>
                model.panels.phone ? h.div.class(shellStyles.scrim).attr('aria-hidden', 'true').on('click', ShellMessage.ClosedSidebar()) : null,
            },
          }),
          h.main
            .attr('id', 'thread-view')
            .class(classes(shellStyles.main, styles.mainRegions))
            .attr('data-empty', empty ? 'true' : 'false')
            .children(
              // One line while the page is not connected: what the drop costs, and the way back (WW6).
              region(h, model, {
                name: ShellRegions.notices,
                input: {},
                key: 'notices',
                core: {
                  'core:connection': () =>
                    connectionNotice(
                      h,
                      { status: model.status, nextAttempt: model.nextAttempt, now: model.connectionNow, reconnected: model.reconnected },
                      ShellMessage.RetriedConnection(),
                    ),
                  'core:webmcp': () => webmcpStrip(h, model),
                  // The notices region stretches its items across the page; the toast is fixed, so its seat takes no row.
                  'core:rail-undo': () =>
                    model.railUndo === null
                      ? null
                      : h.div
                          .class(styles.seat)
                          .children(RailUndo(h, { key: 'rail-undo', props: { title: model.railUndo.title }, onEmit: () => ShellMessage.UndidRailHide() })),
                },
              }),
              layoutView(h, model.panels, {
                wrap: toPanels,
                panelView: panel => panelView(h, model, panel),
                panelTitle: panel => ShellRead.panelTitle(model, panel),
                badge: panel => PanelBadgeCounts.badgeOf({ counts: model.badges, kind: registry.kind(panel.kind) }),
                // A thread whose turn runs shows DSH's spinner in its tab, from the run its panel already follows.
                busy: panel => panel.kind === shellKinds.thread && model.threads[panel.id]?.threadView.busy === true,
                // A thread tab's Edit title: the field in place of its title (`tab-menu.ts`).
                tabLabel: panel => (model.tabTitle?.panel === panel.id ? TabMenu.titleField(h, model.tabTitle) : null),
                // Everything moved into the sidebars or closed: the main area offers a new thread instead of a blank.
                emptyMain: () =>
                  region(h, model, {
                    name: ShellRegions.emptyMain,
                    input: {},
                    key: 'empty-main',
                    core: {
                      'core:new-thread': () =>
                        ShellChrome.button(h, {
                          label: 'New thread',
                          icon: 'plus',
                          variant: 'secondary',
                          onClick: ShellMessage.PaletteRan({ action: { _tag: 'NewThread' } }),
                          id: 'main-new-thread',
                        }),
                    },
                  }),
                // DSH's sidebar head over the left rail and the thread list: hide or show it, back, forward, new, palette.
                dockTop: (side, state) =>
                  side === 'left'
                    ? ShellChrome.sidebarTop(h, { collapsed: state.collapsed, toggle: toPanels(LayoutMessage.ToggledDock({ side: 'left' })), wrap: identity })
                    : null,
                // The left rail's foot: a hairline, then its slot's items (Install, the plugins' launchers, theme, Settings,
                // connection).
                railFoot: side =>
                  side === 'left'
                    ? h.div
                        .class(shellStyles.railFoot)
                        .attr('data-rail-foot', '')
                        .children(railFoot(h, model, { compact: true }))
                    : null,
                // A thread panel draws its own drawer button; every other panel gets it before the phone's switcher.
                phoneLead: panel =>
                  panel?.kind === shellKinds.thread
                    ? null
                    : region(h, model, {
                        name: ShellRegions.phoneLead,
                        input: {},
                        key: 'phone-lead',
                        core: {
                          'core:drawer-button': () =>
                            h.span.class(phoneTargets).children(ShellChrome.drawerButton(h, model, { id: 'open-sidebar', wrap: identity })),
                        },
                      }),
              }),
            ),
          // The overlays last, in the order they stack: Settings' frame first, the `?` sheet on top of them all.
          // DSH's status bar across the window's bottom: the plugins' status items; the slot carries the focused thread.
          region(h, model, {
            name: ShellRegions.statusbar,
            input: {},
            key: 'statusbar-region',
            core: {
              'core:status-row': () =>
                filled(shellSlots.statusbar)
                  ? h.div
                      .class(shellStyles.statusRow)
                      .attr('data-statusbar', '')
                      .children(
                        slot(h, model, {
                          name: shellSlots.statusbar,
                          input: { threadId: ShellRead.currentThreadId(model) || ShellRead.openThreadIdsOf(model)[0] || '' },
                          key: 'statusbar',
                        }),
                      )
                  : null,
            },
          }),
          region(h, model, {
            name: ShellRegions.overlays,
            input: {},
            key: 'overlays',
            core: {
              // DSH's tooltips for icon-only controls: one bubble for the page (`tips.ts`).
              'core:tips': () => TipsHostChild(h, { key: 'tips' }),
              // Settings' dialog frame draws with its first open, then stays mounted so its focus trap gives the focus back
              // to the control that opened it when it closes (the sections arrive as the frame's slot).
              'core:settings': () =>
                model.settingsShown
                  ? SettingsDialogChild(h, {
                      key: 'settings-dialog',
                      props: { id: model.settings.id, open: model.settings.isOpen, expanded: model.settingsExpanded },
                      slots: { sections: settingsSections(h, model) },
                      onEmit: event => {
                        switch (event._tag) {
                          case 'RequestedOpen':
                            return ShellMessage.GotSettingsMessage({ message: SettingsDialogMessage.RequestedOpen() })
                          case 'RequestedClose':
                            return ShellMessage.GotSettingsMessage({ message: SettingsDialogMessage.RequestedClose() })
                          case 'ToggledSize':
                            return ShellMessage.ToggledSettingsSize()
                          case 'OpenedTab':
                            return ShellMessage.OpenedSettingsTab()
                        }
                      },
                    })
                  : null,
              'core:palette': () =>
                paletteFrame(h, {
                  palette: model.palette,
                  context,
                  onClose: ShellMessage.ClosedPalette(),
                  onRan: command => ShellMessage.PaletteCommandRan({ command }),
                  pluginActions: filled(shellSlots.palette) ? slot(h, model, { name: shellSlots.palette, input: context, key: 'palette' }) : null,
                }),
              'core:shortcuts': () => shortcuts(h, model),
              // A tab's own menu, against its tab (`tab-menu.ts`): open while the layout's menu is `tab:<panel>`.
              'core:tab-menu': () => TabMenu.view(h, model),
              // The page dialog draws with its first question and stays mounted, so a settled one closes with its words
              // and hands the focus back to what opened it.
              'core:dialog': () => {
                const drawn = model.dialogDrawn
                if (drawn === null) return null
                const open = model.dialog
                return PageDialogChild(h, {
                  key: 'page-dialog',
                  props: {
                    open: open !== null,
                    title: drawn.request.title,
                    body: drawn.request.body ?? '',
                    cancelLabel: drawn.request.cancelLabel ?? 'Cancel',
                    choices: drawn.request.choices,
                  },
                  onEmit: event => (open === null ? undefined : ShellMessage.AnsweredDialog({ id: open.id, choice: event.choice, by: 'human' })),
                })
              },
            },
          }),
        )
    )
  }

  return { view, title }
}
