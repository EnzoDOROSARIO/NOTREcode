import { Redacted } from 'effect'
import { AiError } from 'effect/ai'
import { ModelError, type ModelErrorReason } from './contracts.ts'

interface Target {
  readonly model: string
  readonly provider: string
  /** Resolved credentials of this call: any occurrence in a provider message is replaced before it leaves the plugin. */
  readonly secrets: ReadonlyArray<Redacted.Redacted<string>>
}

const scrub = (text: string, secrets: ReadonlyArray<Redacted.Redacted<string>>): string =>
  secrets.reduce((current, secret) => {
    const value = Redacted.value(secret)
    return value.length === 0 ? current : current.replaceAll(value, '<redacted>')
  }, text)

const statusOf = (reason: AiError.AiErrorReason): number | undefined => ('http' in reason ? reason.http?.response?.status : undefined)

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
  const fields = {
    model: target.model,
    provider: target.provider,
    reason: classified.kind,
    message: scrub(classified.message, target.secrets),
    hint: scrub(classified.hint, target.secrets),
  }
  return status === undefined ? new ModelError(fields) : new ModelError({ ...fields, status })
}
