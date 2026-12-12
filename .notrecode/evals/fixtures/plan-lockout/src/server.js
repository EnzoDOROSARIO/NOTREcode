import { createServer } from 'node:http'

const users = new Map([['ada', 'correct horse']])

const readJson = request =>
  new Promise(resolve => {
    let body = ''
    request.on('data', chunk => (body += chunk))
    request.on('end', () => resolve(JSON.parse(body || '{}')))
  })

export const server = createServer(async (request, response) => {
  if (request.method === 'POST' && request.url === '/login') {
    const { user, password } = await readJson(request)
    const ok = users.get(user) === password
    response.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' })
    response.end(JSON.stringify(ok ? { ok: true } : { ok: false, error: 'wrong user or password' }))
    return
  }
  response.writeHead(404).end()
})
