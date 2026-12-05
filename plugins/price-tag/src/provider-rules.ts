/**
 * What each provider documents about its prompt cache and its image tokens, as of 2026-12-05. Sources and the reasoning
 * behind every figure: docs/research/price-tag-accuracy-2026-12-05.md.
 */

/** How long a provider keeps a prefix it served or wrote, and what writing one costs. */
export interface CacheRule {
  /** A call this recent left the prefix cached: the provider documents at least this lifetime. */
  readonly warmMs: number
  /** A call older than this left nothing: past the longest lifetime the provider documents. Between the two, unknown. */
  readonly coldMs: number
  /** A cache write's price as a multiple of the uncached input price; 1 when writes cost nothing extra. */
  readonly writeMultiplier: number
  /** Prompts shorter than this are never cached. */
  readonly minTokens: number
  /** Cache hits come in whole blocks of this many tokens; 1 when the provider serves the exact prefix. */
  readonly blockTokens: number
}

export type CacheState = 'warm' | 'cold' | 'unknown'

const minute = 60_000
const hour = 60 * minute

/** Anthropic: explicit breakpoints, 5 minutes refreshed on every read (1 hour at 2×); a write costs 1.25× (2× for 1 hour). */
const anthropic = (ttl: '5m' | '1h'): CacheRule =>
  ttl === '1h'
    ? { warmMs: hour, coldMs: hour, writeMultiplier: 2, minTokens: 1_024, blockTokens: 1 }
    : { warmMs: 5 * minute, coldMs: 5 * minute, writeMultiplier: 1.25, minTokens: 1_024, blockTokens: 1 }

/** OpenAI GPT-5.6 and later: at least 30 minutes, writes at 1.25×. */
const openAiCurrent: CacheRule = { warmMs: 30 * minute, coldMs: 24 * hour, writeMultiplier: 1.25, minTokens: 1_024, blockTokens: 1 }
/**
 * Earlier OpenAI models: 5–10 minutes idle in memory, up to 24 hours with extended retention (the non-ZDR default); free
 * writes; cached tokens rounded down to a multiple of 128.
 */
const openAiEarlier: CacheRule = { warmMs: 5 * minute, coldMs: 24 * hour, writeMultiplier: 1, minTokens: 1_024, blockTokens: 128 }
/**
 * DeepSeek's disk cache: built in seconds, "usually" cleared a few hours to a few days after its last use; free writes.
 * Hits came in 128-token blocks on every measured call (2026-12-05), which the docs do not say.
 */
const deepSeek: CacheRule = { warmMs: hour, coldMs: 3 * 24 * hour, writeMultiplier: 1, minTokens: 128, blockTokens: 128 }

const nameOf = (model: string) => model.slice(model.indexOf('/') + 1).toLowerCase()

/** The rule a model's calls follow, by the model family a gateway serves (`opencode-go/deepseek-…` follows DeepSeek); `null` when no rule is documented. */
const cacheRuleOf = (model: string, ttl: '5m' | '1h' = '5m'): CacheRule | null => {
  const name = nameOf(model)
  if (name.includes('claude') || model.startsWith('anthropic/') || model.startsWith('claude-code/')) return anthropic(ttl)
  if (name.includes('deepseek')) return deepSeek
  if (/^gpt-(?:5\.[6-9]|[6-9])/u.test(name)) return openAiCurrent
  if (/^(?:gpt-|o\d|codex)/u.test(name) || model.startsWith('openai/') || model.startsWith('codex/')) return openAiEarlier
  return null
}

/** A thread's cache state from the age of its last call to the same model; no call at all is cold. */
const cacheStateOf = (rule: CacheRule | null, sinceLastCallMs: number | null): CacheState => {
  if (sinceLastCallMs === null) return 'cold'
  if (rule === null) return 'unknown'
  if (sinceLastCallMs <= rule.warmMs) return 'warm'
  return sinceLastCallMs > rule.coldMs ? 'cold' : 'unknown'
}

export interface ImageSize {
  readonly width: number
  readonly height: number
}

/** The scale that fits `size` inside a long edge and a pixel-area cap, never enlarging. */
const fitWithin = (size: ImageSize, input: { longEdge: number; area: number }) =>
  Math.min(1, input.longEdge / Math.max(size.width, size.height), Math.sqrt(input.area / (size.width * size.height)))

const claudePatches = (width: number, height: number) => Math.ceil(width / 28) * Math.ceil(height / 28)

/** Python's `round`, which the API matches: an exact half goes to the even neighbour. */
const roundTiesToEven = (value: number) => {
  const floor = Math.floor(value)
  if (value - floor !== 0.5) return Math.round(value)
  return floor % 2 === 0 ? floor : floor + 1
}

/**
 * Anthropic: one token per 28×28 patch, after the largest aspect-preserving size that fits the tier's long edge and
 * token cap (a port of the reference `resizedSize` in Anthropic's "How Claude resizes and pads images").
 */
