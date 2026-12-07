import * as NodeSocket from '@effect/platform-node/NodeSocket'

/** The loopback connection to a keeper: the Node socket adapter, kept in this one module (no-node-imports rule). */
export const dialKeeper = (port: number) => NodeSocket.makeNet({ host: '127.0.0.1', port, openTimeout: '5 seconds' })
