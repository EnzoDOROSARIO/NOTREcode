import * as NodeServices from '@effect/platform-node/NodeServices'
import type { Participant } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import type { AnyOperation } from '@notrecode/kernel/operation'
import { layerEnvSecrets } from '@notrecode/runtime-contracts/secrets'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { ConfigProvider, Effect, Layer, Option, Stream } from 'effect'
import { McpProtocol, McpSchema, McpServer, McpTest } from 'effect/ai'
import { mcpRegistrations } from '../src/index.ts'

/** The services the MCP plugin's setup needs: in-memory SQLite, the Node process spawner, and env secrets from `env`. */
export const services = (env: Record<string, string> = {}) =>
  Layer.mergeAll(
    SqlitePlatform.node({ filename: ':memory:' }),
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

/** What the client's user answers an `elicitation/create`: the three MCP actions. */
export type ElicitAnswer = 'accept' | 'decline' | 'cancel'

const elicitingCapabilities = new McpSchema.ClientCapabilities({ elicitation: {} })

/** The accept a scripted `approve` form hands back: the harness asks `{ approve: boolean }`. */
const accepted = new McpSchema.ElicitAcceptResult({ action: 'accept', content: { approve: true } })

/** The user at the other end of one scripted client: their answer, and every request the server sent them. */
const answeringUser = (answer: ElicitAnswer, asked: Array<McpSchema.ElicitRequestFormParams>): McpSchema.McpReverseClient => ({
  listRoots: () => Effect.die('the scripted client serves no roots'),
  createMessage: () => Effect.die('the scripted client samples nothing'),
  elicit: request =>
    'requestedSchema' in request
      ? Effect.sync(() => {
          asked.push(request)
          return answer === 'accept' ? accepted : new McpSchema.ElicitDeclineResult({ action: answer })
        })
      : Effect.die('the harness asks a form, so the scripted client answers forms only'),
})

/**
 * An in-process `McpTest` client whose user answers `elicitation/create`. `McpTest` answers every server-to-client
 * request with method-not-found, so an `Ask` guard always came back as the deny hint; the middleware below supplies the
 * client of one scripted answer instead, and `asked` collects each elicitation request the server made, in order.
 */
export const connectAnswering = (
  options: { readonly kernel: KernelShape; readonly onBehalfOf: Participant; readonly answer: ElicitAnswer },
  asked: Array<McpSchema.ElicitRequestFormParams>,
) => {
  const client = McpSchema.McpServerClient.of({
    clientId: 0,
    protocolVersion: '2025-11-25',
    clientCapabilities: elicitingCapabilities,
    clientInfo: { name: 'answering-client', version: '0' },
    initializePayload: {
      protocolVersion: '2025-11-25',
      capabilities: elicitingCapabilities,
      clientInfo: { name: 'answering-client', version: '0' },
    },
    getClient: Effect.succeed(answeringUser(options.answer, asked)),
  })
  return McpTest.makeClient(
    Layer.merge(
      mcpRegistrations({ kernel: options.kernel, onBehalfOf: options.onBehalfOf }),
      McpServer.middleware(effect => Effect.provideService(effect, McpSchema.McpServerClient, client), { global: true }),
    ),
    { protocols: [McpProtocol.v2025_11_25], clientCapabilities: elicitingCapabilities },
  )
}
