import type { Identity } from './contracts.ts'

const normalize = (value: string) => value.trim().toLowerCase()

/** Whether a CLI-reported identity matches the identity an account declares: email, organization or login, ignoring case. */
const matches = (expected: string, identity: Identity | undefined): boolean => {
  const wanted = normalize(expected)
  if (wanted === '' || identity === undefined) return false
  return [identity.email, identity.organization, identity.login].some(value => value !== undefined && normalize(value) === wanted)
}

/** One key per login, so two entries of it are known to fill the same windows; null when the CLI named nobody. */
const loginKey = (identity: Identity | undefined): string | null => {
  const parts = [identity?.email, identity?.organization, identity?.login].map(value => normalize(value ?? ''))
  return parts[0] === '' && parts[2] === '' ? null : JSON.stringify(parts)
}

/** The identity in words, for an error that names what the CLI reported. */
const describe = (identity: Identity | undefined): string => {
  if (identity === undefined) return 'no identity the CLI reports'
  const parts = [identity.email, identity.organization, identity.login].filter(value => value !== undefined && value !== '')
  return parts.length === 0 ? 'no identity the CLI reports' : parts.join(' / ')
}

/** Who a CLI says is signed in: compared with what an account declares, keyed per login, put in words. */
export class AccountIdentity {
  static readonly matches = matches
  static readonly loginKey = loginKey
  static readonly describe = describe
}
