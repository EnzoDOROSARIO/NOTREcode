import type { ToolView } from '@notrecode/runtime-contracts/ui'

/** How the timeline and the approval card read a fetch or a search: the address or the query, and that it reaches the network. */
export const webToolViews = [
  {
    _tag: 'ToolView',
    plugin: 'web-tools',
    id: 'web-tools.view.web.fetch',
    tool: 'web.fetch',
    label: 'Fetch',
    summary: ['{input.url}'],
    result: ['HTTP {output.status}'],
    approval: { verb: 'Fetch', noun: 'a web page', target: [{ field: 'url', read: 'text' }], risk: [{ when: 'always', text: 'Network' }] },
  },
  {
    _tag: 'ToolView',
    plugin: 'web-tools',
    id: 'web-tools.view.web.search',
    tool: 'web.search',
    label: 'Search the web',
    summary: ['{input.query}'],
    result: ['{output.results.length} results'],
    approval: { verb: 'Search', noun: 'the web', target: [{ field: 'query', read: 'text' }], risk: [{ when: 'always', text: 'Network' }] },
  },
] satisfies ReadonlyArray<ToolView>
