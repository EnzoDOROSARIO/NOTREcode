import type { DropTarget } from '@maocode/docklayout'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { icon, type IconName } from '../icons.ts'
import type { IslandEvents, IslandModule, IslandParams } from './island.ts'
import type { IslandId } from './island-loaders.ts'
import type { KernelClient } from '../kernel-client.ts'

/** A panel's header glyph: every entry draws the same 20 px icon, so the size stays in one place. */
const sm =
  (name: IconName) =>
  <Message>(h: HtmlBuilder<Message>) =>
    icon(name, h, 'sm')

/**
 * One island's load: the specifier table (`effect-ui/island-loaders.ts`) is a chunk of its own, fetched with the first
 * island a page opens, so the page carries each entry's id, label, icon and place but none of the twenty `import()`s.
 */
const islandLoader = (id: IslandId) => (): Promise<IslandModule<IslandEvents, KernelClient | IslandParams>> =>
  import('./island-loaders.ts').then(module => module.loadIsland(id))

/**
 * The web views that are an Effect UI island (`effect-ui/island.ts`) without their own Foldkit `Bundle.lazy`: a view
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
  readonly icon: <Message>(h: HtmlBuilder<Message>) => Html
  /** `settings` opens as its own Settings tab; `panel` opens in the layout, from the palette or `layout.open`. */
  readonly place: 'settings' | 'panel'
  /**
   * Where the panel opens when the palette row or the shell action opens it, when a plain tab in the focused group is not
   * the place: the side chat opens in the right dock, so the thread it is about keeps its own panel.
   */
  readonly to?: DropTarget | undefined
  /**
   * The panel params the view reads (`IslandParams`): `['threadId']` for a view of one thread, `undefined` for a view
   * that needs none. A parameterized kind allows several instances, one per param set; an unparameterized one allows one.
   */
  readonly params?: ReadonlyArray<string>
  readonly load: () => Promise<IslandModule<IslandEvents, KernelClient | IslandParams>>
}

/**
 * Every registered island. Adding a view is one entry here and one line in `effect-ui/island-loaders.ts`: the layout
 * registers its panel kind (`registerIslandKinds`), the palette lists its row (`islandActions`), and the host mounts it
 * with its panel's params.
 */
export const islands: ReadonlyArray<IslandEntry> = [
  {
    id: 'workspaces',
    label: 'Workspaces',
    icon: sm('panel'),
    place: 'panel',
    load: islandLoader('workspaces'),
  },
  {
    id: 'side-chat',
    label: 'Side chat',
    paletteLabel: 'Ask in a side chat',
    icon: sm('chat'),
    place: 'panel',
    // One side chat per thread, in the right dock: the thread's own panel stays visible next to it.
    params: ['threadId'],
    to: { _tag: 'Dock', side: 'right', index: 0 },
    load: islandLoader('side-chat'),
  },
  {
    id: 'health',
    label: 'Health',
    icon: sm('check'),
    // Things you configure, so a Settings tab: each island gets its own host slot (`island:<id>`), or two Settings tabs in
    // one dialog collide on Foldkit's `h.submodel` slotId.
    place: 'settings',
    load: islandLoader('health'),
  },
  {
    id: 'backup',
    label: 'Backup',
    icon: sm('install'),
    place: 'settings',
    load: islandLoader('backup'),
  },
  {
    id: 'activity',
    label: 'Activity',
    icon: sm('clock'),
    place: 'panel',
    load: islandLoader('activity'),
  },
  {
    id: 'invite',
    label: 'Invite people to this thread',
    paletteLabel: 'Invite people to this thread',
    icon: sm('users'),
    place: 'panel',
    // One invitation list per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: islandLoader('invite'),
  },
  {
    id: 'checkpoints',
    label: 'Checkpoints',
    icon: sm('clock'),
    place: 'panel',
    // One checkpoint list per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: islandLoader('checkpoints'),
  },
  {
    id: 'approval-mode',
    label: 'Approval mode',
    icon: sm('check'),
    place: 'panel',
    // One mode control per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: islandLoader('approval-mode'),
  },
  {
    id: 'review',
    label: 'Review',
    icon: sm('branch'),
    place: 'panel',
    // One change set per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: islandLoader('review'),
  },
  {
    id: 'portals',
    label: 'Portals',
    icon: sm('expand'),
    place: 'panel',
    // One portal list per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: islandLoader('portals'),
  },
  {
    id: 'members',
    label: 'Members',
    icon: sm('users'),
    place: 'settings',
    load: islandLoader('members'),
  },
  {
    id: 'team',
    label: 'Team',
    icon: sm('users'),
    place: 'panel',
    // One roster and one feed for the installation: the panel needs no param, and two panels keep their own owner filter.
    load: islandLoader('team'),
  },
  {
    id: 'skills',
    label: 'Skills',
    icon: sm('check'),
    place: 'settings',
    load: islandLoader('skills'),
  },
  {
    id: 'memory',
    label: 'Memory',
    icon: sm('chat'),
    place: 'settings',
    load: islandLoader('memory'),
  },
  {
    id: 'session',
    label: 'Session',
    icon: sm('clock'),
    // When this browser signs out and the two ways to push it out (`web.extend`): configured on the server, so Settings.
    place: 'settings',
    load: islandLoader('session'),
  },
  {
    id: 'instructions',
    label: 'Instructions',
    icon: sm('plan'),
    place: 'settings',
    load: islandLoader('instructions'),
  },
  {
    id: 'sessions',
    label: 'Sessions',
    icon: sm('users'),
    // This device's own browser session, ended behind a confirmation: a thing you configure, so a Settings tab.
    place: 'settings',
    load: () => import('../views/islands/sessions-component.ts').then(module => ({ component: module.Sessions, events: module.SessionsEvents })),
  },
  {
    id: 'notification-inbox',
    label: 'Notifications',
    icon: sm('bell'),
    place: 'panel',
    load: islandLoader('notification-inbox'),
  },
  {
    id: 'access-requests',
    label: 'Access requests',
    icon: sm('users'),
    place: 'panel',
    load: islandLoader('access-requests'),
  },
  {
    id: 'past-sessions',
    label: 'Past sessions',
    icon: sm('search'),
    // The sessions other harnesses recorded, read and imported: a thing you configure, so a Settings tab.
    place: 'settings',
    load: islandLoader('past-sessions'),
  },
  {
    id: 'triggers',
    label: 'Triggers',
    icon: sm('clock'),
    // Every trigger this installation has, not one thread's: the wake menu in the header is the thread-scoped one.
    place: 'settings',
    load: islandLoader('triggers'),
  },
  {
    id: 'discover',
    label: 'Discover',
    icon: sm('search'),
    place: 'panel',
    // The catalog is one per installation, so the panel needs no param; two panels still keep their own selected plugin.
    load: islandLoader('discover'),
  },
]
