import { assert, describe, it } from '@effect/vitest'
import { LspProtocol } from '../src/lsp/protocol.ts'

const encoder = new TextEncoder()

describe('LSP base protocol framing', () => {
  it('frames a body with its byte length and parses it back, counting bytes not characters', () => {
    const message = { jsonrpc: '2.0', id: 1, result: { text: 'héllo 🚀' } }
    const body = encoder.encode(JSON.stringify(message))
    const framed = LspProtocol.frame(message)
    const header = `Content-Length: ${body.length}\r\n\r\n`
    assert.strictEqual(new TextDecoder().decode(framed.subarray(0, encoder.encode(header).length)), header)
    assert.deepStrictEqual(framed.subarray(encoder.encode(header).length), body)
    const parser = LspProtocol.parser()
    assert.deepStrictEqual(parser.push(framed), [message])
    assert.strictEqual(parser.pending, 0)
  })

  it('holds an incomplete frame until the rest arrives, across every split point', () => {
    const message = { jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///a.ts' } }
    const framed = LspProtocol.frame(message)
    for (let split = 1; split < framed.length; split++) {
      const parser = LspProtocol.parser()
      assert.deepStrictEqual(parser.push(framed.subarray(0, split)), [], `split ${split} produced a frame early`)
      assert.isAbove(parser.pending, 0)
      assert.deepStrictEqual(parser.push(framed.subarray(split)), [message])
      assert.strictEqual(parser.pending, 0)
    }
  })

  it('parses several frames from one chunk and ignores header case', () => {
    const first = { jsonrpc: '2.0', id: 1, result: null }
    const second = { jsonrpc: '2.0', id: 2, result: [] }
    const one = LspProtocol.frame(first)
    const two = LspProtocol.frame(second)
    const chunk = new Uint8Array(one.length + two.length)
    chunk.set(one, 0)
    chunk.set(two, one.length)
    const parser = LspProtocol.parser()
    assert.deepStrictEqual(parser.push(chunk), [first, second])
    const loud = encoder.encode('content-length: 17\r\nContent-Type: application/vscode-jsonrpc\r\n\r\n{"jsonrpc":"2.0"}')
    assert.deepStrictEqual(LspProtocol.parser().push(loud), [{ jsonrpc: '2.0' }])
  })

  it('resynchronizes after a header without Content-Length and keeps the next frame', () => {
    const broken = encoder.encode('Content-Type: text/plain\r\n\r\nwhatever')
    const good = LspProtocol.frame({ jsonrpc: '2.0', id: 3, result: 'ok' })
    const combined = new Uint8Array(broken.length + good.length)
    combined.set(broken, 0)
    combined.set(good, broken.length)
    assert.deepStrictEqual(LspProtocol.parser().push(combined), [{ jsonrpc: '2.0', id: 3, result: 'ok' }])
  })

  it('drops a malformed body but keeps the frames after it', () => {
    const body = encoder.encode('{not json')
    const header = encoder.encode(`Content-Length: ${body.length}\r\n\r\n`)
    const good = LspProtocol.frame({ jsonrpc: '2.0', id: 4, result: 1 })
    const combined = new Uint8Array(header.length + body.length + good.length)
    combined.set(header, 0)
    combined.set(body, header.length)
    combined.set(good, header.length + body.length)
    assert.deepStrictEqual(LspProtocol.parser().push(combined), [{ jsonrpc: '2.0', id: 4, result: 1 }])
  })

  it('reports LSP severities as names, treating a missing one as an error', () => {
    assert.strictEqual(LspProtocol.severityOf(1), 'error')
    assert.strictEqual(LspProtocol.severityOf(2), 'warning')
    assert.strictEqual(LspProtocol.severityOf(3), 'info')
    assert.strictEqual(LspProtocol.severityOf(4), 'hint')
    assert.strictEqual(LspProtocol.severityOf(undefined), 'error')
  })
})
