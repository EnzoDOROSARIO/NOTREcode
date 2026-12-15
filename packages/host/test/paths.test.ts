import { assert, describe, it } from '@effect/vitest'
import { FileUrls, PortablePaths } from '../src/paths.ts'

describe('paths written on one platform and read on any', () => {
  it('reads a file URL as the path every platform’s file API takes', () => {
    assert.strictEqual(FileUrls.toPath('file:///home/me/a%20b.ts'), '/home/me/a b.ts')
    // `new URL(…).pathname` is `/C:/Users/…` there, which no Windows API reads.
    assert.strictEqual(FileUrls.toPath('file:///C:/Users/me/dev/'), 'C:/Users/me/dev/')
    assert.strictEqual(FileUrls.toPath(new URL('file:///c%3A/Users/me/x.ts')), 'c:/Users/me/x.ts')
    assert.strictEqual(FileUrls.toPath('file://server/share/x.ts'), '//server/share/x.ts')
    assert.strictEqual(FileUrls.toPathOption('untitled:Untitled-1'), undefined)
    assert.throws(() => FileUrls.toPath('https://example.com/x'))
  })

  it('calls a Windows path absolute, so a workspace check cannot be walked around with a drive letter', () => {
    for (const path of ['/home/me', 'C:\\Users\\me', 'C:/Users/me', 'c:', 'D:relative', '\\\\server\\share', '\\Windows'])
      assert.isTrue(PortablePaths.isAbsolute(path), path)
    for (const path of ['src/a.ts', 'a\\b.ts', '.', '../x', '~/dev', 'C', '']) assert.isFalse(PortablePaths.isAbsolute(path), path)
  })
})
