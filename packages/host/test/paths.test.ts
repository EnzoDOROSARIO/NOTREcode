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

  it('reads a folder’s last name whichever separator wrote it', () => {
    assert.strictEqual(PortablePaths.lastSegment('/home/me/app'), 'app')
    assert.strictEqual(PortablePaths.lastSegment('C:\\Users\\me\\app\\'), 'app')
    assert.strictEqual(PortablePaths.lastSegment('C:/Users/me/app//'), 'app')
    assert.strictEqual(PortablePaths.lastSegment('/'), '/')
    assert.strictEqual(PortablePaths.lastSegment('app'), 'app')
  })

  it('tells what lies inside a folder with either separator, and ignores case on a Windows drive only', () => {
    assert.strictEqual(PortablePaths.relativeInside('/work/app/src/a.ts', '/work/app'), 'src/a.ts')
    assert.isUndefined(PortablePaths.relativeInside('/work/application/a.ts', '/work/app'))
    assert.isUndefined(PortablePaths.relativeInside('/WORK/app/a.ts', '/work/app'))
    assert.strictEqual(PortablePaths.relativeInside('C:\\Users\\me\\app\\src\\a.ts', 'C:\\Users\\me\\app'), 'src/a.ts')
    assert.strictEqual(PortablePaths.relativeInside('c:/users/ME/app/a.ts', 'C:\\Users\\me\\app'), 'a.ts')
    assert.isUndefined(PortablePaths.relativeInside('C:\\Windows\\system32\\x', 'C:\\Users\\me\\app'))
  })

  it('knows a Bun binary’s embedded files on every platform, as a path or a URL', () => {
    for (const inside of [
      '/$bunfs/root/notre',
      'file:///$bunfs/root/notre',
      'B:/~BUN/root/notre.exe',
      'B:\\~BUN\\root\\notre.exe',
      'file:///B:/%7EBUN/root/notre.exe',
    ])
      assert.isTrue(PortablePaths.isInsideBinary(inside), inside)
    for (const outside of ['/home/me/notre.mjs', 'C:\\Users\\me\\dist\\notre.mjs', 'file:///C:/tools/BUN/notre.mjs'])
      assert.isFalse(PortablePaths.isInsideBinary(outside), outside)
  })
})
