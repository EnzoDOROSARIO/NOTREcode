import type { IslandEvents, IslandModule, IslandParams } from './island.ts'
import type { KernelClient } from '../kernel-client.ts'

/**
 * Where each island's component lives: the `load` half of every registry entry (`effect-ui/islands.ts`), in a chunk of
 * its own. The entry stays in the page — the shell needs every id, label, icon and place before the first render — but
 * the twenty specifiers and their `.then` shapes do not: they load once, with the first island a page opens, and the
 * component itself loads after them (`test/bundle-budget.test.ts` pins that no component rides along with the page).
 */

/** One island's module, as every entry declares it: the component and its events, side by side. */
type IslandLoad = () => Promise<IslandModule<IslandEvents, KernelClient | IslandParams>>

/** Every registered island's specifier, by the entry's `id`. Vite turns each `import()` into that island's own chunk. */
const loaders = {
  workspaces: () => import('../views/islands/workspaces-component.ts'),
  'side-chat': () => import('../views/islands/side-chat-component.ts').then(module => ({ component: module.SideChat, events: module.SideChatEvents })),
  health: () => import('../views/islands/health-component.ts').then(module => ({ component: module.Health, events: module.HealthEvents })),
  backup: () => import('../views/islands/backup-component.ts').then(module => ({ component: module.Backup, events: module.BackupEvents })),
  activity: () => import('../views/islands/activity-component.ts').then(module => ({ component: module.Activity, events: module.ActivityEvents })),
  invite: () => import('../views/invite-component.ts').then(module => ({ component: module.Invite, events: module.InviteEvents })),
  checkpoints: () => import('../views/islands/checkpoints-component.ts').then(module => ({ component: module.Checkpoints, events: module.CheckpointsEvents })),
  'approval-mode': () => import('../views/islands/approval-mode-component.ts'),
  review: () => import('../views/islands/review-component.ts'),
  portals: () => import('../views/islands/portals-component.ts').then(module => ({ component: module.Portals, events: module.PortalsEvents })),
  members: () => import('../views/islands/members-component.ts').then(module => ({ component: module.Members, events: module.MembersEvents })),
  team: () => import('../views/islands/team-component.ts').then(module => ({ component: module.Team, events: module.TeamEvents })),
  skills: () => import('../views/islands/skills-component.ts').then(module => ({ component: module.Skills, events: module.SkillsEvents })),
  memory: () => import('../views/islands/memory-component.ts').then(module => ({ component: module.Memory, events: module.MemoryEvents })),
  instructions: () =>
    import('../views/islands/instructions-component.ts').then(module => ({ component: module.Instructions, events: module.InstructionsEvents })),
  'notification-inbox': () =>
    import('../views/islands/notification-inbox.ts').then(module => ({ component: module.NotificationInbox, events: module.NotificationInboxEvents })),
  'access-requests': () =>
    import('../views/islands/access-component.ts').then(module => ({ component: module.AccessRequests, events: module.AccessRequestsEvents })),
  'past-sessions': () =>
    import('../views/islands/past-sessions-component.ts').then(module => ({ component: module.PastSessions, events: module.PastSessionsEvents })),
  models: () => import('../views/islands/models-component.ts'),
  'mcp-servers': () => import('../views/islands/mcp-servers-component.ts'),
  triggers: () => import('../views/islands/triggers-component.ts').then(module => ({ component: module.Triggers, events: module.TriggersEvents })),
  improve: () => import('../views/islands/improve-component.ts').then(module => ({ component: module.Improve, events: module.ImproveEvents })),
  discover: () => import('../views/discover-component.ts'),
  session: () => import('../views/islands/session.ts'),
} as const satisfies Readonly<Record<string, IslandLoad>>

/** The island ids this table can load: the registry's `id` values (`effect-ui/islands.ts`). */
export type IslandId = keyof typeof loaders

/** One island's module, by its registry id. */
export const loadIsland = (id: IslandId): Promise<IslandModule<IslandEvents, KernelClient | IslandParams>> => loaders[id]()
