---
readme: plugins/web-tools/README.md
recordings: plugins/web-tools/artifacts/web-fetch.txt, plugins/web-tools/artifacts/web-search.txt, apps/cli/artifacts/web-providers.txt, plugins/web-tools/artifacts/web-fetch-blocked.txt
---

Web access for agents and people: `web.fetch` turns a URL into readable markdown (SSRF-guarded, cached, size-bounded), `web.search` asks free indexes (on by default, no key: web, papers, code, models) or a configured keyed provider (Brave, Tavily, Exa, SearXNG, DuckDuckGo). A limited index is paused until its reset and the next one answers. On by default; nothing touches the network until a call.

## Use cases

1. **Read the docs of a library**: an agent fetches the changelog page as markdown instead of guessing the API; the result is flagged `untrusted`.
2. **Search without a browser**: `notre web search "effect 4 schema union"` from the terminal, same results for the agent.
3. **Stay safe on odd URLs**: loopback and private addresses are refused (`web.fetch` answers why), so a prompt-injected URL cannot read your local services.

## Key settings

1. `web-tools.fetch`: the fetch limits — `maxBytes` (5 MiB), `maxChars`, `timeoutMillis`, `maxRedirects`, `cacheEntries` (64), `cacheSeconds` (900) and `allowHosts` for hosts the SSRF guard would otherwise refuse.
2. `web-tools.search`: keyed providers tried in order (`brave`, `tavily`, `exa`, `searxng`, `duckduckgo`) with their keys as `secret:ALIAS` references and `maxResults` (8).
3. `web-tools.freeIndexes`: the 14 free indexes, each on by default (`mwmbl`, `wikipedia`, `hackernews`, `wiby`, `openalex`, `crossref`, `arxiv`, `europepmc`, `doaj`, `github`, `githubissues`, `stackexchange`, `npm`, `huggingface`).
