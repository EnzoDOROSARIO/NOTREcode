import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { contribute, CurrentInvocation, definePlugin, delegationChain, Kernel, type KernelShape, type Participant, Verdict, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { type Right, threadsAccess } from '@maocode/members/contracts'
import { processesList } from '@maocode/processes/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { Clock, Context, Effect, Layer, Schema } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'
import { SqlClient } from 'effect/sql'
import {
  type Portal,
  PortalListed,
  PortalNotFound,
  type PortalRefusedReason,
  PortalRefused,
  PortalStorageFailure,
  portalsAudit,
  portalsClose,
  portalsConnect,
  portalsExtend,
  portalsLink,
  portalsList,
  portalsOpen,
  portalsTicket,
  operations,
} from './contracts.ts'
import { PortalsOptions, type PortalsOptions as PortalsOptionsType, settingsOf } from './settings.ts'
import { makePortalsStore, migrations, type NewPortalEvent } from './store.ts'

/**
 * Portals (VISION §5.13): one local port of a thread owner's machine, reachable by everyone who may read the thread.
 * A portal is always `127.0.0.1` on this installation: a caller names a port, never a host, and opening one probes it
 * first. Rights come from the members plugin when it is loaded (`threads.access` as the caller, which follows an
 * agent's `onBehalfOf` chain); with membership off, only the installation owner may open and connect. Expiry is
 * derived on read, so no sweeper has to run. Nothing is exposed beyond this machine: the carriers arrive in chunks C
 * and E.
 */

/** Every right, in the order `threads.access` reports them; used only while the members plugin is off. */
const allRights: ReadonlyArray<Right> = ['read', 'queue', 'steer', 'approve', 'manage']

const ticketTtlMillis = 60_000
const maxTickets = 1_000

/** `ptl_` plus 12 lowercase base32 characters (RFC 4648 alphabet), from 8 random bytes. */
const base32 = (bytes: Uint8Array): string => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  let buffer = 0
  let bits = 0
  let out = ''
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += alphabet[(buffer >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += alphabet[(buffer << (5 - bits)) & 31]
  return out
}

const refused = (reason: PortalRefusedReason, message: string, hint: string) => new PortalRefused({ reason, message, hint })

const storeFailure = (message: string) =>
  new PortalStorageFailure({ message, hint: 'Retry; if it keeps failing, check that the SQLite database file is writable and not locked.' })

const notFound = (id: string) =>
  new PortalNotFound({
    id,
    hint: 'List the portals with `mao portals list <thread>`; the id looks like `ptl_…`.',
  })

/** What a caller sees of a portal: a reader without `manage` never learns the owner's port or process name. */
const listed = (portal: Portal, canManage: boolean): PortalListed =>
  canManage
    ? portal
    : {
        id: portal.id,
        thread: portal.thread,
        owner: portal.owner,
        title: portal.title,
        createdAt: portal.createdAt,
        expiresAt: portal.expiresAt,
        closedAt: portal.closedAt,
        status: portal.status,
      }

const exposures = exposeTools({
  name: 'portals',
  entries: [
    {
      _tag: 'Tool',
      operation: portalsOpen.id,
      title: 'Open a local portal on a thread',
      cli: {
        positional: ['thread'],
        flags: { port: 'port', process: 'process', portName: 'port-name', title: 'title', ttlSeconds: 'ttl-seconds' },
        capabilities: [],
      },
      render: { _tag: 'Text', lines: [{ status: 'opened {id}: 127.0.0.1:{port}' }, 'expires {expiresAt|time}'] },
    },
    {
      _tag: 'Tool',
      operation: portalsList.id,
      title: 'A thread’s portals',
      cli: { positional: ['thread'], capabilities: [] },
      render: {
        _tag: 'Table',
        columns: [
          { label: 'id', value: '{id}' },
          { label: 'port', value: '{port}' },
          { label: 'status', value: '{status}' },
          { label: 'expires', value: '{expiresAt|time}' },
        ],
        empty: 'no portal.',
      },
    },
    {
      _tag: 'Tool',
      operation: portalsClose.id,
      destructive: true,
      title: 'Close a portal',
      cli: { positional: ['id'], capabilities: [] },
      render: { _tag: 'Text', lines: [{ status: 'closed {id}; every open channel ends now.' }] },
    },
    {
      _tag: 'Tool',
      operation: portalsExtend.id,
      title: 'Extend a portal’s lifetime',
      cli: { positional: ['portal'], flags: { ttlSeconds: 'ttl-seconds' }, capabilities: [] },
      render: { _tag: 'Text', lines: ['{id} now expires {expiresAt|time}'] },
    },
    {
      _tag: 'Tool',
      operation: portalsTicket.id,
      title: 'A gateway ticket for a portal',
      cli: { positional: ['id'], capabilities: [] },
      render: { _tag: 'Text', lines: ['{url}'] },
    },
    {
      _tag: 'Tool',
      operation: portalsLink.id,
      title: 'A portal link for another installation',
      cli: { positional: ['id'], capabilities: [] },
      render: { _tag: 'Text', lines: ['{link}'] },
    },
    {
      _tag: 'Tool',
      operation: portalsAudit.id,
      title: 'A thread’s portal activity',
      cli: { positional: ['thread'], capabilities: [] },
      render: {
        _tag: 'Table',
        columns: [
          { label: 'at', value: '{at|time}' },
          { label: 'kind', value: '{kind}' },
          { label: 'participant', value: '{participant}' },
          { label: 'carrier', value: '{carrier}' },
          { label: 'streams', value: '{streams}' },
        ],
        empty: 'no portal activity.',
      },
    },
    {
      _tag: 'Internal',
      operation: portalsConnect.id,
      reason: 'the one access check every carrier runs as the viewer; it is never offered as a tool',
    },
  ],
})

/** `plugins.builtin.portals.config` plus the seams the host (or a test) needs. */
export interface PortalsPluginOptions extends PortalsOptionsType {
  /** Ports the runtime's own server and its transport listen on: never a portal target. The runtime fills this. */
  readonly reservedPorts?: ReadonlyArray<number> | undefined
  /** The installation owner participant: the only caller that opens or connects while the members plugin is off. */
  readonly owner?: Participant | undefined
  /** Test and host injection: a fixed clock. Omitted uses `Clock.currentTimeMillis`. */
  readonly now?: Effect.Effect<number> | undefined
}

export const portalsPlugin = (options: PortalsPluginOptions = {}) =>
  definePlugin({
    id: 'portals',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = settingsOf(yield* Schema.decodeUnknownEffect(PortalsOptions)(options))
      const reservedPorts = new Set(options.reservedPorts ?? [])
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'portals', migrations })
      const store = makePortalsStore(sql)
      const crypto = yield* Layer.build(Layer.mergeAll(Digest.layerWebCrypto, SecureRandom.layerWebCrypto))
      const digest = Context.get(crypto, Digest.Digest)
      const random = Context.get(crypto, SecureRandom.SecureRandom)
      const now = options.now ?? Clock.currentTimeMillis

      /** Gateway tickets, hashed and single use (60 s): process memory, bounded, reset with the process. */
      const tickets = new Map<string, { readonly portal: string; readonly expiresAt: number }>()

      const newPortalId = Effect.map(random.randomBytes(8), bytes => `ptl_${base32(bytes).slice(0, 12)}`)
      const randomToken = Effect.map(random.randomBytes(32), bytes => Base64Url.encode(bytes))
      const hashTicket = (token: string) => digest.digestHex(Digest.sha256, new TextEncoder().encode(token))

      const rememberTicket = (hash: string, ticket: { readonly portal: string; readonly expiresAt: number }) => {
        tickets.set(hash, ticket)
        if (tickets.size <= maxTickets) return
        const oldest = tickets.keys().next()
        if (!oldest.done) tickets.delete(oldest.value)
      }

      const record = (event: Omit<NewPortalEvent, 'streams' | 'bytesIn' | 'bytesOut'>): Effect.Effect<void, PortalStorageFailure> =>
        store.recordEvent({ ...event, streams: 0, bytesIn: 0, bytesOut: 0 })

      /** The installation owner, or an agent acting for it: the fallback when the members plugin is not loaded. */
      const ownerId = options.owner?.id
      const ownerHolds = (participant: Participant): boolean => ownerId !== undefined && delegationChain(participant).some(hop => hop.id === ownerId)

      /**
       * The caller's rights on a thread. Members loaded: `threads.access` as the caller decides, so an agent acting for
       * a manager has the manager's rights and a guest the invitation's. Members off: only the installation owner (or
       * its agent) may do anything, and everyone else gets `members-off`.
       */
      const rightsOn = (kernel: KernelShape, thread: string): Effect.Effect<ReadonlyArray<Right>, PortalRefused | PortalStorageFailure> =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const loaded = yield* kernel.operations
          if (!loaded.some(operation => operation.id === threadsAccess.id)) {
            if (ownerHolds(invocation.participant)) return allRights
            return yield* refused(
              'members-off',
              `${invocation.participant.id} is not this installation's owner, and membership is off`,
              'Ask the installation owner to open the portal, or turn membership on with `mao orgs create <id>`.',
            )
          }
          return yield* kernel.invoke(threadsAccess, { thread }).pipe(
            Effect.map(access => access.rights),
            // Each tag keeps its meaning; a failure that is not the members guard's own is not turned into success.
            Effect.mapError(error => {
              switch (error._tag) {
                case 'OperationDenied':
                  return refused('forbidden', error.reason, error.hint ?? `Ask a thread manager to share the thread with you.`)
                case 'MembersFailure':
                  return refused('invalid', `the thread ${thread} cannot be read: ${error.message}`, error.hint)
                case 'ResolutionError':
                  return refused(
                    'members-off',
                    `membership is not answering, so nobody but the owner may open a portal`,
                    'Retry; if it keeps failing, check that the members plugin is healthy (`mao doctor`).',
                  )
                default:
                  return storeFailure(`the thread access could not be checked (${error._tag})`)
              }
            }),
          )
        })

      const requireRight = (kernel: KernelShape, thread: string, right: Right): Effect.Effect<ReadonlyArray<Right>, PortalRefused | PortalStorageFailure> =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const held = yield* rightsOn(kernel, thread)
          if (held.includes(right)) return held
          const hint =
            right === 'manage'
              ? `Ask a thread manager to do it, or have the thread shared with you: \`mao threads share ${thread} --with ${invocation.participant.id} --rights manage\`.`
              : `Ask a thread manager to share the thread with you: \`mao threads share ${thread} --with ${invocation.participant.id} --rights read\`.`
          return yield* refused('forbidden', `${invocation.participant.id} needs the ${right} right on thread ${thread} to do this`, hint)
        })

      const portalById = (id: string, at: number): Effect.Effect<Portal, PortalNotFound | PortalStorageFailure> =>
        Effect.flatMap(store.byId({ id, now: at }), portal => (portal === null ? Effect.fail(notFound(id)) : Effect.succeed(portal)))

      /** Resolve the port from `port`, or from the named process's exported ports through `processes.list`. */
      const resolvePort = (
        kernel: KernelShape,
        input: { readonly port?: number | undefined; readonly process?: string | undefined; readonly portName?: string | undefined },
      ): Effect.Effect<number, PortalRefused | PortalStorageFailure> =>
        Effect.gen(function* () {
          if (input.port !== undefined) return input.port
          if (input.process === undefined)
            return yield* refused(
              'invalid',
              'no port to open',
              'Pass the dev server port (`mao portals open <thread> --port 5173`), or name a `process` whose exported port carries the portal.',
            )
          const loaded = yield* kernel.operations
          if (!loaded.some(operation => operation.id === processesList.id))
            return yield* refused(
              'invalid',
              `the process ${input.process} cannot be resolved: the processes plugin is not loaded`,
              'Run `mao plugins enable processes`, or pass the port with `--port`.',
            )
          const processes = yield* kernel
            .invoke(processesList, {})
            .pipe(Effect.mapError(error => storeFailure(`the process list could not be read (${error._tag})`)))
          const found = processes.find(process => process.name === input.process)
          if (found === undefined)
            return yield* refused(
              'invalid',
              `no process ${input.process}`,
              'List the processes with `mao processes list`, start it, or pass the port with `--port`.',
            )
          const named = Object.entries(found.ports).find(([name]) => name === input.portName) ?? Object.entries(found.ports)[0]
          if (named === undefined)
            return yield* refused(
              'invalid',
              `the process ${input.process} exports no port${input.portName === undefined ? '' : ` named ${input.portName}`}`,
              'Pass the port it actually listens on with `--port`, or start the process with an exported port.',
            )
          return named[1]
        })

      /**
       * A TCP connection to 127.0.0.1:<port>, closed at once. `makeNet` alone connects lazily: acquiring the reader is
       * what establishes the connection, so that is the check. Any socket failure means nothing usable listens there.
       */
      const probeListening = (port: number): Effect.Effect<void, PortalRefused> =>
        Effect.scoped(
          Effect.gen(function* () {
            const socket = yield* NodeSocket.makeNet({ host: '127.0.0.1', port, openTimeout: 1_000 })
            yield* socket.reader
          }),
        ).pipe(
          Effect.asVoid,
          Effect.catchTag('SocketError', () =>
            Effect.fail(
              refused(
                'not-listening',
                `nothing is listening on 127.0.0.1:${port}`,
                `Start the app on port ${port} and check that it accepts a TCP connection on 127.0.0.1, then retry.`,
              ),
            ),
          ),
        )

      const open = (input: {
        readonly thread: string
        readonly port?: number | undefined
        readonly process?: string | undefined
        readonly portName?: string | undefined
        readonly title?: string | undefined
        readonly ttlSeconds?: number | undefined
      }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          yield* requireRight(kernel, input.thread, 'manage')
          const port = yield* resolvePort(kernel, input)
          if (reservedPorts.has(port))
            return yield* refused(
              'reserved',
              `port ${port} belongs to maocode's own server or transport`,
              "Open the portal on the app's dev server port instead: `mao portals open <thread> --port <dev port>`.",
            )
          const ttlSeconds = input.ttlSeconds ?? settings.defaultTtlSeconds
          if (ttlSeconds > settings.maxTtlSeconds)
            return yield* refused(
              'invalid',
              `${ttlSeconds} s is past portals.maxTtlSeconds (${settings.maxTtlSeconds} s)`,
              `Open it with at most --ttl-seconds ${settings.maxTtlSeconds}, or raise portals.maxTtlSeconds in the plugin config.`,
            )
          yield* probeListening(port)
          const at = yield* now
          const id = yield* newPortalId
          const portal: Portal = {
            id,
            thread: input.thread,
            owner: invocation.participant.id,
            port,
            process: input.process ?? null,
            title: input.title ?? `127.0.0.1:${port}`,
            createdAt: at,
            expiresAt: at + ttlSeconds * 1_000,
            closedAt: null,
            status: 'open',
          }
          yield* store.insert(portal)
          yield* record({ portal: id, thread: input.thread, at, kind: 'opened', participant: invocation.participant.id, carrier: null })
          return portal
        }).pipe(Effect.withSpan('portal open'))

      const close = (input: { readonly id: string; readonly confirm: true }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          const at = yield* now
          const portal = yield* portalById(input.id, at)
          yield* requireRight(kernel, portal.thread, 'manage')
          if (portal.closedAt !== null) return portal
          const closed = yield* store.close({ id: portal.id, at })
          if (closed === null) return yield* notFound(portal.id)
          yield* record({ portal: portal.id, thread: portal.thread, at, kind: 'closed', participant: invocation.participant.id, carrier: null })
          return closed
        }).pipe(Effect.withSpan('portal close'))

      const extend = (input: { readonly portal: string; readonly ttlSeconds: number }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          const at = yield* now
          const portal = yield* portalById(input.portal, at)
          yield* requireRight(kernel, portal.thread, 'manage')
          if (portal.closedAt !== null)
            return yield* refused('closed', `the portal ${portal.id} is closed`, 'Open a new portal for that port; a closed portal cannot be reopened.')
          if (portal.expiresAt <= at)
            return yield* refused('expired', `the portal ${portal.id} expired`, 'Open a new portal for that port; an expired portal cannot be extended.')
          const expiresAt = Math.max(portal.expiresAt, at + input.ttlSeconds * 1_000)
          const extended = yield* store.extend({ id: portal.id, expiresAt, now: at })
          if (extended === null) return yield* notFound(portal.id)
          yield* record({ portal: portal.id, thread: portal.thread, at, kind: 'extended', participant: invocation.participant.id, carrier: null })
          return extended
        }).pipe(Effect.withSpan('portal extend'))

      const list = (input: { readonly thread: string }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const held = yield* requireRight(kernel, input.thread, 'read')
          const at = yield* now
          const portals = yield* store.list({ thread: input.thread, now: at })
          const canManage = held.includes('manage')
          return portals.map(portal => listed(portal, canManage))
        }).pipe(Effect.withSpan('portal list'))

      const audit = (input: { readonly thread: string }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* requireRight(kernel, input.thread, 'manage')
          return yield* store.events({ thread: input.thread, limit: 1_000 })
        }).pipe(Effect.withSpan('portal audit'))

      /** Refuse a portal that is no longer open, recording the reason once: a carrier never reaches a dead port. */
      const ensureOpen = (portal: Portal, at: number, participant: string) =>
        Effect.gen(function* () {
          if (portal.closedAt !== null)
            return yield* refused('closed', `the portal ${portal.id} is closed`, 'Ask the thread manager to open a new portal for that port.')
          if (portal.expiresAt <= at) {
            yield* record({ portal: portal.id, thread: portal.thread, at, kind: 'expired', participant, carrier: null })
            return yield* refused('expired', `the portal ${portal.id} expired`, 'Ask the thread manager to open a new portal for that port.')
          }
        })

      const ticket = (input: { readonly id: string }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          const at = yield* now
          const portal = yield* portalById(input.id, at)
          yield* requireRight(kernel, portal.thread, 'read')
          yield* ensureOpen(portal, at, invocation.participant.id)
          const token = yield* randomToken
          rememberTicket(yield* hashTicket(token), { portal: portal.id, expiresAt: at + ticketTtlMillis })
          return { url: `/__mao_portal/enter?t=${token}` }
        }).pipe(Effect.withSpan('portal ticket'))

      const link = (input: { readonly id: string }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const at = yield* now
          const portal = yield* portalById(input.id, at)
          yield* requireRight(kernel, portal.thread, 'read')
          return { link: `mao-portal:${portal.id}` }
        }).pipe(Effect.withSpan('portal link'))

      const connect = (input: { readonly id: string }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          const at = yield* now
          const portal = yield* portalById(input.id, at)
          yield* requireRight(kernel, portal.thread, 'read')
          yield* ensureOpen(portal, at, invocation.participant.id)
          yield* record({ portal: portal.id, thread: portal.thread, at, kind: 'connected', participant: invocation.participant.id, carrier: null })
          return { port: portal.port }
        }).pipe(Effect.withSpan('portal connect'))

      return [
        contribute(portalsOpen).impl({ name: 'sqlite-listen', strength: 'default', run: open }),
        contribute(portalsClose).impl({ name: 'sqlite-listen', strength: 'default', run: close }),
        contribute(portalsExtend).impl({ name: 'sqlite-listen', strength: 'default', run: extend }),
        contribute(portalsList).impl({ name: 'sqlite-listen', strength: 'default', run: list }),
        contribute(portalsAudit).impl({ name: 'sqlite-listen', strength: 'default', run: audit }),
        contribute(portalsTicket).impl({ name: 'gateway', strength: 'default', run: ticket }),
        contribute(portalsLink).impl({ name: 'installation', strength: 'default', run: link }),
        contribute(portalsConnect).impl({ name: 'sqlite-listen', strength: 'default', run: connect }),
        // Extending past the configured maximum is the one TTL that needs a person: a longer portal is a longer
        // exposure of this machine's dev server, and the approval keeps that decision with its owner.
        contribute(portalsExtend).admit({
          name: 'ttl-approval',
          guard: input =>
            input.ttlSeconds > settings.maxTtlSeconds
              ? Effect.succeed(
                  Verdict.ask(`extending a portal to ${input.ttlSeconds} s is past portals.maxTtlSeconds (${settings.maxTtlSeconds} s); a person must approve`),
                )
              : Effect.succeed(Verdict.allow),
        }),
        whenLoaded(exposures),
      ]
    }),
  })
