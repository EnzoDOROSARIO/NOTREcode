import type { DropTarget } from '@maocode/docklayout'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { icon, type IconName } from '../icons.ts'
import type { IslandEvents, IslandModule, IslandParams } from './island.ts'
import type { KernelClient } from '../kernel-client.ts'

/** A panel's header glyph: every entry draws the same 20 px icon, so the size stays in one place. */
const sm =
  (name: IconName) =>
  <Message>(h: HtmlBuilder<Message>) =>
    icon(name, h, 'sm')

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
 * Every registered island. Adding a view is one line here: the layout registers its panel kind
 * (`registerIslandKinds`), the palette lists its row (`islandActions`), and the host mounts it with its panel's params.
 * Empty until the first view lands (W1–W5).
 */
export const islands: ReadonlyArray<IslandEntry> = [
  {
    id: 'workspaces',
    label: 'Workspaces',
    icon: sm('panel'),
    place: 'panel',
    load: () => import('../views/islands/workspaces-component.ts').then(module => ({ component: module.Workspaces, events: module.WorkspacesEvents })),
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
    load: () => import('../views/islands/side-chat-component.ts').then(module => ({ component: module.SideChat, events: module.SideChatEvents })),
  },
  {
    id: 'health',
    label: 'Health',
    icon: sm('check'),
    // Things you configure, so a Settings tab: each island gets its own host slot (`island:<id>`), or two Settings tabs in
    // one dialog collide on Foldkit's `h.submodel` slotId.
    place: 'settings',
    load: () => import('../views/islands/health-component.ts').then(module => ({ component: module.Health, events: module.HealthEvents })),
  },
  {
    id: 'backup',
    label: 'Backup',
    icon: sm('install'),
    place: 'settings',
    load: () => import('../views/islands/backup-component.ts').then(module => ({ component: module.Backup, events: module.BackupEvents })),
  },
  {
    id: 'activity',
    label: 'Activity',
    icon: sm('clock'),
    place: 'panel',
    load: () => import('../views/islands/activity-component.ts').then(module => ({ component: module.Activity, events: module.ActivityEvents })),
  },
  {
    id: 'invite',
    label: 'Invite people to this thread',
    paletteLabel: 'Invite people to this thread',
    icon: sm('users'),
    place: 'panel',
    // One invitation list per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: () => import('../views/invite-component.ts').then(module => ({ component: module.Invite, events: module.InviteEvents })),
  },
  {
    id: 'checkpoints',
    label: 'Checkpoints',
    icon: sm('clock'),
    place: 'panel',
    // One checkpoint list per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: () => import('../views/islands/checkpoints-component.ts').then(module => ({ component: module.Checkpoints, events: module.CheckpointsEvents })),
  },
  {
    id: 'approval-mode',
    label: 'Approval mode',
    icon: sm('check'),
    place: 'panel',
    // One mode control per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: () => import('../views/islands/approval-mode-component.ts'),
  },
  {
    id: 'review',
    label: 'Review',
    icon: sm('branch'),
    place: 'panel',
    // One change set per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: () => import('../views/islands/review-component.ts'),
  },
  {
    id: 'portals',
    label: 'Portals',
    icon: sm('expand'),
    place: 'panel',
    // One portal list per thread: the panel reads its thread from `IslandParams`, so two threads' panels stay apart.
    params: ['threadId'],
    load: () => import('../views/islands/portals-component.ts').then(module => ({ component: module.Portals, events: module.PortalsEvents })),
  },
  {
    id: 'members',
    label: 'Members',
    icon: sm('users'),
    place: 'settings',
    load: () => import('../views/islands/members-component.ts').then(module => ({ component: module.Members, events: module.MembersEvents })),
  },
  {
    id: 'team',
    label: 'Team',
    icon: sm('users'),
    place: 'panel',
    // One roster and one feed for the installation: the panel needs no param, and two panels keep their own owner filter.
    load: () => import('../views/islands/team-component.ts').then(module => ({ component: module.Team, events: module.TeamEvents })),
  },
  {
    id: 'skills',
    label: 'Skills',
    icon: sm('check'),
    place: 'settings',
    load: () => import('../views/islands/skills-component.ts').then(module => ({ component: module.Skills, events: module.SkillsEvents })),
  },
  {
    id: 'memory',
    label: 'Memory',
    icon: sm('chat'),
    place: 'settings',
    load: () => import('../views/islands/memory-component.ts').then(module => ({ component: module.Memory, events: module.MemoryEvents })),
  },
  {
    id: 'instructions',
    label: 'Instructions',
    icon: sm('plan'),
    place: 'settings',
    load: () => import('../views/islands/instructions-component.ts').then(module => ({ component: module.Instructions, events: module.InstructionsEvents })),
  },
  {
    id: 'notification-inbox',
    label: 'Notifications',
    icon: sm('bell'),
    place: 'panel',
    load: () =>
      import('../views/islands/notification-inbox.ts').then(module => ({ component: module.NotificationInbox, events: module.NotificationInboxEvents })),
  },
  {
    id: 'access-requests',
    label: 'Access requests',
    icon: sm('users'),
    place: 'panel',
    load: () => import('../views/islands/access-component.ts').then(module => ({ component: module.AccessRequests, events: module.AccessRequestsEvents })),
  },
  {
    id: 'discover',
    label: 'Discover',
    icon: sm('search'),
    place: 'panel',
    // The catalog is one per installation, so the panel needs no param; two panels still keep their own selected plugin.
    load: () => import('../views/discover-component.ts').then(module => ({ component: module.Discover, events: module.DiscoverEvents })),
  },
]
