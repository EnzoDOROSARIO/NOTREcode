import type { PanelBadge, PanelPlacement } from '@maocode/runtime-contracts/ui'
import { iconMasks } from '../icons.ts'
import type { IslandEvents, IslandModule, IslandParams } from './island.ts'
import type { IslandId } from './island-loaders.ts'
import type { KernelClient } from '../kernel-client.ts'

/**
 * One island's load: the specifier table (`effect-ui/island-loaders.ts`) is a chunk of its own, fetched with the first
 * island a page opens, so the page carries each entry's id, label, icon and place but none of the twenty `import()`s.
 */
const islandLoader = (id: IslandId) => (): Promise<IslandModule<IslandEvents, KernelClient | IslandParams>> =>
  import('./island-loaders.ts').then(module => module.loadIsland(id))

/**
 * The web views the shell opens by id (the Effect UI components `effect-ui/island-loaders.ts` loads): a view
 * hands its registry entry (id, label, where it opens, its params) to the shell once, and the shell gives it a palette
 * row, a panel kind in the layout, or a Settings tab. The component itself loads with the entry's `load`, never at boot
 * (`plans/ui-parity.md` W0; `plans/30-effect-ui.md`).
 */
export interface IslandEntry {
  /** The panel kind in the layout and the palette row's key; also the Settings tab's `island:<id>` value. */
  readonly id: string
  readonly label: string
  /** The palette row's words, when they are not `Open <label>` (`Invite people to this thread`). */
  readonly paletteLabel?: string
  /**
   * The plugin whose operations this view calls; while `plugins.list` says it is off, the palette leaves the row out and
   * the action refuses. Omitted for a view the core always answers.
   */
  readonly plugin?: string
  /** The mask class drawing the entry's glyph (`iconMasks`). */
  readonly icon: string
  /** `settings` opens as its own Settings tab; `panel` opens in the layout, from the palette or `layout.open`. */
  readonly place: 'settings' | 'panel'
  /**
   * Where the panel opens (`PanelKind.opensIn`), when a plain tab in the focused group is not the place: the side chat
   * opens in the right dock, so the thread it is about keeps its own panel.
   */
  readonly opensIn?: PanelPlacement
  /**
   * The panel params the view reads (`IslandParams`, `PanelKind.params`): `['threadId']` for a view of one thread,
   * `undefined` for a view that needs none. A parameterized kind allows one instance per thread; an unparameterized one
   * allows one.
   */
  readonly params?: ReadonlyArray<string>
  /** How many things wait in the view (`PanelKind.badge`): the pill on its rail item, its tab and its launcher row. */
  readonly badge?: PanelBadge
  readonly load: () => Promise<IslandModule<IslandEvents, KernelClient | IslandParams>>
}

/**
 * Every registered island. Adding a view is one entry here and one line in `effect-ui/island-loaders.ts`: the layout
 * registers its panel kind (`ShellLayout.registerKinds`), the palette lists its row (`islandActions`), and the shell root
 * mounts it with its panel's params (`shell/children.ts`).
 */
