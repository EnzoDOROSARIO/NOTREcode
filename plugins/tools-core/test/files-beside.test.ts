// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { FilesBeside } from '../src/ui/files-beside.ts'

const files = new Map([
  ['before.png', 'data:image/png;base64,QkVGT1JF'],
  ['shots/after 1.png', 'data:image/png;base64,QUZURVI='],
  ['css/page.css', 'h1{color:red;background:url(../before.png)} p::after{content:"</style><b>out</b>"}'],
])

const gather = (source: string) =>
  Effect.gen(function* () {
    const asked: string[] = []
    const read = (relative: string) =>
      Effect.suspend(() => {
        asked.push(relative)
        const found = files.get(relative)
        return found === undefined ? Effect.fail('It is gone.') : Effect.succeed(found)
      })
    const { source: written, missing } = yield* FilesBeside.gather(source, { picture: read, style: read })

    return { page: new DOMParser().parseFromString(written, 'text/html'), written, missing, asked }
  })

describe('the files beside a page', () => {
  it('names only what lies in the folder of the page or below', () => {
    assert.strictEqual(FilesBeside.path('a.png?v=2#x'), 'a.png')
    assert.strictEqual(FilesBeside.path('./shots/after%201.png'), 'shots/after 1.png')
    assert.strictEqual(FilesBeside.path('../a.png', 'css/'), 'a.png')
    const elsewhere = ['../a.png', 'x/../../a.png', '%2e%2e/a.png', '..%2fa.png', '/etc/a.png', '//host/a.png', 'https://host/a.png', 'file:///a.png']
    for (const address of [...elsewhere, String.raw`..\a.png`, '.git/a.png', '%', '']) assert.isUndefined(FilesBeside.path(address), address)
  })

  it.effect('writes its pictures and styles into it, each read once', () =>
    Effect.gen(function* () {
      const { page, written, missing, asked } = yield* gather(
        '<!doctype html><link rel="stylesheet" href="css/page.css"><h1>Page</h1><img id="a" src="before.png"><img id="b" src="before.png">' +
          '<img id="c" src="before.png" srcset="shots/after%201.png 2x, gone.png 3x"><div style="background:url(before.png)"></div>',
      )
      assert.isTrue(written.startsWith('<!doctype html>'))
      assert.strictEqual(page.querySelector('#a')?.getAttribute('src'), files.get('before.png'))
      assert.strictEqual(page.querySelector('#b')?.getAttribute('src'), files.get('before.png'))
      assert.strictEqual(page.querySelector('#c')?.getAttribute('srcset'), `${files.get('shots/after 1.png')} 2x`)
      assert.include(page.querySelector('div')?.getAttribute('style') ?? '', 'QkVGT1JF')
      assert.isNull(page.querySelector('link'))
      assert.include(page.querySelector('style')?.textContent ?? '', `url("${files.get('before.png')}")`)
      assert.isNull(page.querySelector('b'), 'a style file writes no element into the page')
      assert.deepStrictEqual(missing, [{ kind: 'picture', path: 'gone.png', reason: 'It is gone.' }])
      assert.deepStrictEqual(asked.toSorted(), ['before.png', 'css/page.css', 'gone.png', 'shots/after 1.png'])
    }),
  )

  it.effect('asks for nothing outside the folder, and counts what stays out', () =>
    Effect.gen(function* () {
      const { missing, asked } = yield* gather(
        '<img src="../secret.png"><img src="https://example.invalid/a.png"><img src="/etc/b.png"><img src="data:image/png;base64,AA==">' +
          '<link rel="stylesheet" href="../x.css"><script src="chart.js"></script><style>@import "more.css"; @font-face{src:url(a.woff2)}</style>',
      )
      assert.deepStrictEqual(asked, [])
      const outside = 'It is outside the folder of this page.'
      assert.deepStrictEqual(
        missing.map(({ path, reason }) => [path, reason]),
        [
          ['../secret.png', outside],
          ['https://example.invalid/a.png', 'It is on the network, which this page cannot reach.'],
          ['/etc/b.png', outside],
          ['more.css', 'A style file that another style imports is not loaded.'],
          ['a.woff2', 'Fonts are not loaded.'],
          ['../x.css', outside],
          ['chart.js', 'Only scripts written in the page itself run.'],
        ],
      )
      assert.strictEqual(FilesBeside.missingLine(missing), '7 files could not be loaded')
    }),
  )

  it('leaves a page that carries everything itself as it is', () => {
    assert.isFalse(FilesBeside.named('<style>p{color:red}</style><p>one</p>'))
    assert.isTrue(FilesBeside.named('<img src="a.png">'))
    assert.strictEqual(FilesBeside.missingLine([]), '')
    assert.strictEqual(FilesBeside.missingLine([{ kind: 'style', path: 'a.css', reason: '' }]), '1 file could not be loaded')
    assert.strictEqual(FilesBeside.missingLine([{ kind: 'picture', path: 'a.png', reason: '' }]), '1 picture could not be loaded')
  })
})
