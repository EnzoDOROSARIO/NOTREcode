---
readme: plugins/web-tools/README.md
recordings: apps/cli/artifacts/web-fetch.txt, apps/cli/artifacts/web-search.txt, apps/cli/artifacts/web-providers.txt
---

Web access for agents and people: `web.fetch` turns a URL into readable markdown (SSRF-guarded, cached), `web.search` asks Brave, Tavily, Exa, SearXNG or DuckDuckGo.

## Use cases

1. **Read the docs of a library**: an agent fetches the changelog page as markdown instead of guessing the API.
2. **Search without a browser**: `mao web search "effect 4 schema union"` from the terminal, same results for the agent.
