import type { MaocodeClient } from './client.ts'
import type { LocalOptions } from './local.ts'
import { generateOperations } from './codegen.ts'

export interface GenerateFromClientOptions {
  readonly mode?: 'module' | 'augment'
  /** Operation ids or `prefix.*` patterns to keep (a plugin author's own operations). Default: every exposed one. */
  readonly only?: ReadonlyArray<string>
}

const matches = (patterns: ReadonlyArray<string>, operation: string) =>
  patterns.some(pattern => (pattern.endsWith('.*') ? operation.startsWith(pattern.slice(0, -1)) : operation === pattern))

/** Reads `tools.list` over any channel (local runtime or remote server) and renders the typed registry module. */
export const generateFromClient = async (client: MaocodeClient, options: GenerateFromClientOptions = {}) => {
  const listed = await client.tools.list()
  const only = options.only ?? []
  return generateOperations({
    tools: only.length === 0 ? listed.tools : listed.tools.filter(tool => matches(only, tool.operation)),
    mode: options.mode ?? 'module',
  })
}

/** The composition the SDK's own registry is generated from: a fresh home, no project, first-party built-ins only. */
export const firstPartyOptions = (home: string): LocalOptions => ({ home, project: null })
