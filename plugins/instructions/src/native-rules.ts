import type { Path } from 'effect'

/**
 * The harnesses whose native global rules file this harness knows how to find: the model's own harness names its own
 * file, and a turn on another provider reads none (copilot, vibe and gemini have no verified convention here, so they
 * stay out until one is checked).
 */
export type NativeHarness = 'claude' | 'codex' | 'opencode'

/**
 * Which harness's global rules file a model id reads, from the `<provider>/<name>` the model catalog uses. The route's
 * provider wins first (`opencode-go/...` is an opencode route, whatever model it serves), then the model name, then the
 * provider. A trailing path segment is the name, so `openrouter/anthropic/claude-sonnet-4` reads Claude's file: the
 * model is served by a router, but it is still a Claude model.
 */
export const nativeHarnessOf = (model: string): NativeHarness | undefined => {
  const segments = model.split('/')
  const provider = (segments[0] ?? '').toLowerCase()
  const name = (segments.at(-1) ?? '').toLowerCase()
  if (provider.startsWith('opencode')) return 'opencode'
  if (provider === 'anthropic' || name.startsWith('claude')) return 'claude'
  if (provider === 'openai' || /^(gpt-|o[1-9]|codex)/u.test(name)) return 'codex'
  return undefined
}

/** The homes each harness keeps its rules file in, as `InstallationDirectories.harnessesOf` names them. */
export interface NativeHomes {
  readonly claude?: string | undefined
  readonly codex?: string | undefined
  readonly opencodeConfig?: string | undefined
}

/** The one global rules file a harness documents, or `undefined` when no environment named its home. */
export const nativeRulesFile = (harness: NativeHarness, homes: NativeHomes, path: Path.Path): string | undefined => {
  switch (harness) {
    case 'claude':
      return homes.claude === undefined ? undefined : path.join(homes.claude, 'CLAUDE.md')
    case 'codex':
      return homes.codex === undefined ? undefined : path.join(homes.codex, 'AGENTS.md')
    case 'opencode':
      return homes.opencodeConfig === undefined ? undefined : path.join(homes.opencodeConfig, 'AGENTS.md')
  }
}
