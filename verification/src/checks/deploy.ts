import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `deploy/README.md` Open 1 and `plans/14-gap-audit.md` DP2/DP3/DP12: "no real deploy was run: both stacks import and
 * typecheck under Node, but `alchemy plan/deploy` needs credentials and `scripts/vps-deploy.sh` needs a host. Unverified,
 * including that Alchemy forwards `build.input.treeshake` to its rolldown build as its source says."
 *
 * The user asked for the plan, not the deploy: `alchemy plan` resolves the resources, forwards the build settings and
 * hits the provider's API without creating anything. That is the missing evidence, and it leaves no infrastructure.
 */

interface PlanOptions {
  readonly id: string
  readonly title: string
  readonly config: string
  readonly env: ReadonlyArray<string>
  readonly note: string
  readonly ledger: string
}

const plan = (options: PlanOptions): Check => ({
  id: options.id,
  title: options.title,
  cost: 'machine',
  ledger: options.ledger,
  requires: { env: options.env, binaries: ['pnpm'], note: options.note },
  run: context =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: 'pnpm',
        args: ['exec', 'alchemy', 'plan', '--config', options.config, '--stage', 'verify', '--no-input'],
        cwd: `${context.repoRoot}/deploy`,
        timeoutMs: 300_000,
      })
      yield* Checks.requireThat(
        result.exitCode === 0,
        `alchemy plan exited ${result.exitCode}`,
        `${Checks.tail(result.stdout, result.stderr)}\n→ run: cd deploy && pnpm exec alchemy plan --config ${options.config} --stage verify`,
      )
      yield* Checks.requireThat(
        /plan|create|update|no changes|resources/iu.test(result.stdout),
        'alchemy printed no plan: the stack may not have been resolved',
        Checks.quote(result.stdout, 15),
      )
      return Checks.passed(`alchemy resolved ${options.config} against the provider (plan only)`, Checks.quote(result.stdout, 12))
    }),
})

export const cloudflarePlan = plan({
  id: 'deploy/cloudflare-plan',
  title: 'The Cloudflare stack plans against the real API (Worker, Durable Object, no deploy)',
  config: 'alchemy.cloudflare.ts',
  env: ['CLOUDFLARE_API_TOKEN'],
  note: 'needs a Cloudflare token; `plan` creates nothing',
  ledger: 'D1',
})

export const vpsPlan = plan({
  id: 'deploy/vps-plan',
  title: 'The VPS stack plans against the real host (plan only)',
  config: 'alchemy.vps.ts',
  env: ['MAOCODE_VPS_HOST'],
  note: 'needs MAOCODE_VPS_HOST (root@host with SSH access); `plan` creates nothing',
  ledger: 'D2',
})
