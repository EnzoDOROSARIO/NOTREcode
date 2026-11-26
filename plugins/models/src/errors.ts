import { Duration, Redacted, Result } from 'effect'
import { AiError } from 'effect/ai'
import { Headers } from 'effect/http'
import { ModelError, type ModelErrorReason } from './contracts.ts'

interface Target {
  readonly model: string
  readonly provider: string
  /** Resolved credentials of this call: any occurrence in a provider message is replaced before it leaves the plugin. */
  readonly secrets: ReadonlyArray<Redacted.Redacted<string>>
  /** The wall clock at the failure, so an absolute `retry-after` date becomes a delay. */
  readonly now: number
}

const scrub = (text: string, secrets: ReadonlyArray<Redacted.Redacted<string>>): string =>
  secrets.reduce((current, secret) => {
    const value = Redacted.value(secret)
    return value.length === 0 ? current : current.replaceAll(value, '<redacted>')
  }, text)

const statusOf = (reason: AiError.AiErrorReason): number | undefined => ('http' in reason ? reason.http?.response?.status : undefined)

/** The header value a provider's `HttpContext` carries, whether it was decoded as text or redacted. */
const headerOf = (reason: AiError.AiErrorReason, name: string): string | undefined => {
  const headers = 'http' in reason ? reason.http?.response?.headers : undefined
  const raw = headers?.[name]
  return raw === undefined ? undefined : typeof raw === 'string' ? raw : Redacted.value(raw)
}

const millisOf = (duration: Duration.Duration): number => Math.max(0, Math.round(Duration.toMillis(duration)))

/**
 * What the provider asked to wait. A `RateLimitError` already carries the parsed delay; a 503/529 keeps the raw header
 * on its HTTP context, so it is parsed here against the failure instant.
 */
const retryAfterOf = (reason: AiError.AiErrorReason, target: Target): number | undefined => {
  if (reason._tag === 'RateLimitError') return reason.retryAfter === undefined ? undefined : millisOf(reason.retryAfter)
  if (reason._tag !== 'InternalProviderError') return undefined
  const status = statusOf(reason)
  if (status !== 503 && status !== 529) return undefined
  const raw = headerOf(reason, 'retry-after')
  if (raw === undefined) return undefined
  const parsed = Headers.parseRetryAfter(raw)
  // An unparseable Retry-After is treated as absent, as the provider SDKs do.
  return Result.isSuccess(parsed) ? millisOf(Headers.retryAfterDelay(parsed.success, target.now)) : undefined
}

interface Classified {
  readonly kind: ModelErrorReason
  readonly message: string
  readonly hint: string
}

const classify = (reason: AiError.AiErrorReason, target: Target): Classified => {
  const fallbackHint = `configure a fallback chain starting with ${target.model} in models.fallbacks`
  switch (reason._tag) {
    case 'RateLimitError':
      return { kind: 'rate-limited', message: `${target.provider} rate-limited the request`, hint: `Retry later or ${fallbackHint}.` }
    case 'InternalProviderError': {
      const status = statusOf(reason)
      const overloaded = status === 529 || status === 503 || /overload/i.test(reason.description)
      return {
        kind: overloaded ? 'overloaded' : 'server',
        message: `${target.provider} failed (${status ?? 'no status'}: ${reason.description})`,
        hint: `Retry or ${fallbackHint}.`,
      }
    }
    case 'NetworkError':
      return {
        kind: 'network',
        message: `could not reach ${target.provider} (${reason.reason})`,
        hint: `Check the account baseUrl and the network, or ${fallbackHint}.`,
      }
    case 'AuthenticationError':
      return {
        kind: 'auth',
        message: `${target.provider} rejected the credentials (${reason.kind})`,
        hint: `Check the secret the ${target.provider} account references in models.accounts.`,
      }
    case 'QuotaExhaustedError':
      return { kind: 'quota', message: `${target.provider} quota is exhausted`, hint: `Add credits, switch the account, or ${fallbackHint}.` }
    case 'ContentPolicyError':
      return { kind: 'content-policy', message: `${target.provider} refused the content: ${reason.description}`, hint: 'Rephrase the request.' }
    case 'InvalidRequestError':
      return {
        kind: 'invalid-request',
        message: `${target.provider} rejected the request${reason.parameter ? ` (parameter ${reason.parameter})` : ''}: ${reason.description ?? 'no description'}`,
        hint: 'Check the model id and request options.',
      }
    case 'InvalidOutputError':
    case 'InvalidResponseError':
    case 'ToolNotFoundError':
    case 'ToolParameterValidationError':
      return {
        kind: 'invalid-output',
        message: `${target.model} produced output that does not match the request (${reason.message})`,
        hint: 'Retry the turn, or offer the tool the model asked for.',
      }
    default:
      return { kind: 'unknown', message: `${target.provider} failed: ${reason.message}`, hint: `Retry the turn; if it keeps failing, ${fallbackHint}.` }
  }
}

export const fromAiError = (error: AiError.AiError, target: Target): ModelError => {
  const classified = classify(error.reason, target)
  const status = statusOf(error.reason)
  const retryAfterMillis = retryAfterOf(error.reason, target)
  const fields = {
    model: target.model,
    provider: target.provider,
    reason: classified.kind,
    message: scrub(classified.message, target.secrets),
    hint: scrub(classified.hint, target.secrets),
  }
  const withStatus = status === undefined ? fields : { ...fields, status }
  return new ModelError(retryAfterMillis === undefined ? withStatus : { ...withStatus, retryAfterMillis })
}
