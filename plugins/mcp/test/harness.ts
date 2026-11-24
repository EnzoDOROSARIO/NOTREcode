import * as NodeServices from '@effect/platform-node/NodeServices'
import type { AnyOperation, KernelShape } from '@maocode/kernel'
import { layerEnvSecrets } from '@maocode/runtime-contracts/secrets'
import { node } from '@maocode/storage-sqlite/node'
import { ConfigProvider, Effect, Layer, Option, Stream } from 'effect'

/** The services the MCP plugin's setup needs: in-memory SQLite, the Node process spawner, and env secrets from `env`. */
export const services = (env: Record<string, string> = {}) =>
  Layer.mergeAll(
    node({ filename: ':memory:' }),
    NodeServices.layer,
    layerEnvSecrets().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))),
  )

export const fixtureServer = `${import.meta.dirname}/fixtures/fake-mcp-server.ts`

/** Waits for the first generation in which `ready` holds, without polling: the kernel publishes every swap. */
export const awaitGeneration = (kernel: KernelShape, ready: (operations: ReadonlyArray<AnyOperation>) => boolean) =>
  kernel.generations.pipe(
    Stream.mapEffect(() => kernel.operations),
    Stream.filter(ready),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  )

export const hasOperation = (id: string) => (operations: ReadonlyArray<AnyOperation>) => operations.some(operation => operation.id === id)
