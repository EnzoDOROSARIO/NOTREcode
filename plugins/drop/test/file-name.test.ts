import { assert, describe, it } from '@effect/vitest'
import { base64Bytes, riskyFileName, safeFileName } from '../src/file-name.ts'
import { Base64 } from 'effect/encoding'

describe('safe file names', () => {
  it('keeps one path segment: a traversal cannot escape the drop directory', () => {
    assert.strictEqual(safeFileName('../../etc/passwd'), 'passwd')
    assert.strictEqual(safeFileName('C:\\Users\\me\\.ssh\\id_rsa'), 'id_rsa')
    assert.strictEqual(safeFileName('/tmp/../..'), 'file', 'a name that is only dots has nothing to keep')
  })

  it('removes bidirectional overrides, control characters and leading dots', () => {
    assert.strictEqual(safeFileName('a\u202Etxt.exe'), 'atxt.exe')
    assert.strictEqual(safeFileName('shot\u0000\u001F.png'), 'shot.png')
    assert.strictEqual(safeFileName('.bashrc'), 'bashrc')
    assert.strictEqual(safeFileName('  report.pdf  '), 'report.pdf')
  })

  it('escapes Windows device names and trims to 255 UTF-8 bytes', () => {
    assert.strictEqual(safeFileName('CON.txt'), '_CON.txt')
    assert.strictEqual(safeFileName('LPT9'), '_LPT9')
    const long = safeFileName(`${'é'.repeat(300)}.txt`)
    assert.isAtMost(new TextEncoder().encode(long).length, 255)
    assert.isTrue(long.endsWith('.txt'), 'a multibyte name keeps its extension')
  })

  it('flags types that must never open by themselves', () => {
    assert.isTrue(riskyFileName('setup.exe'))
    assert.isTrue(riskyFileName('payload.SH'))
    assert.isTrue(riskyFileName('App.dmg'))
    assert.isFalse(riskyFileName('notes.txt'))
    assert.isFalse(riskyFileName('photo.png'))
  })

  it('counts the bytes a base64 payload carries before decoding it', () => {
    assert.strictEqual(base64Bytes(Base64.encode('hello')), 5)
    assert.strictEqual(base64Bytes(Base64.encode('x'.repeat(2_048))), 2_048)
  })
})
