import { definePlugin } from '@notrecode/kernel/plugin'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { Effect } from 'effect'
import { mermaidBlock } from './ui-metadata.ts'

/**
 * Diagrams: a Mermaid fence in any Markdown the page draws becomes its diagram, rendered by `pele` inside a sandboxed
 * frame. The Markdown renderer knows nothing of Mermaid: it draws the `markdown.code:<language>` slot for every closed
 * fence, and this plugin fills `mermaid`.
 */
export const diagramsPlugin = () =>
  definePlugin({
    id: 'diagrams',
    version: '0.1.0',
    setup: Effect.succeed([contributeUi({ plugin: 'diagrams', entries: [mermaidBlock] })]),
  })
