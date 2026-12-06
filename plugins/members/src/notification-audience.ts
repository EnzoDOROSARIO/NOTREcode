import { defineOperation } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { NotificationAudienceUnsupported, NotificationRecipient, RouteRequest } from '@maocode/runtime-contracts/notifications'
import { runsApprove } from '@maocode/runs/contracts'
import { threadsGet } from '@maocode/threads/contracts'
import { Schema } from 'effect'
import type { Visibility } from './contracts.ts'
import { Policy, type Snapshot, type ThreadFacts } from './policy.ts'

/**
 * Who a notification event reaches when membership decides: the Owner audience and a thread's readers. The routing plugin
 * asks it in-process; a producer never imports this module, and no audience ever falls back to `local`.
 *
 * The Team audience belongs to the team plugin, which owns the signed roster: membership answers it with `Unsupported`
 * instead of guessing people it does not know.
 */

/** How many recipients one event may reach here; a wider audience is refused rather than truncated. */
export const audienceLimit = 200

/** The stored rows are installation-agnostic, so an audience this module names is local to the publisher's installation. */
const recipientOf = (options: { readonly id: string; readonly installation: string | null }): NotificationRecipient => ({
  id: options.id,
  kind: 'human',
  installation: options.installation,
})

/**
 * The audience rules, as pure data → ids, so each one is testable without a kernel. A recipient is the person behind a
 * participant id: membership rows record who joined and with which role, never an agent or a service kind, and a browser
 * guest is never one — a guest has no inbox to read.
 */
export class MembershipAudience {
  /** Whether membership says this subject may read the thread, by the same rule the guard uses. */
  static readonly reads = (options: {
    readonly snapshot: Snapshot
    readonly installationOwners: ReadonlySet<string>
    readonly defaultVisibility: Visibility
    readonly thread: ThreadFacts
    readonly subject: string
  }): boolean =>
    !Policy.isGuest(options.subject) &&
    Policy.decide({
      snapshot: options.snapshot,
      subject: options.subject,
      installationOwners: options.installationOwners,
      operation: threadsGet.id,
      right: 'read',
      thread: options.thread,
      project: options.thread.project,
      defaultVisibility: options.defaultVisibility,
    }).allowed

  /**
   * The people who own this installation: the configured owners, and the owner of each organization (an installation
   * owner hears about every organization it runs). A project-scoped `owner` grant is a role in that project, not an owner
   * of the installation, so it stays out.
   */
  static readonly owners = (options: { readonly snapshot: Snapshot; readonly installationOwners: ReadonlySet<string> }): ReadonlyArray<string> =>
    [
      ...new Set([
        ...options.installationOwners,
        ...options.snapshot.memberships.filter(row => row.role === 'owner' && row.project === null).map(row => row.participant),
      ]),
    ].sort()

  /**
   * The people who may read one thread now: its creator, every explicit grant of `read`, the members of the organization
   * its project belongs to, and the installation owners. A share revoked before the event leaves its reader out, a private
   * thread keeps only the people the guard would let through, and `except` (typically the author) is left out.
   */
  static readonly thread = (options: {
    readonly snapshot: Snapshot
    readonly installationOwners: ReadonlySet<string>
    readonly defaultVisibility: Visibility
    readonly thread: ThreadFacts
    readonly except: string | undefined
  }): ReadonlyArray<string> => {
    const setting = Policy.settingOf({ snapshot: options.snapshot, thread: options.thread, defaultVisibility: options.defaultVisibility })
    const org = Policy.orgOf(options.snapshot, options.thread.project)
    const named = [
      options.thread.createdBy,
      ...setting.grants.filter(grant => grant.rights.includes('read')).map(grant => grant.participant),
      ...(org === undefined ? [] : options.snapshot.memberships.filter(row => row.org === org.id).map(row => row.participant)),
      ...options.installationOwners,
    ]
    return [...new Set(named)].filter(subject => subject !== options.except && MembershipAudience.reads({ ...options, subject })).sort()
  }

  /**
   * Who an approval in one thread asks (multiplayer M10, Needs action): its creator, the person whose turn asks and the
   * people it is shared with, each only while the guard would let them approve there. An organization member with no
   * stake in the thread is not asked, a viewer never, and a guest has no inbox.
   */
  static readonly deciders = (options: {
    readonly snapshot: Snapshot
    readonly installationOwners: ReadonlySet<string>
    readonly defaultVisibility: Visibility
    readonly thread: ThreadFacts
    readonly starter: string | undefined
  }): ReadonlyArray<string> => {
    const setting = Policy.settingOf({ snapshot: options.snapshot, thread: options.thread, defaultVisibility: options.defaultVisibility })
    const named = [
      options.thread.createdBy,
      ...(options.starter === undefined ? [] : [options.starter]),
      ...setting.grants.filter(grant => grant.rights.includes('approve')).map(grant => grant.participant),
    ]
    return [...new Set(named)]
      .filter(
        subject =>
          !Policy.isGuest(subject) &&
          Policy.decide({
            snapshot: options.snapshot,
            subject,
            installationOwners: options.installationOwners,
            operation: runsApprove.id,
            right: 'approve',
            thread: options.thread,
            project: options.thread.project,
            defaultVisibility: options.defaultVisibility,
          }).allowed,
      )
      .sort()
  }

  /** The recipients of one audience, once its ids are known: people of this installation, never truncated. */
  static readonly recipients = (options: { readonly ids: ReadonlyArray<string>; readonly installation: string | null }): ReadonlyArray<NotificationRecipient> =>
    options.ids.map(id => recipientOf({ id, installation: options.installation }))

  /** A wider audience than this installation routes is refused, so nothing silently loses people at the edge. */
  static readonly overflow = (recipients: ReadonlyArray<NotificationRecipient>): boolean => recipients.length > audienceLimit
}

/** An audience this installation refuses to guess, with the recovery path whoever publishes it can act on. */
export const audienceUnsupported = (audience: string, message: string, hint: string) => new NotificationAudienceUnsupported({ audience, message, hint })

export const membersNotificationAudience = defineOperation({
  id: 'members.notificationAudience',
  kind: 'query',
  version: '1',
  description:
    'Resolve a notification audience through membership: the people who own the installation (Owner), the participants who may read one thread (Thread), the people an approval in one thread asks (Deciders), and one named or calling person. Internal: the routing and inbox adapters ask it in-process when they publish, and it answers `Unsupported` for an audience membership does not decide (Team).',
  input: RouteRequest,
  output: Schema.Array(NotificationRecipient),
  error: NotificationAudienceUnsupported,
})

/**
 * In-process only: the router and the center ask it while they publish, and a transport caller must not enumerate who
 * would hear about an event or which thread a participant may read.
 */
export const notificationAudienceExposure = exposeTools({
  name: 'members-notification-audience',
  entries: [
    {
      _tag: 'Internal',
      operation: membersNotificationAudience.id,
      reason:
        'The routing and inbox adapters resolve an audience in-process when they publish an event; a transport caller must not enumerate recipients or infer a thread audience.',
    },
  ],
})