const anthropicTokens = (size: ImageSize, highResolution: boolean) => {
  const [maxEdge, maxTokens] = highResolution ? [2_576, 4_784] : [1_568, 1_568]
  const fits = (width: number, height: number) =>
    Math.ceil(width / 28) * 28 <= maxEdge && Math.ceil(height / 28) * 28 <= maxEdge && claudePatches(width, height) <= maxTokens
  const [long, short] = size.width >= size.height ? [size.width, size.height] : [size.height, size.width]
  if (fits(long, short)) return claudePatches(long, short)
  const shortOf = (edge: number) => Math.max(roundTiesToEven(edge / (long / short)), 1)
  let low = 1
  let high = long
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2)
    if (fits(middle, shortOf(middle))) low = middle
    else high = middle
  }
  return claudePatches(low, shortOf(low))
}

/**
 * OpenAI's patch models at `detail: high`: 32×32 patches within the long-edge limit (65,535 px on GPT-6, 2,048 before)
 * and a 2,500-patch budget, dimensions rounded down after the shrink, times the model's multiplier.
 */
const openAiPatchTokens = (size: ImageSize, input: { multiplier: number; longEdge: number }) => {
  const scale = fitWithin(size, { longEdge: input.longEdge, area: 2_500 * 32 * 32 })
  const width = scale < 1 ? Math.floor(size.width * scale) : size.width
  const height = scale < 1 ? Math.floor(size.height * scale) : size.height
  return Math.ceil(Math.ceil(width / 32) * Math.ceil(height / 32) * input.multiplier)
}

/** OpenAI's tile models: fit 2,048 px, shortest side to 768 px, then base + tile tokens per 512 px tile. */
const openAiTileTokens = (size: ImageSize, tokens: { base: number; tile: number }) => {
  const fit = Math.min(1, 2_048 / Math.max(size.width, size.height))
  const shortest = Math.min(size.width, size.height) * fit
  const scale = fit * Math.min(1, 768 / shortest)
  return tokens.base + tokens.tile * Math.ceil((size.width * scale) / 512) * Math.ceil((size.height * scale) / 512)
}

/** DeepSeek: scaled up from below ~544×544 or down to ~1300×1300 pixels, 1,024 tokens at the top: ~1,650 pixels a token. */
const deepSeekTokens = (size: ImageSize) => {
  const area = Math.min(1_300 * 1_300, Math.max(544 * 544, size.width * size.height))
  return Math.ceil((area / (1_300 * 1_300)) * 1_024)
}

/** The fewest and most tokens an image of unknown size can take on a provider. */
const imageTokenBounds = (model: string): { low: number; high: number } | null => {
  const name = nameOf(model)
  if (name.includes('claude')) return { low: 1, high: highResolutionClaude(name) ? 4_784 : 1_568 }
  if (name.includes('deepseek')) return { low: 180, high: 1_024 }
  if (name.startsWith('gpt-')) return { low: 70, high: 3_000 }
  return null
}

/** Claude 4.7 and later read images at the high-resolution tier. */
const highResolutionClaude = (name: string) => {
  const version = /claude-[a-z]+-(\d+)(?:[.-](\d)(?!\d))?/u.exec(name) ?? /claude-(\d+)(?:[.-](\d)(?!\d))?/u.exec(name)
  if (version === null) return false
  const major = Number(version[1])
  const minor = Number(version[2] ?? 0)
  return major > 4 || (major === 4 && minor >= 7)
}

/** The tokens one image takes on a model, from its documented formula; `null` when the provider documents none. */
const imageTokensOf = (model: string, size: ImageSize): number | null => {
  const name = nameOf(model)
  if (size.width <= 0 || size.height <= 0) return null
  if (name.includes('claude')) return anthropicTokens(size, highResolutionClaude(name))
  if (name.includes('deepseek')) return deepSeekTokens(size)
  if (/^gpt-(?:4o|4\.1)(?!-mini|-nano)/u.test(name)) return openAiTileTokens(size, { base: 85, tile: 170 })
  if (/^gpt-5(?:\.1)?(?:$|-)/u.test(name) && !name.startsWith('gpt-5-mini') && !name.startsWith('gpt-5-nano'))
    return openAiTileTokens(size, { base: 70, tile: 140 })
  if (name.startsWith('gpt-5-nano')) return openAiPatchTokens(size, { multiplier: 1.5, longEdge: 2_048 })
  if (name.startsWith('gpt-')) return openAiPatchTokens(size, { multiplier: 1.2, longEdge: /^gpt-[6-9]/u.test(name) ? 65_535 : 2_048 })
  return null
}

/** The provider rules as one namespace: the cache a call finds and the tokens an image takes. */
export class ProviderRules {
  static readonly cacheRuleOf = cacheRuleOf
  static readonly cacheStateOf = cacheStateOf
  static readonly imageTokenBounds = imageTokenBounds
  static readonly imageTokensOf = imageTokensOf
}
