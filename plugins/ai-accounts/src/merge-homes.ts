import { contributeEach } from '@notrecode/kernel/contribution'
import { Effect } from 'effect'
import { type AccountReferenceOptions, rewriteAccountIdReferences } from './account-id-sweep.ts'
import { type Account, AccountStoreFailure, type SharedHome } from './contracts.ts'
import type { makeStore } from './store.ts'

type Store = ReturnType<typeof makeStore>

/**
 * A CLI home is one account (owner, Fix-B): the ids that share one home on one host, each group in the order its ids
 * were created, so `kept` is the one a person had first and `folded` the copies a later detection or import minted.
 */
const sharedHomes = (accounts: ReadonlyArray<Account>): ReadonlyArray<typeof SharedHome.Type> => {
  const byHome = new Map<string, Array<Account>>()
  for (const account of accounts) {
    if (account.profileDir === null) continue
    const key = JSON.stringify([account.host, account.profileDir])
    byHome.set(key, [...(byHome.get(key) ?? []), account])
  }
  return [...byHome.values()].flatMap(group => {
    const [kept, ...folded] = [...group].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    if (kept === undefined || kept.profileDir === null || folded.length === 0) return []
    return [{ host: kept.host, profileDir: kept.profileDir, kept: kept.id, folded: folded.map(each => each.id) }]
  })
}

/** `accounts.mergeHomes`: the preview, or (`apply: true`) each group folded into its oldest id and the references swept. */
export const mergeHomes = Effect.fn('accounts merge homes')(function* (input: {
  readonly store: Store
  readonly apply: boolean
  readonly locations: AccountReferenceOptions
}) {
  const groups = sharedHomes((yield* input.store.list({})).map(stored => stored.account))
  if (!input.apply || groups.length === 0) return { applied: input.apply, groups, files: 0 }
  for (const group of groups)
    for (const from of group.folded) {
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one account per transaction, so a failure names the id that stopped
      const moved = yield* input.store.fold({ from, into: group.kept })
      yield* Effect.logInfo(
        `folded account ${from} into ${group.kept} (one CLI home ${group.profileDir}): ${moved.pins} thread pin(s), ${moved.usage} usage row(s)`,
      )
    }
  const swept = yield* rewriteAccountIdReferences(input.locations).pipe(
    Effect.mapError(
      () =>
        new AccountStoreFailure({
          message: 'the accounts were folded, but their references in runs, threads or config files were not all rewritten',
          hint: 'Restart notrecode: its boot finishes the rewrite (`notre serve restart`); `notre doctor` then shows what is left.',
        }),
    ),
  )
  yield* Effect.annotateCurrentSpan({ groups: groups.length, files: swept.files })

  return { applied: true, groups, files: swept.files }
})

interface DoctorFindingView {
  readonly check: string
  readonly status: 'ok' | 'warn' | 'fail' | 'skipped'
  readonly summary: string
  readonly hint: string | null
}

interface DoctorReportView {
  readonly worst: 'ok' | 'warn' | 'fail'
  readonly findings: ReadonlyArray<DoctorFindingView>
}

const worstOf = (findings: ReadonlyArray<DoctorFindingView>): 'ok' | 'warn' | 'fail' =>
  findings.some(finding => finding.status === 'fail') ? 'fail' : findings.some(finding => finding.status === 'warn') ? 'warn' : 'ok'

const homesFinding = (groups: ReadonlyArray<typeof SharedHome.Type>): DoctorFindingView =>
  groups.length === 0
    ? { check: 'cli-homes', status: 'ok', summary: 'one account per CLI home', hint: null }
    : {
        check: 'cli-homes',
        status: 'warn',
        summary: groups.map(group => `${[group.kept, ...group.folded].join(', ')} share the CLI home ${group.profileDir}`).join('; '),
        hint: '`notre accounts merge-homes` shows which id each home keeps; `notre accounts merge-homes --yes` folds the others into it, runs and threads included.',
      }

/** The doctor is another plugin: selected by id, so ai-accounts loads without it. */
export const homesDoctor = (store: Store) =>
  contributeEach({
    select: operation => operation.id === 'installation.doctor',
    build: () => ({
      phase: 'finalize',
      name: 'cli-homes',
      map: (report: DoctorReportView) =>
        store.list({}).pipe(
          Effect.map(found => homesFinding(sharedHomes(found.map(stored => stored.account)))),
          Effect.orElseSucceed(() => null),
          Effect.map(finding => {
            if (finding === null) return report
            const findings = [...report.findings, finding]
            return { worst: worstOf(findings), findings }
          }),
        ),
    }),
  })
