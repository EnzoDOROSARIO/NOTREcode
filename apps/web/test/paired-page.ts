import { pageCallOp, pageToolsOp } from '@maocode/webmcp/contracts'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { click, openMenu, type Viewport } from './dev-session.ts'

export const pageCaller = (page: Page) =>
  Effect.promise(async () => {
    const meta = (name: string) => page.locator(`meta[name="${name}"]`).getAttribute('content')
    const ws = await meta('maocode-ws')
    const token = await meta('maocode-token')
    if (ws === null || token === null) throw new Error('Dev session is not authenticated')
    const origin = ws.replace(/^ws/u, 'http')
    return (operation: string, input: Schema.Json) =>
      Effect.promise(async () => {
        const response = await fetch(`${origin}/invoke/${operation}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(input),
        })
        return { ok: response.ok, body: Schema.decodeUnknownSync(Schema.Json)(await response.json()) }
      })
  })

const pairPage = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openMenu(page, viewport)
    yield* click(page, 'button', 'Pair WebMCP')
    const pairing = yield* Effect.promise(() => page.locator('#webmcp-pairing-id').innerText())
    if (viewport.width < 768) yield* click(page, 'button', 'Close menu')
    return pairing
  })

export const pairedTools = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    const request = yield* pageCaller(page)
    const pairing = yield* pairPage(page, viewport)
    const list = request(pageToolsOp.id, { pairing }).pipe(Effect.map(reply => Schema.decodeUnknownSync(pageToolsOp.output)(reply.body).tools))
    const call = (tool: string, input: Schema.Json = {}) =>
      request(pageCallOp.id, { pairing, tool, input }).pipe(
        Effect.map(reply => {
          if (!reply.ok) return { isError: true, content: [{ text: JSON.stringify(reply.body) }], structuredContent: undefined }
          const output = Schema.decodeUnknownSync(pageCallOp.output)(reply.body)
          return { isError: false, content: [{ text: output.text }], structuredContent: output.structuredContent }
        }),
      )
    return { pairing, call, list, request }
  })