export const islands: ReadonlyArray<IslandEntry> = [
  {
    id: 'workspaces',
    plugin: 'workspace',
    label: 'Workspaces',
    icon: iconMasks.panel,
    place: 'panel',
    load: islandLoader('workspaces'),
  },
  {
    id: 'side-chat',
    plugin: 'side-chat',
    label: 'Side chat',
    paletteLabel: 'Ask in a side chat',
    icon: iconMasks.chat,
    place: 'panel',
    // One side chat per thread, in the right dock: the thread's own panel stays visible next to it.
    params: ['threadId'],
    opensIn: 'right',
    load: islandLoader('side-chat'),
  },
  {
    id: 'health',
    label: 'Health',
    icon: iconMasks.check,
    // Things you configure, so a Settings tab: its section is `island:<id>`, the value the list's row and the
    // `settings.section` command carry (`shell/settings-sections-part.ts`).
    place: 'settings',
    load: islandLoader('health'),
  },
  {
    id: 'backup',
    label: 'Backup',
    icon: iconMasks.install,
    place: 'settings',
    load: islandLoader('backup'),
  },
  {
    id: 'activity',
    plugin: 'activity',
    label: 'Activity',
    icon: iconMasks.clock,
    place: 'panel',
    load: islandLoader('activity'),
  },
  {
    id: 'invite',
    plugin: 'invites',
    label: 'Invite people to this thread',
    paletteLabel: 'Invite people to this thread',
    icon: iconMasks.users,
    place: 'panel',
    // One invitation list per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: islandLoader('invite'),
  },
  {
    id: 'checkpoints',
    plugin: 'checkpoints',
    label: 'Checkpoints',
    icon: iconMasks.clock,
    place: 'panel',
    // One checkpoint list per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: islandLoader('checkpoints'),
  },
  {
    id: 'approval-mode',
    label: 'Approval mode',
    icon: iconMasks.check,
    place: 'panel',
    // One mode control per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: islandLoader('approval-mode'),
  },
  {
    id: 'review',
    plugin: 'reviews',
    label: 'Review',
    icon: iconMasks.branch,
    place: 'panel',
    // One change set per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: islandLoader('review'),
  },
  {
    id: 'portals',
    plugin: 'portals',
    label: 'Portals',
    icon: iconMasks.expand,
    place: 'panel',
    // One portal list per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: islandLoader('portals'),
  },
  {
    id: 'members',
    plugin: 'members',
    label: 'Members',
    icon: iconMasks.users,
    place: 'settings',
    load: islandLoader('members'),
  },
  {
    id: 'team',
    plugin: 'team',
    label: 'Team',
    icon: iconMasks.users,
    place: 'panel',
    // One roster and one feed for the installation: the panel needs no param, and two panels keep their own owner filter.
    load: islandLoader('team'),
  },
  {
    id: 'skills',
    plugin: 'skills',
    label: 'Skills',
    icon: iconMasks.check,
    place: 'settings',
    load: islandLoader('skills'),
  },
  {
    id: 'memory',
    plugin: 'memory',
    label: 'Memory',
    icon: iconMasks.chat,
    place: 'settings',
    load: islandLoader('memory'),
  },
  {
    id: 'session',
    label: 'Sign-out timer',
    icon: iconMasks.clock,
    // When this browser signs out and the two ways to push it out (`web.extend`): configured on the server, so Settings.
    place: 'settings',
    load: islandLoader('session'),
  },
  {
    id: 'instructions',
    plugin: 'instructions',
    label: 'Instructions',
    icon: iconMasks.plan,
    place: 'settings',
    load: islandLoader('instructions'),
  },
  {
    id: 'models',
    plugin: 'models',
    label: 'Models',
    icon: iconMasks.model,
    // The model catalog and what a turn would run on: reads only, so a Settings tab and no panel of its own.
    place: 'settings',
    load: islandLoader('models'),
  },
  {
    id: 'mcp-servers',
    plugin: 'mcp',
    label: 'MCP servers',
    icon: iconMasks.settings,
    place: 'settings',
    load: islandLoader('mcp-servers'),
  },
  {
    id: 'sessions',
    label: 'Signed-in browsers',
    icon: iconMasks.users,
    // This device's own browser session, ended behind a confirmation: a thing you configure, so a Settings tab.
    place: 'settings',
    load: () => import('../views/islands/sessions-component.ts').then(module => ({ component: module.Sessions, events: module.SessionsEvents })),
  },
  {
    id: 'notification-inbox',
    plugin: 'inbox',
    label: 'Notifications',
    icon: iconMasks.bell,
    place: 'panel',
    badge: { operation: 'inbox.counts', field: 'unread', watch: 'inbox.watch' },
    load: islandLoader('notification-inbox'),
  },
  {
    id: 'access-requests',
    label: 'Access requests',
    icon: iconMasks.users,
    place: 'panel',
    // Each pending request is an inbox notice (`web.access-request`), opened and closed with it.
    badge: { operation: 'web.accessRequests', field: 'requests', watch: 'inbox.watch' },
    load: islandLoader('access-requests'),
  },
  {
    id: 'past-sessions',
    plugin: 'sessions',
    label: 'Past sessions',
    icon: iconMasks.search,
    // The sessions other harnesses recorded, read and imported: a thing you configure, so a Settings tab.
    place: 'settings',
    load: islandLoader('past-sessions'),
  },
  {
    id: 'triggers',
    plugin: 'triggers',
    label: 'Triggers',
    icon: iconMasks.clock,
    // Every trigger this installation has, not one thread's.
    place: 'settings',
    load: islandLoader('triggers'),
  },
  {
    id: 'improve',
    plugin: 'self-improve',
    label: 'Improve',
    icon: iconMasks.plan,
    // The installation's own friction and proposals, not one thread's: a thing you review, so a Settings tab.
    place: 'settings',
    load: islandLoader('improve'),
  },
  {
    id: 'discover',
    label: 'Discover',
    icon: iconMasks.search,
    place: 'panel',
    // The catalog is one per installation, so the panel needs no param; two panels still keep their own selected plugin.
    load: islandLoader('discover'),
  },
]
