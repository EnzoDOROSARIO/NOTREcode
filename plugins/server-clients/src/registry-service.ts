import { Context } from 'effect'
import type { ConnectionRegistry } from '@maocode/transport'

/**
 * The transport's connection registry for this process, when the process serves one. `profiles.ts` creates the registry
 * once per server profile and provides it here, so the transport, the relay host and this plugin's reads all see the
 * same sessions. A process that runs no server has no such service: the plugin answers `serving: false` and never
 * touches the database.
 */
export class ServerConnections extends Context.Service<ServerConnections, ConnectionRegistry>()('maocode/ServerConnections') {}
