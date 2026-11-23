/**
 * Ported from `@dshfiles/optmem-core` (`src/redaction.ts`): the same credential shapes, bearer prefix and
 * `key=value` assignment rule, so a note, a search snippet and a digest never carry a secret the prototype caught.
 * Labels stay stable because a stored note records them (`[REDACTED:api-key]`).
 */
const secretPatterns: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
  { label: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { label: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { label: 'api-key', pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g },
  { label: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { label: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { label: 'aws-key', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: 'google-key', pattern: /\bAIza[0-9A-Za-z_-]{35}/g },
  { label: 'gitlab-token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { label: 'npm-token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
]

const bearerPattern = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g
const assignmentPattern =
  /\b((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret)["']?\s*[:=]\s*)(["']?)([^\s"',;]{4,})\2/gi

/** Tokenized URLs (`?token=…`, `&key=…`) would otherwise survive as a query string. */
const tokenizedUrlPattern = /([?&#](?:token|access_token|key|api_key|auth|sig|signature)=)[^\s&#"')]+/gi

const escapeRegExp = (literal: string): string => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export interface RedactionResult {
  readonly text: string
  readonly count: number
}

/** Literals shorter than this would redact ordinary words. */
export const minRedactionLiteralLength = 6

/**
 * Redacts caller-supplied literals, known credential shapes, bearer tokens, `key=value` assignments and tokenized
 * URLs, and reports how many matches it replaced. Counts are kept so a stored note can say it was redacted.
 */
export const redactText = (text: string, literals: readonly string[] = []): RedactionResult => {
  let count = 0
  const replace = (label: string) => (): string => {
    count++
    return `[REDACTED:${label}]`
  }
  let result = text
  for (const literal of literals) {
    if (literal.length < minRedactionLiteralLength) continue
    result = result.replace(new RegExp(escapeRegExp(literal), 'g'), replace('secret'))
  }
  for (const { label, pattern } of secretPatterns) result = result.replace(pattern, replace(label))
  result = result.replace(bearerPattern, (_match, prefix: string) => {
    count++
    return `${prefix}[REDACTED:bearer]`
  })
  result = result.replace(assignmentPattern, (match, key: string, quote: string, value: string) => {
    if (value.startsWith('[REDACTED:')) return match
    count++
    return `${key}${quote}[REDACTED:secret]${quote}`
  })
  result = result.replace(tokenizedUrlPattern, (_match, prefix: string) => {
    count++
    return `${prefix}[REDACTED]`
  })
  return { text: result, count }
}
