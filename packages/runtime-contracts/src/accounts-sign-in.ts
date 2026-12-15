/**
 * The `runs.signal` event an account plugin delivers once an account is signed in. A turn parked with
 * `waitForSignIn` waits for it, then leases an account again instead of failing for lack of one.
 */
export const accountsSignedInEvent = 'accounts.signed-in'
