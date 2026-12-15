import type { Identity } from './contracts.ts'

const normalize = (value: string) => value.trim().toLowerCase()

/** Whether a CLI-reported identity matches the identity an account declares: email, organization or login, ignoring case. */
export const identityMatches = (expected: string, identity: Identity | undefined): boolean => {
  const wanted = normalize(expected)
  if (wanted === '' || identity === undefined) return false
  return [identity.email, identity.organization, identity.login].some(value => value !== undefined && normalize(value) === wanted)
}

/** The identity in words, for an error that names what the CLI reported. */
export const describeIdentity = (identity: Identity | undefined): string => {
  if (identity === undefined) return 'no identity the CLI reports'
  const parts = [identity.email, identity.organization, identity.login].filter(value => value !== undefined && value !== '')
  return parts.length === 0 ? 'no identity the CLI reports' : parts.join(' / ')
}
