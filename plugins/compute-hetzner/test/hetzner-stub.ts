import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'

export const stubToken = 'hcloud-test-token'

export interface StubServer {
  readonly id: number
  readonly name: string
  readonly serverType: string
  readonly location: string
  readonly image: string
  readonly userData: string
  readonly labels: Readonly<Record<string, string>>
  /** Status answers left before `running`. */
  polls: number
}

/** Knobs a test turns: the next creates fail with this Hetzner error; ids count up from `nextId`. */
interface StubControl {
  failCreate: { readonly status: number; readonly code: string } | null
  nextId: number
}

interface StubRequest {
  readonly method: string
  readonly path: string
  readonly query: string
  readonly authorization: string | undefined
  readonly body: string
}

const CreateBody = Schema.Struct({
  name: Schema.String,
  server_type: Schema.String,
  location: Schema.String,
  image: Schema.String,
  user_data: Schema.String,
  labels: Schema.Record(Schema.String, Schema.String),
})
const decodeCreate = Schema.decodeUnknownOption(Schema.fromJsonString(CreateBody))

const json = <Body extends object>(status: number, body: Body) => HttpServerResponse.text(JSON.stringify(body), { status, contentType: 'application/json' })
const error = (status: number, code: string, message: string) => json(status, { error: { code, message } })
const view = (server: StubServer) => ({ id: server.id, name: server.name, status: server.polls > 0 ? 'initializing' : 'running' })

/**
 * A local HTTP server answering the four Hetzner Cloud calls the adapter makes, with Hetzner's response and error
 * shapes. It records every request, serves `initializing` for `bootPolls` status reads, and calls `onCreate` with the
 * created server (the test plays cloud-init there). `failCreate` answers the next creates with an error.
 */
export const hetznerStub = (options: { readonly bootPolls?: number; readonly onCreate?: (server: StubServer) => Effect.Effect<void> } = {}) =>
  Effect.gen(function* () {
    const servers = new Map<number, StubServer>()
    const requests: Array<StubRequest> = []
    const control: StubControl = { failCreate: null, nextId: 41 }
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const url = new URL(request.url, 'http://stub')
          const body = yield* request.text.pipe(Effect.orElseSucceed(() => ''))
          requests.push({ method: request.method, path: url.pathname, query: url.search, authorization: request.headers['authorization'], body })
          if (request.headers['authorization'] !== `Bearer ${stubToken}`) return error(401, 'unauthorized', 'unable to authenticate')
          const byId = /^\/v1\/servers\/(\d+)$/.exec(url.pathname)
          if (url.pathname === '/v1/servers' && request.method === 'GET') {
            const [key, value] = (url.searchParams.get('label_selector') ?? '').split('==')
            return json(200, { servers: [...servers.values()].filter(server => key === undefined || server.labels[key] === value).map(view) })
          }
          if (url.pathname === '/v1/servers' && request.method === 'POST') {
            if (control.failCreate !== null) return error(control.failCreate.status, control.failCreate.code, 'refused by the stub')
            const decoded = decodeCreate(body)
            if (decoded._tag === 'None') return error(400, 'invalid_input', 'invalid input in fields')
            const input = decoded.value
            if ([...servers.values()].some(server => server.name === input.name)) return error(409, 'uniqueness_error', 'server name is already used')
            const server: StubServer = {
              id: control.nextId++,
              name: input.name,
              serverType: input.server_type,
              location: input.location,
              image: input.image,
              userData: input.user_data,
              labels: input.labels,
              polls: options.bootPolls ?? 2,
            }
            servers.set(server.id, server)
            if (options.onCreate !== undefined) yield* options.onCreate(server)
            return json(201, { server: view(server), action: { id: 1, command: 'create_server', status: 'running' }, root_password: null })
          }

          const id = Number(byId?.[1])
          const server = servers.get(id)
          if (server === undefined) return error(404, 'not_found', `server with ID '${id}' not found`)
          if (request.method === 'GET') {
            const answer = json(200, { server: view(server) })
            server.polls = Math.max(0, server.polls - 1)
            return answer
          }
          if (request.method === 'DELETE') {
            servers.delete(id)
            return json(200, { action: { id: 2, command: 'delete_server', status: 'running' } })
          }
          return error(404, 'not_found', 'no such route')
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { apiUrl: `${baseUrl}/v1`, servers, requests, control }
  })
