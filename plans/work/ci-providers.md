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
| 3   | pnpm + Node + `pnpm install` are inline steps in every job that needs them. The composite action (`.github/actions/install-deps`) was the first form and cannot work here: CircleCI's GitHub Actions emulation resolves every `uses:` in a pre-step phase, before `actions/checkout` puts the repository on disk, so all seven jobs failed with `local action at … has no action.yml` on pipeline #558. On GitHub the steps keep `setup-node`'s `cache: pnpm`; on CircleCI they restore the pnpm store through `actions/cache` (CircleCI intercepts it into its own cache), keyed **per ISO week**, and only `checks` saves it, only when nothing was restored, because CircleCI reports `cache-hit` as always false. The duplication is deliberate: YAML has no way to splice one anchored step list into several jobs, and `tooling/ci-circleci` refuses any `uses: ./` so the composite cannot come back. | `DECIDED` |
| 4   | The push base that unit selection needs comes from `github.event.before` on GitHub; CircleCI leaves it empty, so the `changes` job asks GitHub's push activity (`GET /repos/{repo}/activity?activity_type=push`) for the tip the push replaced. No answer runs everything. `[full-ci]` is read from `git log` (CircleCI has no `head_commit`). On a CircleCI pull request the base is the merge base with `base.sha`. | `DECIDED` |
| 5   | `cancel-siblings` runs on GitHub only: `gh run cancel` needs a GitHub run id, CircleCI's is a pipeline UUID.                                                                                                                                                                                                                                                                                                         | `DECIDED` |
| 6   | `release-cli.yml` stays GitHub-only: CircleCI does not emulate Releases or GitHub attestations.                                                                                                                                                                                                                                                                                                                       | `DECIDED` |
| 7   | A native `.circleci/config.yml` on the Arm Docker Gen 2 medium class (6 credits/min instead of 10) is not built: it would duplicate every step. Revisit if CircleCI becomes the main lane ([31-deferred](../31-deferred.md)).                                                                                                                                                                                         | `DEFERRED` |
| 8   | Batching several landings into one push (each push costs at least one `changes` + `checks`) is proposed, not built ([31-deferred](../31-deferred.md)).                                                                                                                                                                                                                                                                | `OPEN`    |
| 9   | A push to `main` that is no longer main's head skips every job after `changes`: `ci-provider.sh` asks `GET /repos/{repo}/commits/main` (`Accept: application/vnd.github.sha`) and the newer push runs the same jobs on a tree that contains this one. Schedules, dispatches, `[full-ci]` tips, pull requests and an unanswered API always run. No state service, same rule on both providers. | `DECIDED` |
| 10  | CircleCI runs `main` at most once an hour, debounced, inside the free credits. A push no longer runs: 8,342 credits of the Free plan's 30,000 went in two days (314 compute minutes, 2026-11-29 → 12-01, hundreds of landings a day), which spent the month by about 2026-12-04. `ci-provider.sh` skips every job after `changes` on a CircleCI push unless its tip carries `[full-ci]`; a CircleCI API run arrives as a `workflow_dispatch` and runs as before, and GitHub is unchanged. `node tooling/ci-circleci/throttle.ts --once` decides, in order: nothing new (`main` is the tested commit); `MIN_INTERVAL_MINUTES` (60); a 15-minute debounce on main's tip with a 3-hour max wait; then the day's budget, `floor(creditsLeft / daysLeftInPeriod / creditsPerRun)` against today's count in `~/.cache/notrecode/ci-throttle.json` (default 647 credits a run, the highest `credits_used` the Insights API measured once every job ran its suite: #626 544, #636 578, #645 647 on 2026-12-02; #558 (32) and #565 (137) priced no run because every job died in its setup steps, and the old default, 8,342 divided by every pipeline since 2026-11-29, priced a run near 30; every number is a named constant with a flag), then starts its pipeline definition through `POST /api/v2/project/circleci/<org id>/<project id>/pipeline/run` (a GitHub App project: the `gh/astahmer/NOTREcode` slug answers 404, and the slug and definition id are named constants with `--project-slug` / `--definition-id`). At 647 credits a run the month buys about 1.5 runs a day, so the budget, not the hourly ceiling, sets the pace; re-measure from the first green run. | `DECIDED` |
| 11  | Tools a job downloads (jj) go into a `mktemp -d` directory added to `GITHUB_PATH`, never `~/.local/bin`: a CircleCI step cannot write it, so `install` failed with `Permission denied` in `unit`, `system`, `acceptance` and `quarantine` on pipelines #565 and #567. `tooling/ci-circleci` refuses `$HOME/.local/bin` in `ci.yml`. | `DECIDED` |
| 12  | Bun comes from its release zip in a run step, not `oven-sh/setup-bun`: CircleCI's emulation cannot parse that action's `action.yml` (an input carries `type:`), so every `system` shard failed before its first step on pipelines #565 and #567 with `field type not found in type action.Input`. The zip is extracted with `python3 -m zipfile`, which both runner images carry. `tooling/ci-circleci` refuses `oven-sh/setup-bun`; `release-cli.yml` keeps it because it runs on GitHub only. | `DECIDED` |

`tooling/ci-provider/test/ci-provider.test.ts` runs the real script with each provider's environment and fails when a
job after `changes` is not gated on the switch (it failed with seven ungated jobs on the previous `ci.yml`).

## 2. Lanes, automatic fallback and the switch

Status: `DECIDED` 2026-11-29, after GitHub runs on `main` waited 3 h 40 for a Sengi runner on a spent allowance and held
the queue. Sources: [Sengi guide](https://sengi.run/guide) (3,000 free credits per UTC calendar month; once spent, new
free jobs are refused and stay in GitHub's queue), [GitHub billing usage API](https://docs.github.com/en/rest/billing/usage)
(`GET /users/{username}/settings/billing/usage`; the old `/settings/billing/actions` answers 404), the CircleCI GitHub
App's permissions (`gh api /apps/circleci-app`: contents, issues, metadata, pull requests, statuses, no Actions).

| #   | Decision                                                                                                                                                                                                                                                                                                                                                               | Status    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| L1  | Three lanes: `sengi` (the label in `vars.CI_RUNNER`), `github` (GitHub-hosted `ubuntu-latest`), `circleci`. `.github/ci-provider` holds `auto` (first lane with allowance left, in that order) or one lane to force it.                                                                                                                                           | `DECIDED` |
| L2  | GitHub's `changes` job runs on `ubuntu-latest`, the one label that never waits: GitHub runs it, or refuses it at once when the minutes are spent. Every later job takes its `runs-on` from the lane `changes` picked, never from `vars.CI_RUNNER` directly (the unit test fails on a job that does).                                                             | `DECIDED` |
| L3  | Sengi exposes no usage API, so a job on its label that waited 5 minutes (`CI_QUEUE_LIMIT_MINUTES`) without a runner this UTC month marks it out until a later job on it gets a runner. The month filter is the reset; a stuck job leaving the last ten runs tries Sengi again (one push waits 5 minutes). The `changes` job cancels runs stuck past the limit. | `DECIDED` |
| L4  | GitHub-hosted is out when a hosted job was refused this month, or, with `CI_LANE_GITHUB_TOKEN` (Plan: read), when the account's billed Linux minutes reach `CI_GITHUB_FREE_MINUTES` (2000) less `CI_GITHUB_RESERVE_MINUTES` (60).                                                                                                                              | `DECIDED` |
| L5  | CircleCI needs no reading: its API has no month-to-date credit balance (insights report rolling 1–90-day windows only), and at 0 credits CircleCI refuses its own jobs, so its `changes` never runs. No CircleCI token is stored.                                                                                                                                | `DECIDED` |
| L6  | Both providers compute the same lane from the same Actions history; CircleCI reads it with `CI_LANE_GITHUB_TOKEN`, because its own token cannot. Without it CircleCI never selects itself in `auto` and warns. At a transition one push may run on two lanes or none; the next push corrects it.                                                                | `DECIDED` |
| L7  | Each `main` run has its own concurrency group, so a stuck run no longer holds every later push; the superseded-head rule (decision 9) does the collapsing instead.                                                                                                                                                                                              | `DECIDED` |
| L8  | When GitHub refuses `changes`, Sengi is unreachable too (GitHub schedules it through that job), so the rest of the month runs on CircleCI. Putting `changes` on Sengi would make it wait forever on a spent Sengi instead.                                                                                                                                       | `DECIDED` |
| L9  | CircleCI validates the file before any job runs and rejects an expression-valued `runs-on` (every pipeline failed with `job cancel-siblings: invalid workflow: runs-on label "${{ … }}" is not supported`). It reads `.circleci/github-actions-ci.yml` instead, generated from `ci.yml` by `tooling/ci-circleci`: literal `ubuntu-latest`, GitHub-only jobs and `concurrency` dropped, and every construct the feature table marks rejected refused at generation. `node --run regen -- --check` (CI's `checks` job) fails while it is stale; it sits outside `.github/workflows/` so GitHub never runs it. | `DECIDED` |
| L10 | The throttle reads the period's spend instead of assuming a full plan (supersedes L5's "no month-to-date balance"): `tooling/ci-circleci/throttle.ts` sums the `credits_used` of every run created at or after the period start (`GET /api/v2/insights/<slug>/workflows/ci?all-branches=true`, paged, since Insights has no balance endpoint) and divides `planCredits` (default 30,000, `--plan-credits`) less that sum; the period start is the first day of the current UTC month unless `--period-start` names another. A refusal, a timeout, an unreadable page or a period over 20 pages is `unread` and falls back to the whole plan, saying why, because the old `--credits-left` default printed `30000 credits left over 29.8 day(s) at 647 a run allows 1 run(s) today` on 2026-12-02 06:53 while the month had spent 8,342 credits by 11-30 alone. Every decision line ends with `credits: <used> used, <left> left this period`, so the number the budget rule divided is never a mystery. Insights lags a day and is not a billing page: it sets the pace, it never proves the balance. | `DECIDED` |

Flip it: write one of `auto`, `sengi`, `github`, `circleci` as the only content of `.github/ci-provider` and land it;
the commit that flips it already runs on the new lane. A forced `sengi` needs `vars.CI_RUNNER`. While another lane runs,
GitHub's `changes` still costs 1 GitHub minute a push (or is refused for free when the minutes are spent) and CircleCI's
about 10 credits; pause the CircleCI trigger if it stays unused for long.

Owner setup for `auto`:

0. Point the CircleCI pipeline at the generated file: **CircleCI → Project Settings → Project Setup → pipeline
   `build-and-test` → edit (pencil) → Config filepath** → `.circleci/github-actions-ci.yml`, keep the **GitHub Actions
   workflow file** box ticked, **Save**.

1. Create a fine-grained token at **GitHub → Settings → Developer settings → Fine-grained tokens**: resource owner
   `astahmer`, repository `astahmer/NOTREcode` only, repository permission **Actions: Read and write**, account
   permission **Plan: Read**, expiry as short as you like. No other permission.
2. Store it under the name `CI_LANE_GITHUB_TOKEN` twice: as a repository secret (**notrecode → Settings → Secrets and
   variables → Actions → New repository secret**) and as a CircleCI project environment variable (**CircleCI → Project
   Settings → Environment Variables → Add**).
3. Keep `CI_RUNNER` = `sengi-basic-2-ubuntu-2404` as a repository variable. Optional variables, only to change
   defaults: `CI_GITHUB_FREE_MINUTES` (3000 on GitHub Pro).
4. Write `auto` in `.github/ci-provider` and land it.

## 3. Owner steps left in the CircleCI dashboard

Nothing here can be done from the repository; none of it needs a card or a paid plan.

1. In the [CircleCI web app](https://app.circleci.com/home), stay on the **Free** plan. Never add a payment method: on
   Free, credits at 0 stop jobs instead of billing.
2. **Create Project** → name `notrecode` → pipeline name `github-actions-ci` → **GitHub Cloud**: install the CircleCI GitHub
   App on the `astahmer` account with **Only select repositories** → `astahmer/NOTREcode`.
3. **Select your config source** → **Use existing GitHub Actions workflow file** → `.circleci/github-actions-ci.yml`. Checkout
   source: the same repository. (CLI equivalent: `circleci pipeline create … --config-file .github/workflows/ci.yml --config-file-type github-actions`;
   the flag matters, without it CircleCI reads the file as CircleCI syntax.)
4. Trigger: **Pushes to default branch** only. Not "All pushes" (CircleCI ignores `on.push.branches`), not a PR preset
   (it would double every PR branch push), and no schedule trigger: a daily full run is 30 × 430 = 12,900 credits, 43 %
   of the month. A weekly one (4 × 430 = 1,720) is affordable if you want it. Decision 10 already makes a push skip every
   job after `changes`, so this trigger needs no change; disabling it too stops even that one job (about 10 credits a push).
5. The only CircleCI environment variable is `CI_LANE_GITHUB_TOKEN` (section 2, for `auto`). Do not create `CI_RUNNER`
   there: CircleCI rejects every `runs-on` label other than `ubuntu-*` and `self-hosted`.
6. Optional: **Project Settings → Advanced → Auto-cancel redundant workflows** on. It never cancels `main` (same as the
   GitHub `concurrency` rule), so it only matters if you later trigger other branches.
7. Flip `.github/ci-provider` to `circleci` and land. On the first run, open one job: note the **resource class** in the
   job details and the **Resources** tab, check the steps actually ran (CircleCI warns some Actions features are
   accepted with no effect), and read **Plan → Plan Usage** for the credits it took. Send those three numbers back so
   section 4 replaces its estimates.
8. The one owner step decision 10 adds: create a personal API token at
   [CircleCI → Personal API Tokens](https://app.circleci.com/settings/user/tokens), then export `CIRCLECI_TOKEN` on the
   machine that runs `node tooling/ci-circleci/throttle.ts --once` hourly (or store it with `notre secrets set CIRCLECI_TOKEN`
   and export it from there). Nothing else: disabling "build on push" is **not** needed once a push skips its jobs.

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

The push rate decides what CircleCI can carry. On 2026-11-29 between 00:01 and 16:22 UTC, `main` got 160 pushes (the
`ci` push runs' creation times): median gap 134 s, a quarter under 74 s. The superseded-head rule (decision 9) skips a
push only if the next one arrives before `changes` asks for the head. On GitHub that answer came 50–117 s after the push
(four runs today); CircleCI's start delay is not measured yet. Share of today's pushes a newer push had already
replaced by then:

| Push → head check | Superseded | Credits for the 160 pushes (80 run, 10 skipped) | Free month at this rate |
| ----------------- | ---------- | ------------------------------------------------ | ----------------------- |
| no rule           | 0          | 160 × 80 = 12,800                                | 30,000 / 12,800 ≈ 2.3 d |
| 60 s              | 22         | 138 × 80 + 22 × 10 = 11,260                      | ≈ 2.7 d                 |
| 90 s              | 54         | 106 × 80 + 54 × 10 = 9,020                       | ≈ 3.3 d                 |
| 120 s             | 76         | 84 × 80 + 76 × 10 = 7,480                        | ≈ 4.0 d                 |

That is 16.4 hours of pushes. Extrapolated to 24 hours (×1.46), the 90 s row is ~13,200 credits a day. The rule saves
about 30 %, not whole bursts, because the land queue spaces pushes further apart than the check delay. At today's pace
CircleCI carries about 2–4 days of a spent month; batching (decision 8) is still the lever that changes the order of
magnitude. Use CircleCI to bridge a spent GitHub/Sengi quota, not as the main lane.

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
| `setup-node` `cache:` (needs `ACTIONS_RUNTIME_TOKEN`) | Silently skipped                              | `actions/cache/restore` + `save` in the inline dependency steps, CircleCI only.                                             |
| Local actions (`uses: ./.github/…`)                 | Docs call them partial, but the emulation resolves the path in a pre-step phase before `actions/checkout`, so it is never found (pipeline #558) | No local actions: the dependency steps are inlined (row 3), and `tooling/ci-circleci` rejects `uses: ./`. |
| `actions/cache` `cache-hit`                         | Always `false`                                  | A step checks whether the store directory came back before saving.                                                      |
| `upload-artifact` `retention-days`                  | Ignored (15 days, Free)                         | Reports upload on failure only, so they stay small.                                                                     |
| `runs-on` labels | Only `ubuntu-*` and `self-hosted`, checked before any job runs, so no expression | The generated `.circleci/github-actions-ci.yml` has literal `ubuntu-latest` everywhere (L9). |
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

## 7. Unit shards read a published baseline, or run whole

Status: `DECIDED` 2026-12-01. The `unit` job used to hand `--changed <base>` to Vitest, which answers from the last run's
record and cannot say why it refused, and no map survived a job: every shard re-derived the change from scratch. The
landed selector (`tooling/test-select`, `plugins/project-checks/src/test-select.ts`) answers better and refuses in words,
and its record can be published and restored. `.github/scripts/unit-shard.sh` is the one place that decides what a shard
runs; `tooling/ci-circleci/test/unit-selection.test.ts` drives it in a real Git and Vitest repository.

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                | Status    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| U1  | The `unit` job calls `bash .github/scripts/unit-shard.sh run --shard N --base <unit-base> [--baseline DIR]`; the script asks `node --run test:select -- --json --base <sha>`, decodes the answer, and passes the selected paths as separate argv entries ahead of the existing `--shard`, reporter, worker and bail flags. Selected text never passes through a shell. An empty selection prints a named skip and spawns no Vitest. | `DECIDED` |
| U2  | Every answer the script cannot vouch for runs the whole shard and prints the reason above the suite: `[full-ci]`, a schedule or a full dispatch, no base, a base not in this checkout, a selector that failed, JSON no reader accepts, a path that resolves outside the checkout, and an incomplete or foreign baseline.                                                                                                | `DECIDED` |
| U3  | A baseline is three exact keys, `unit-map.v1.<provider>-<platform>.<lockfile>.<sha>.<shard>`, one per shard. All three must restore and agree with this run's epoch, provider, platform, lockfile and base commit, or the shard runs whole: a partially published baseline is a run that did not finish green, not a map to half-trust. Nothing is restored by prefix.                                                   | `DECIDED` |
| U4  | Only a green push to canonical `main` on GitHub publishes (`stage` + `actions/cache/save`), never a pull request and never CircleCI. Each entry carries the shard's `dependencies.json` record directories and a small `manifest.json` naming them, never the Vite transform or results cache: a stale record can select the wrong files, and no verdict travels through the cache.                                     | `DECIDED` |
| U5  | Restored records go into `node_modules/.vitest/vitest/unit-map-shard-<n>-<hash>/`, distinct directories the selector's existing `recordedFiles` folds into one map. A warm run republishes every record it holds beside its own fresh one, so an unchanged test keeps its dependencies and a later edit to one of them still selects it.                                                                                  | `DECIDED` |
| U6  | An incremental chain is bounded: the manifest counts the warm runs it has carried, and a run records every file again once that count reaches 20 (and every schedule or full dispatch does). Past the cap the drift a chain accumulates per run cannot grow without limit.                                                                                                                                              | `DECIDED` |
| U7  | CircleCI keeps running whole shards: its cache is immutable per key and reports `cache-hit` as always false, so a pull-request job there could fill a key a `main` run would then trust. The generated copy still calls the selector, and the `no-record` reason it prints says why nothing was carried.                                                                                                                  | `DECIDED` |
| U8  | Unverified: one real GitHub run restoring a warm baseline and publishing the next one end to end, the chain cap over 20 real landings, and whether `actions/cache/save` on a re-run of the same commit fails or no-ops (the publish step tolerates both).                                                                                                                                                                | `OPEN`    |

What it means on a push that touched no test and no module: the selector names nothing, and every shard prints one line
and exits without a Vitest process. What it means on a docs-only push: the job does not run at all, as before. What it
means on a change the record cannot carry (a package manifest, the lockfile, `vitest.config.ts`, a module the config or
the global setup imports, an added or deleted file): every shard runs whole, with that path named in the log.
