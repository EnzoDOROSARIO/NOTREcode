# Recorded provider answers

One file per real answer a provider sent, kept verbatim as the fixture a test parses. The test never fetches: the point
is that the parser keeps reading bytes the service really produced, not a page someone imagined.

## `duckduckgo-html-2026-11-30.html`

- **Recorded:** 2026-11-30T11:17:00Z, from the Linux box (`vibe-linux`), on an address DuckDuckGo still answered.
- **Command**, exactly the request `plugins/web-tools/src/providers.ts` sends for the DuckDuckGo provider:

  ```
  curl -sS -A 'Mozilla/5.0 (compatible; NOTREcode web.search)' \
    'https://html.duckduckgo.com/html/?q=effect+typescript+library' \
    -o duckduckgo-html-2026-11-30.html
  ```

- **Tool:** curl 8.22.0 (x86_64-pc-linux-gnu) libcurl/8.22.0 OpenSSL/3.5.9, HTTP 200.
- **Size and digest:** 31937 bytes, `sha256:2a82508d1410ee61820a0086a26a35b813885d8179df6547161809e0908c1fe0`.
- **What it holds:** ten organic `.result` blocks (`a.result__a` plus `.result__snippet`), every result link wrapped as
  `//duckduckgo.com/l/?uddg=<target>`, no sponsored `result--ad` block, no anomaly or captcha page.
- **Consumed by:** `plugins/web-tools/test/duckduckgo-recorded.test.ts` (plans/17 WT3).

Never hand-edit a recorded file: record it again from the service and update the digest here, so a parser change and a
page change stay distinguishable.
