import { assert, describe, it } from '@effect/vitest'
import { Extractors } from '../src/extract.ts'

/** What `https://github.com/<owner>/<repo>/releases.atom` serves: escaped titles, a CDATA one, links before the title. */
const atom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en-US">
  <id>tag:github.com,2008:/pingdotgg/t3code/releases</id>
  <title>Release notes from t3code</title>
  <updated>2026-11-30T10:00:00Z</updated>
  <entry>
    <id>tag:github.com,2008:Repository/1/v1.2.0</id>
    <updated>2026-11-30T09:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/pingdotgg/t3code/releases/tag/v1.2.0"/>
    <title><![CDATA[v1.2.0 — MCP &amp; skills]]></title>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1/v1.1.0</id>
    <link rel="alternate" type="text/html" href="https://github.com/pingdotgg/t3code/releases/tag/v1.1.0"/>
    <title>
      v1.1.0:   faster
      scans
    </title>
  </entry>
</feed>`

/** RSS 2.0: `<item>` blocks, the link as element text, a title-less item the reader skips. */
const rss = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <title>OpenCode releases</title>
  <item>
    <title>v0.9.0 &amp; hotfix</title>
    <link>https://github.com/anomalyco/opencode/releases/tag/v0.9.0</link>
  </item>
  <item>
    <title>v0.8.0 &#8212; faster</title>
    <link>https://github.com/anomalyco/opencode/releases/tag/v0.8.0</link>
  </item>
  <item>
    <link>https://github.com/anomalyco/opencode/releases/tag/v0.7.0</link>
  </item>
</channel></rss>`

describe('feed entries', () => {
  it('reads an Atom feed: title and link per entry, in document order', () => {
    assert.deepStrictEqual(Extractors.feedEntries({ text: atom }), [
      { title: 'v1.2.0 — MCP & skills', link: 'https://github.com/pingdotgg/t3code/releases/tag/v1.2.0' },
      { title: 'v1.1.0: faster scans', link: 'https://github.com/pingdotgg/t3code/releases/tag/v1.1.0' },
    ])
  })

  it('reads an RSS 2.0 feed and skips an item with no title', () => {
    assert.deepStrictEqual(Extractors.feedEntries({ text: rss }), [
      { title: 'v0.9.0 & hotfix', link: 'https://github.com/anomalyco/opencode/releases/tag/v0.9.0' },
      { title: 'v0.8.0 — faster', link: 'https://github.com/anomalyco/opencode/releases/tag/v0.8.0' },
    ])
  })

  it('keeps at most `limit` entries, newest first', () => {
    assert.deepStrictEqual(Extractors.feedEntries({ text: atom, limit: 1 }), [
      { title: 'v1.2.0 — MCP & skills', link: 'https://github.com/pingdotgg/t3code/releases/tag/v1.2.0' },
    ])
  })

  it('gives no entry for a page that is not a feed', () => {
    assert.deepStrictEqual(Extractors.feedEntries({ text: '<!doctype html><html><body><h1>Releases</h1></body></html>' }), [])
  })
})
