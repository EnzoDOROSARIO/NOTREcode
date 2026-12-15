---
readme: plugins/web-tools/README.md
recordings: plugins/web-tools/artifacts/web-fetch.txt, plugins/web-tools/artifacts/web-search.txt, apps/cli/artifacts/web-providers.txt, plugins/web-tools/artifacts/web-fetch-blocked.txt
---

Web access for agents and people: `web.fetch` turns a URL into readable markdown (SSRF-guarded, cached, size-bounded), `web.search` asks Brave, Tavily, Exa, SearXNG or DuckDuckGo. On by default; nothing touches the network until a call.

## Use cases

1. **Read the docs of a library**: an agent fetches the changelog page as markdown instead of guessing the API; the result is flagged `untrusted`.
2. **Search without a browser**: `notre web search "effect 4 schema union"` from the terminal, same results for the agent.
3. **Stay safe on odd URLs**: loopback and private addresses are refused (`web.fetch` answers why), so a prompt-injected URL cannot read your local services.

## Key settings

1. `web-tools.fetch`: the fetch limits — `maxBytes` (5 MiB), `maxChars`, `timeoutMillis`, `maxRedirects`, `cacheEntries` (64), `cacheSeconds` (900) and `allowHosts` for hosts the SSRF guard would otherwise refuse.
2. `web-tools.search`: the providers tried in order (`brave`, `tavily`, `exa`, `searxng`, `duckduckgo`) with their keys as `secret:ALIAS` references, and `maxResults` (8).
