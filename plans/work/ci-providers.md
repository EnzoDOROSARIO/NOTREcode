# CI providers: GitHub Actions or CircleCI, one switch

Status: `DECIDED` 2026-11-29. The GitHub Actions minutes and the Sengi runner allowance were spent for the month; CircleCI's
free plan is a third, zero-spend lane for the same gate. Researched against CircleCI's own pages on 2026-11-29:
[pricing](https://circleci.com/pricing/), [GitHub Actions workflow as pipeline config (Preview)](https://circleci.com/docs/guides/orchestrate/use-a-github-actions-workflow-file-as-your-pipeline-configuration/),
[credits and free plan limits](https://circleci.com/docs/guides/plans-pricing/credits/),
[resource classes and credits/min](https://circleci.com/product/features/resource-classes/),
[storage and network charges](https://circleci.com/docs/guides/optimize/persist-data/),
[auto-cancel](https://circleci.com/docs/guides/orchestrate/skip-build/),
[GitHub App trigger presets](https://circleci.com/docs/guides/orchestrate/github-trigger-event-options/).

## 1. What changed

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                               | Status    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 1   | CircleCI runs `.github/workflows/ci.yml` itself, as a GitHub Actions workflow pipeline. No `.circleci/config.yml`, no second copy of a build or test command.                                                                                                                                                                                                                                                         | `DECIDED` |
| 2   | `.github/ci-provider` (one word, `github` or `circleci`) is the only switch. `.github/scripts/ci-provider.sh` in the `changes` job reads it on both providers; on the provider it does not name, every later job is skipped. An explicit `workflow_dispatch` (GitHub "Run workflow", a CircleCI API or web-app run) always runs where it was asked.                                                                  | `DECIDED` |
| 3   | `.github/actions/install-deps` (composite) replaces the pnpm + Node + `pnpm install` steps the six jobs repeated. On GitHub it keeps `setup-node`'s `cache: pnpm`; on CircleCI it restores the pnpm store through `actions/cache` (CircleCI intercepts it into its own cache), keyed **per ISO week**, and only `checks` saves it, only when nothing was restored.                                                    | `DECIDED` |
| 4   | The push base that unit selection needs comes from `github.event.before` on GitHub; CircleCI leaves it empty, so the `changes` job asks GitHub's push activity (`GET /repos/{repo}/activity?activity_type=push`) for the tip the push replaced. No answer runs everything. `[full-ci]` is read from `git log` (CircleCI has no `head_commit`). On a CircleCI pull request the base is the merge base with `base.sha`. | `DECIDED` |
| 5   | `cancel-siblings` runs on GitHub only: `gh run cancel` needs a GitHub run id, CircleCI's is a pipeline UUID.                                                                                                                                                                                                                                                                                                         | `DECIDED` |
| 6   | `release-cli.yml` stays GitHub-only: CircleCI does not emulate Releases or GitHub attestations.                                                                                                                                                                                                                                                                                                                       | `DECIDED` |
| 7   | A native `.circleci/config.yml` on the Arm Docker Gen 2 medium class (6 credits/min instead of 10) is not built: it would duplicate every step. Revisit if CircleCI becomes the main lane ([31-deferred](../31-deferred.md)).                                                                                                                                                                                         | `DEFERRED` |
| 8   | Batching several landings into one push (each push costs at least one `changes` + `checks`) is proposed, not built ([31-deferred](../31-deferred.md)).                                                                                                                                                                                                                                                                | `OPEN`    |

`tooling/ci-provider/test/ci-provider.test.ts` runs the real script with each provider's environment and fails when a
job after `changes` is not gated on the switch (it failed with seven ungated jobs on the previous `ci.yml`).

## 2. Flip the provider

1. Write `circleci` (or `github`) as the only content of `.github/ci-provider` and land it. The commit that flips it
   already runs on the new provider: both read the file at the commit they test.
2. Nothing else changes: `CI_RUNNER` still picks GitHub-hosted, Blacksmith or Sengi inside the GitHub provider.
3. While `circleci` is selected, GitHub still starts each push's `changes` job (it decides to skip the rest). With the
   GitHub quota spent, that run fails to start; that costs nothing. `gh workflow disable ci` silences it if the red runs
   bother you, `gh workflow enable ci` before flipping back.
4. While `github` is selected, CircleCI still runs `changes` once per push, about 10 credits. Pause the CircleCI trigger
   if GitHub stays the provider for long.

## 3. Owner steps left in the CircleCI dashboard

Nothing here can be done from the repository; none of it needs a card or a paid plan.

1. In the [CircleCI web app](https://app.circleci.com/home), stay on the **Free** plan. Never add a payment method: on
   Free, credits at 0 stop jobs instead of billing.
2. **Create Project** → name `maocode` → pipeline name `github-actions-ci` → **GitHub Cloud**: install the CircleCI GitHub
   App on the `astahmer` account with **Only select repositories** → `astahmer/maocode`.
3. **Select your config source** → **Use existing GitHub Actions workflow file** → `.github/workflows/ci.yml`. Checkout
   source: the same repository. (CLI equivalent: `circleci pipeline create … --config-file .github/workflows/ci.yml --config-file-type github-actions`;
   the flag matters, without it CircleCI reads the file as CircleCI syntax.)
4. Trigger: **Pushes to default branch** only. Not "All pushes" (CircleCI ignores `on.push.branches`), not a PR preset
   (it would double every PR branch push), and no schedule trigger: a daily full run is 30 × 430 = 12,900 credits, 43 %
   of the month. A weekly one (4 × 430 = 1,720) is affordable if you want it.
5. Do not create a `CI_RUNNER` variable or any environment variable in the CircleCI project: `ci.yml` reads no secrets,
   and CircleCI rejects every `runs-on` label other than `ubuntu-*` and `self-hosted`.
6. Optional: **Project Settings → Advanced → Auto-cancel redundant workflows** on. It never cancels `main` (same as the
   GitHub `concurrency` rule), so it only matters if you later trigger other branches.
7. Flip `.github/ci-provider` to `circleci` and land. On the first run, open one job: note the **resource class** in the
   job details and the **Resources** tab, check the steps actually ran (CircleCI warns some Actions features are
   accepted with no effect), and read **Plan → Plan Usage** for the credits it took. Send those three numbers back so
   section 4 replaces its estimates.

## 4. Credits

CircleCI's Free plan: 30,000 credits a month, 30 concurrent jobs, x86 Linux VM medium (2 CPU, 7.5 GB) at 10 credits/min,
storage 2 GB-months (60 GB-days) included and 14 credits per GB-day past it, cloud network free. A GitHub Actions
pipeline cannot choose its resource class; the estimate below assumes the Linux VM medium (`runs-on: ubuntu-latest` and
`sudo apt-get` need a VM). Step 7 above confirms it. Minutes are each job's GitHub-hosted measurement (2 CPU, the
README's 30-minute full run split by shard), rounded **up** per job, a ceiling.

| Job                            | Full run (min)        | Code push (min) | Docs-only push (min) |
| ------------------------------ | --------------------- | --------------- | -------------------- |
| changes                        | 1                     | 1               | 1                    |
| checks                         | 3 (85–134 s measured) | 3               | 2 (85–92 s)          |
| unit, 3 shards                 | 3 × 3 = 9             | 3 × 1 = 3       | —                    |
| quarantine                     | 1 (41–50 s)           | 1               | —                    |
| secret-service                 | 2 (107 s)             | —               | —                    |
| system, 3 shards               | 3 × 7 = 21            | —               | —                    |
| acceptance                     | 6 (5.5 min)           | —               | —                    |
| **total × 10 credits/min**     | **43 → 430 credits**  | **8 → 80**      | **3 → 30**           |
| **runs on 30,000 credits/mo**  | **69**                | **375**         | **1,000**            |

A code push that touches the lockfile or a test configuration runs the whole unit suite: 14 min, 140 credits, 214 a
month. An unselected provider's `changes` job: 1 min, 10 credits.

The push rate decides what CircleCI can carry: 455 `ci` push runs in the 7 days to 2026-11-29, about 65 a day. At 80
credits that is 5,200 credits a day, so **the free month lasts about 6 days** as the only lane. Use it to bridge a spent
GitHub/Sengi quota, not as the main lane, unless pushes are batched (decision 8).

Cache storage, measured on this repository's lockfile (Apple M4, a fresh store): the pnpm store is 2.8 GB on disk,
0.58 GB as zstd-3 and 0.71 GB as gzip-1. CircleCI keeps a cache 15 days on Free (custom retention is paid-only), so one
save is about 0.71 × 15 = 10.7 GB-days:

1. Keyed per week: ~4.35 saves a month × 10.7 = 46 GB-days, inside the free 60: **0 credits**.
2. Keyed per lockfile, as first asked: the lockfile changed 217 times in those 7 days, ~940 a month × 10.7 = ~10,000
   GB-days, (10,000 − 60) × 14 ≈ **139,000 credits a month**, four times the plan. That is why the key is weekly; pnpm
   downloads only the packages the week's store lacks.

## 5. GitHub Actions features CircleCI does not honour, and what `ci.yml` does

| Feature                                             | On CircleCI                                     | Workaround here                                                                                                         |
| --------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `on:` branch filters and `schedule.cron`            | Not read                                        | The CircleCI trigger decides: "Pushes to default branch"; a schedule is a CircleCI trigger.                              |
| `concurrency`                                       | No effect                                       | Auto-cancel redundant workflows (never on `main`, as on GitHub). Every `main` push runs; GitHub collapses pending ones. |
| `strategy.fail-fast`                                | No effect                                       | Each shard keeps `--bail=1`; a red shard stops itself, siblings finish.                                                  |
| `github.event.before`, `head_commit`                | Empty                                           | Push activity API for the base, `git log` for `[full-ci]`; no answer means a full run, never a narrower one.             |
| Pull request `github.sha`                           | Head commit, not GitHub's merge commit          | Merge base with `pull_request.base.sha`.                                                                                |
| `setup-node` `cache:` (needs `ACTIONS_RUNTIME_TOKEN`) | Silently skipped                              | `actions/cache/restore` + `save` in `install-deps`, CircleCI only.                                                      |
| `actions/cache` `cache-hit`                         | Always `false`                                  | A step checks whether the store directory came back before saving.                                                      |
| `upload-artifact` `retention-days`                  | Ignored (15 days, Free)                         | Reports upload on failure only, so they stay small.                                                                     |
| `runs-on` labels                                    | Only `ubuntu-*` and `self-hosted`               | Never set `CI_RUNNER` in CircleCI; the expression falls back to `ubuntu-latest`.                                        |
| `gh run cancel` with `github.run_id`                | Run id is a UUID                                | `cancel-siblings` is GitHub-only.                                                                                       |
| Releases, attestations                              | Not emulated                                    | `release-cli.yml` stays on GitHub.                                                                                      |

Unverified until the first CircleCI run (step 7): the resource class, that `jq` and `curl` are on the image (without them
the base falls back to a full run), that CircleCI's GitHub App token may read the push activity, that
`actions/cache/save` with an existing key writes nothing, and the `secret-service` job's `sudo apt-get` and session bus.

## 6. Performance recommendations, measured

1. Keep the weekly store key: a warm-store `pnpm install --frozen-lockfile --offline` took 9 s against 74 s cold
   (Apple M4, same lockfile), so about a minute saved per job, ~6 minutes (60 credits) on a full run, at zero storage cost.
2. Batch landings: each push costs at least `changes` + `checks` (40 credits) before any test runs; ten landings in one
   push pay that once.
3. Do not drop to Docker small (1 CPU, 5 credits/min): the suites already run 2 workers on 2 CPUs, so the same work takes
   about twice the minutes for the same credits, closer to every per-test timeout.
4. If CircleCI becomes the main lane, the one real price cut is Arm Docker Gen 2 medium (2 CPU, 8 GB, 6 credits/min,
   Beta): 40 % fewer credits per minute, at the cost of a native config (decision 7) and arm64 jj and Chromium.
