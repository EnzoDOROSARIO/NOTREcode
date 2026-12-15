import { assert, describe, it } from '@effect/vitest'
import { WindowsEnvironment } from '../src/windows-environment.ts'

const { executableNames, extensionOf, withEssentials } = WindowsEnvironment

describe('WindowsEnvironment.executableNames', () => {
  it('appends each PATHEXT extension, lower-cased, to a bare name', () => {
    assert.deepStrictEqual(executableNames('codex', '.EXE;.CMD'), ['codex.exe', 'codex.cmd'])
  })

  it('keeps a name as typed when its extension is in PATHEXT', () => {
    assert.deepStrictEqual(executableNames('Codex.CMD', '.EXE;.CMD'), ['Codex.CMD'])
  })

  it('falls back to .COM;.EXE;.BAT;.CMD when PATHEXT is unset, empty or has no extension', () => {
    const expected = ['.com', '.exe', '.bat', '.cmd'].map(extension => `npm${extension}`)
    assert.deepStrictEqual(executableNames('npm', undefined), expected)
    assert.deepStrictEqual(executableNames('npm', ''), expected)
    assert.deepStrictEqual(executableNames('npm', 'EXE;;'), expected)
  })

  it('reads the extension of the last path segment only', () => {
    assert.strictEqual(extensionOf('C:\\tools.v2\\npm'), '')
    assert.deepStrictEqual(executableNames('tools.exe/npm', '.EXE'), ['tools.exe/npm.exe'])
  })
})

describe('WindowsEnvironment.withEssentials', () => {
  it('adds the essentials the child lacks, case-insensitively, and keeps the value types it was given', () => {
    const own = { Path: 'x', systemroot: 'D:\\Win', Secret: 1, Gone: undefined }
    const result = withEssentials({ SystemRoot: 'C:\\Windows', ComSpec: 'cmd.exe', windir: 'C:\\Windows' }, own)
    assert.strictEqual(result.systemroot, 'D:\\Win')
    assert.isFalse('SystemRoot' in result)
    assert.strictEqual(result.ComSpec, 'cmd.exe')
    assert.strictEqual(result.Secret, 1)
    assert.isTrue('Gone' in result)
  })

  it('answers the essentials alone when the child has no environment of its own', () => {
    assert.deepStrictEqual(withEssentials({ PATHEXT: '.EXE' }, undefined), { PATHEXT: '.EXE' })
  })
})
