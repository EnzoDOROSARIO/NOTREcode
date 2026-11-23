import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { nodeSqliteDriver } from './node-sqlite-driver.ts'
import { makeOperationsWebHandler } from './operations-http.ts'
import { makeThreadsSqlitePlugin } from './threads-sqlite-plugin.ts'

const toWebRequest = async (message: IncomingMessage, origin: string): Promise<Request> => {
  const headers = new Headers()
  for (const [name, value] of Object.entries(message.headers)) {
    if (typeof value === 'string') headers.set(name, value)
  }
  const chunks: Array<Buffer> = []
  for await (const chunk of message) chunks.push(Buffer.from(chunk))
  const method = message.method ?? 'GET'
  const url = new URL(message.url ?? '/', origin)
  if (method === 'GET' || method === 'HEAD') return new Request(url, { method, headers })
  return new Request(url, { method, headers, body: Buffer.concat(chunks) })
}

const writeWebResponse = async (response: Response, reply: ServerResponse) => {
  reply.writeHead(response.status, Object.fromEntries(response.headers))
  reply.end(Buffer.from(await response.arrayBuffer()))
}

/** VPS profile: the same plugin and HTTP contract as the Durable Object, over `node:sqlite` and `node:http`. */
export const startNodeServer = (options: { readonly databasePath: string; readonly port: number }) => {
  const database = new DatabaseSync(options.databasePath)
  const web = makeOperationsWebHandler({ plugins: [makeThreadsSqlitePlugin({ driver: nodeSqliteDriver(database) })] })
  const server: Server = createServer((message, reply) => {
    toWebRequest(message, `http://${message.headers.host ?? 'localhost'}`)
      .then(request => web.handler(request))
      .then(
        response => writeWebResponse(response, reply),
        (error: unknown) => reply.writeHead(500).end(String(error)),
      )
  })
  const listening = new Promise<number>(resolve => {
    server.listen(options.port, () => {
      const address = server.address()
      resolve(typeof address === 'object' && address !== null ? address.port : options.port)
    })
  })
  const close = async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await web.dispose()
    database.close()
  }
  return { listening, close }
}

if (import.meta.main) {
  const node = startNodeServer({ databasePath: process.env.MAOCODE_DB ?? 'maocode.db', port: Number(process.env.PORT ?? 3000) })
  const port = await node.listening
  console.log(`maocode threads on http://localhost:${port}`)
  process.once('SIGTERM', () => void node.close())
}
