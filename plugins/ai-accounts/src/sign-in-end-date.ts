import type { Account, AuthStatus } from './contracts.ts'
import type { Driver } from './drivers.ts'

/** A CLI that named no end date, or did not answer, is asked again this much later. */
const askAgainAfter = 24 * 60 * 60_000

/**
 * When an account's CLI is asked for the date its sign-in ends. A usage read proves the sign-in without naming that date,
 * so an account read only for its usage would never learn it: it is asked once, apart from the status checks.
 */
export class SignInEndDate {
  /**
   * What the last status check said about the date, kept when a turn or a usage read proves the sign-in without naming one.
   * A date that has passed while the sign-in still works belongs to an earlier sign-in, so it is dropped.
   */
  static kept(auth: AuthStatus | null, now: number): Pick<AuthStatus, 'signInEndsAt' | 'signInEndAskedAt'> {
    const endsAt = auth?.signInEndsAt
    return {
      ...(auth?.signInEndAskedAt === undefined ? {} : { signInEndAskedAt: auth.signInEndAskedAt }),
      ...(endsAt === undefined || (endsAt !== null && endsAt <= now) ? {} : { signInEndsAt: endsAt }),
    }
  }

  /**
   * The moment the CLI is due to be asked; never for an account that is off, on another machine, not signed in or whose
   * CLI names no dates, nor once a date is known. `triedAt` is the last question of this process that got no answer.
   */
  static askAt(options: {
    readonly account: Account
    readonly driver: Pick<Driver, 'namesSignInEnd'> | null
    readonly auth: AuthStatus | null
    readonly now: number
    readonly triedAt: number | undefined
    readonly localHost: string
  }) {
    const { account, auth, driver, now, triedAt, localHost } = options
    if (driver?.namesSignInEnd !== true || !account.enabled || account.host !== localHost || account.secret !== null) return Number.POSITIVE_INFINITY
    if (auth?.state !== 'authenticated' || typeof SignInEndDate.kept(auth, now).signInEndsAt === 'number') return Number.POSITIVE_INFINITY
    const askedAt = Math.max(auth.signInEndAskedAt ?? 0, triedAt ?? 0)
    return askedAt === 0 ? 0 : askedAt + askAgainAfter
  }
}
