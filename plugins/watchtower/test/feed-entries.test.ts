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

/**
 * Release-note bodies as GitHub serves them: escaped HTML in `<content type="html">`, author mentions and pull-request
 * links after each item, a "New Contributors" list, and DSH's notes written twice (Chinese, then English).
 */
const bodies = `<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <link rel="alternate" type="text/html" href="https://github.com/pingdotgg/t3code/releases/tag/v0.1.14"/>
    <title>T3 Code Nightly 0.1.14</title>
    <content type="html">&lt;p&gt;&lt;strong&gt;v0.1.14&lt;/strong&gt; · 24 changes&lt;/p&gt;
&lt;ul&gt;
&lt;li&gt;&lt;strong&gt;Faster force stop.&lt;/strong&gt; Force stop is faster on long threads.&lt;/li&gt;
&lt;li&gt;fix(server): keep Claude&amp;#39;s task list across /clear by &lt;a class=&quot;user-mention&quot; href=&quot;https://github.com/jm&quot;&gt;@jm&lt;/a&gt; in &lt;a href=&quot;https://github.com/pingdotgg/t3code/pull/47943&quot;&gt;#47943&lt;/a&gt;&lt;/li&gt;
&lt;/ul&gt;
&lt;h2&gt;New Contributors&lt;/h2&gt;
&lt;ul&gt;
&lt;li&gt;&lt;a href=&quot;https://github.com/sn&quot;&gt;@sn&lt;/a&gt; made their first contribution in &lt;a href=&quot;https://github.com/pingdotgg/t3code/pull/1&quot;&gt;#1&lt;/a&gt;&lt;/li&gt;
&lt;/ul&gt;</content>
  </entry>
  <entry>
    <title>v2.4.5</title>
    <content type="html">&lt;ul&gt;&lt;li&gt;&lt;strong&gt;MCP Servers Survive Dropped Connections&lt;/strong&gt;: tools stay available. (&lt;a href=&quot;https://github.com/anomalyco/opencode/pull/67926&quot;&gt;#67926&lt;/a&gt;, &lt;a href=&quot;https://github.com/anomalyco/opencode/pull/67899&quot;&gt;#67899&lt;/a&gt;)&lt;/li&gt;&lt;/ul&gt;</content>
  </entry>
  <entry>
    <title>v0.2.3-alpha.4</title>
    <content type="html">&lt;h3&gt;新增功能&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;新增 Environment 插件（实验性）。 &lt;a href=&quot;https://github.com/t2&quot;&gt;@t2&lt;/a&gt;, &lt;a href=&quot;https://github.com/t1&quot;&gt;@t1&lt;/a&gt;&lt;/li&gt;&lt;/ul&gt;
&lt;h3&gt;New features&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Added the Environment plugin (experimental): tools run on a remote host over SSH. by &lt;a href=&quot;https://github.com/t2&quot;&gt;@t2&lt;/a&gt;, &lt;a href=&quot;https://github.com/t1&quot;&gt;@t1&lt;/a&gt;&lt;/li&gt;&lt;/ul&gt;</content>
  </entry>
  <entry>
    <title>0.176.0-alpha.19</title>
    <content type="html">&lt;p&gt;Release 0.176.0-alpha.19&lt;/p&gt;</content>
  </entry>
</feed>`

/** RSS whose description is Markdown in CDATA, as some non-GitHub feeds publish. */
const markdownRss = `<rss version="2.0"><channel><item>
  <title>1.0</title>
  <description><![CDATA[## Changes

- Add **remote** workers
* Faster startup]]></description>
</item></channel></rss>`

describe('feed entries', () => {
  it('reads an Atom feed: title and link per entry, in document order', () => {
    assert.deepStrictEqual(Extractors.feedEntries({ text: atom }), [
      { title: 'v1.2.0 — MCP & skills', link: 'https://github.com/pingdotgg/t3code/releases/tag/v1.2.0', items: [] },
      { title: 'v1.1.0: faster scans', link: 'https://github.com/pingdotgg/t3code/releases/tag/v1.1.0', items: [] },
    ])
  })

  it('reads an RSS 2.0 feed and skips an item with no title', () => {
    assert.deepStrictEqual(Extractors.feedEntries({ text: rss }), [
      { title: 'v0.9.0 & hotfix', link: 'https://github.com/anomalyco/opencode/releases/tag/v0.9.0', items: [] },
      { title: 'v0.8.0 — faster', link: 'https://github.com/anomalyco/opencode/releases/tag/v0.8.0', items: [] },
    ])
  })

  it('keeps at most `limit` entries, newest first', () => {
    assert.deepStrictEqual(Extractors.feedEntries({ text: atom, limit: 1 }), [
      { title: 'v1.2.0 — MCP & skills', link: 'https://github.com/pingdotgg/t3code/releases/tag/v1.2.0', items: [] },
    ])
  })

  it("reads each entry's release notes: list items without mentions, PR links or new-contributor lines, English when the notes carry it", () => {
    assert.deepStrictEqual(
      Extractors.feedEntries({ text: bodies }).map(entry => entry.items),
      [
        ['Faster force stop. Force stop is faster on long threads.', "fix(server): keep Claude's task list across /clear"],
        ['MCP Servers Survive Dropped Connections: tools stay available.'],
        ['Added the Environment plugin (experimental): tools run on a remote host over SSH.'],
        [],
      ],
    )
    assert.deepStrictEqual(Extractors.feedEntries({ text: markdownRss })[0]?.items, ['Add remote workers', 'Faster startup'])
  })

  it('gives no entry for a page that is not a feed', () => {
    assert.deepStrictEqual(Extractors.feedEntries({ text: '<!doctype html><html><body><h1>Releases</h1></body></html>' }), [])
  })
})
