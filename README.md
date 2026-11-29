# maocode

The best coding and multi-agent harness we can build, on top of a platform where **every piece of behavior is a plugin-defined, overridable operation**.

The same application model has to work at both ends:

1. A tiny local CLI that boots in under 200 ms, needs no server, database service or network, and feels like Pi.
2. A federated network where humans and agents collaborate across independently run installations, automate work, and share compute and model capacity.

## What we want

1. **Everything is an operation.** Any function that could be seen as business logic (listing threads, creating one, invoking a model, running a tool, running tests) goes through a typed operation. Plugins and configuration can replace it, guard it, decorate it or observe it, without callers changing. The UI, the CLI, agents, automations and remote peers all invoke the same configured behavior.
2. **Everything is a plugin.** The agent loop, sessions, memory, storage, durability, VCS isolation, multiplayer, the CLI and the web UI are all replaceable plugins on the same public API as third-party code.
3. **Durable by default where it matters.** Runs survive crashes, restarts and lost workers, and resume without repeating committed side effects.
4. **Multiplayer from day 1.** Humans, agents, bots, webhooks and MCP callers are all participants in the same threads.
5. **Federated, not centralized.** Independent installations share selected threads, agents and workers without a global authority.
6. **Distributed when it is faster.** A run can edit on one machine and shard tests across others, and stays local when that is quicker.
7. **Cheap to run anywhere.** Zero services locally; VPS, AWS and Cloudflare Durable Objects through Alchemy.
8. **Resource sharing as plugins.** Compute pools, model capacity pools and optional reciprocity.

How we build it is fixed by [PRINCIPLES.md](PRINCIPLES.md): five axioms, their corollaries and a decision test.

Everything we want it to do, one line per capability with its status: [VISION.md](VISION.md).

## How, briefly

1. TypeScript with Effect exposed directly to plugins; contracts are Effect Schema so they serialize across processes, machines and languages; plugins can also be written in Python, Go or any language over stdio, in WebAssembly or in Lua ([language-host](packages/language-host/README.md)).
2. Operations compose in fixed phases (`admit → prepare → around → impl → finalize → observe`). Order comes from declared constraints, never load order; conflicting replacements are errors; `explain` shows why a plan looks the way it does. An operation nobody extends compiles to its implementation: measured 783 ns/call against a 106 ns direct Effect call (`packages/kernel/bench/invoke.ts 50000`), cheap but not free.
3. Plugins reload as whole generations: the new one is built and validated before the old one is closed, and durable runs keep the behavior they started with.
4. Per-resource authority with self-certifying identities instead of a central server: a thread, an agent or a fleet worker is shared with another installation by a signed, revocable, audited capability; the owner runs the work and what leaves it is redacted ([federation](plugins/federation/README.md#sharing-an-agent-or-a-worker)).
5. The web UI is one Effect UI root with every view a component of it ([plans/30-effect-ui.md](plans/30-effect-ui.md)); a plugin module still on the v1 `api.hosted` API draws through a lazily loaded host during its deprecation window ([plans/31-deferred.md](plans/31-deferred.md#owner-delegated-decisions-2026-11-29)); the best parts of [dshfiles](https://github.com/astahmer/dshfiles) are reused; best-effort DSH compatibility plus a migration skill.

Details, statuses and open questions live in [plans/](plans/README.md). The first-milestone proofs live in [acceptance/](acceptance/README.md).

How maocode compares with t3code, OpenCode, DSH, dshfiles, pi, Claude Code and Codex, kept current by the watchtower plugin: [COMPARISON.md](COMPARISON.md).

## Quick start

macOS or Linux, with nothing installed: one line fetches the newest release binary for this machine, verifies it
against that release's `SHA256SUMS`, installs it into `~/.local/bin` and opens the setup page in your browser.

```sh
curl -fsSL https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/install.sh | sh
```

It never uses sudo and never edits a shell profile: when `~/.local/bin` is not on `PATH` it prints the line to add,
and `MAO_INSTALL_DIR` puts `mao` somewhere else. A checksum that does not match refuses the install, and re-running
the same line is the update path (`deploy/install/install.sh`). Piped, in CI, or with `--no-setup` it stops after
installing and prints `mao setup --web`; `MAO_SETUP=1` makes a wrapper start the page anyway.

The guided walkthrough, from install to a first answer and a second device, is [docs/start/quick-start.md](docs/start/quick-start.md).

## Use it

```sh
pnpm install
node apps/cli/src/main.ts                 # status and help (`mao`)
node apps/cli/src/main.ts chat new "…"    # an agent turn in this project (configure a model in ~/.maocode/config.json)
node apps/cli/src/main.ts serve           # authenticated server for the web UI, other users and peers
pnpm --filter @maocode/web run dev        # web UI (Effect UI) against a local server
node apps/cli/build.ts                    # bundle (dist/mao.mjs) and bun binaries
```

## Hosting the release binaries

`mao assist` prints a one-liner that downloads this version's `mao` binary into a temporary directory and verifies it
against the SHA256 embedded in the line. GitHub serves Release assets only to authenticated callers when the repository
is private, so the default is the public mirror named by one constant in `plugins/assist/src/invite.ts`:
`https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/<version>/`, the `mao-releases` R2 bucket over its `r2.dev`
subdomain. That constant moves back to the version's GitHub Release once the repository is public; until then
`assist.releaseBaseUrl` and `--release-url` point the line at any other base.

The release workflow publishes the mirror for every `cli-v*` tag from the secrets and variable below: it writes
`cli/<version>/mao-darwin-arm64`, `mao-darwin-x64`, `mao-linux-x64`, `mao-linux-arm64` and `SHA256SUMS` (the same bytes
the GitHub Release holds), the quick start's installer as `cli/install.sh` and `cli/<version>/install.sh`, plus
`cli/latest.txt` with the newest version's base URL.

The bucket and the variable are already set: `MAO_RELEASE_BASE_URL` holds the `r2.dev` base above. A fresh
installation needs, once:

1. An R2 bucket named `mao-releases` with public access: its `r2.dev` subdomain (quick, rate-limited, fine for trying
   it) or a custom domain.
2. An R2 API token scoped to that bucket with Object Read & Write.
3. The four repository secrets and the one repository variable, with no values on the command line:

```sh
gh secret set R2_ACCOUNT_ID
gh secret set R2_ACCESS_KEY_ID
gh secret set R2_SECRET_ACCESS_KEY
gh secret set R2_BUCKET               # mao-releases
gh variable set MAO_RELEASE_BASE_URL  # the public base, no trailing slash
```

Each `gh` command reads the value from its prompt. To point the helper's one-liner at another base, `assist.releaseBaseUrl`
is the release directory itself, so take it from `latest.txt`; `--release-url` overrides it for one run, and unset uses
this version's mirror.

```sh
mao config set assist.releaseBaseUrl "$(curl -fsSL https://<your-base>/cli/latest.txt)"
mao assist --release-url https://<your-base>/cli/0.0.1
```

To stop publishing, unset the secrets and the variable: the next release skips the mirror step. Nothing in the repository
or the CLI requires the bucket, so it can go away once the repository is public.

## Layout

| Directory              | What lives there                                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/kernel`      | Operations, contributions, plans, generations, pins                                                                                                                               |
| `packages/runtime`     | Composition root: config, secrets, local / server / worker profiles                                                                                                               |
| `packages/transport`   | Authenticated WebSocket/HTTP transport and browser-safe client                                                                                                                    |
| `packages/sdk`         | TypeScript SDK, one more channel beside CLI/MCP/web/agent tools: `connectLocal()` in-process or `connect(url, { token })` remote, same typed client                               |
| `packages/plugin-host` | Hot plugin directories with versioned history and revert                                                                                                                          |
| `plugins/*`            | Every capability: storage, threads, runs, models, tools, agent loop, external agent runtimes, instructions, memory, JJ workspaces, observability, federation, fleet, prompt stash |
| `apps/cli`, `apps/web` | `mao` CLI and the web UI (Effect UI)                                                                                                                                              |
| `deploy/`              | Cloudflare Durable Object and VPS entries with Alchemy stacks                                                                                                                     |
| `acceptance/`          | One end-to-end test per first-milestone criterion                                                                                                                                 |

## Checks

`pnpm run check` (typecheck, lint, format, unit + system tests) and `pnpm run test:acceptance`. Every unit and system run
also ends with a leak check: a process still naming a test temporary home the run deleted fails it with the pid and a
recovery hint ([tooling/test-leaks](tooling/test-leaks/leaks.ts)), never a kill.

### CI

[CI](.github/workflows/ci.yml) runs checks and affected unit tests on code pushes to `main` and on pull requests. Docs-only diffs
(`docs/**`, `plans/**`, Markdown anywhere, or `.agents/**`) run formatting and documentation checks but no test jobs.
System tests run when their test files or fixtures change, acceptance when `acceptance/` changes, and Secret Service
when `plugins/secret-stores/` changes. Unit selection uses the previous push tip (the prior main commit on a one-commit
main push), or the base parent of a pull request's merge commit. A lockfile, dependency or test configuration change,
or a missing baseline, runs the full unit suite.

All suites run nightly at **02:37 UTC** on the default branch. To run all suites sooner, choose **Actions → ci → Run
workflow**, or put `[full-ci]` in the tip commit message of a push to `main`. New pushes cancel older pushes on the same
ref; a routine push does not cancel a nightly or manual run.

A full run used about **30 Linux runner minutes** (system 15.6, acceptance 5.5, unit 6.3, checks 1.5, Secret Service
1.5). Before runner setup and any billing-rounding differences, expect **about 1.5 minutes plus the change detection
job** for docs-only, and **up to 7.8 minutes plus change detection** on ordinary code pushes without heavy-suite
changes. The top of that range already includes unit setup and running the full unit suite. The estimates use GitHub runner
measurements, not measured Blacksmith performance.

#### Switch CI providers

CircleCI's free plan can run the same [ci.yml](.github/workflows/ci.yml) as its pipeline. The one word in
[.github/ci-provider](.github/ci-provider) picks the lane that runs a push: `auto` (Sengi, then GitHub-hosted, then
CircleCI, each while its free allowance lasts) or `sengi`, `github`, `circleci` to force one; the other provider skips
every job after `changes`. [plans/work/ci-providers.md](plans/work/ci-providers.md) has the token `auto` needs, the
CircleCI dashboard setup, the credits per run and what CircleCI does not honour.

#### Switch CI runners

1. In the [Blacksmith console](https://app.blacksmith.sh/), sign in with GitHub and install the Blacksmith GitHub App for
   the `astahmer` account. Choose **Only select repositories** and select `astahmer/maocode`. The [free allowance](https://www.blacksmith.sh/pricing)
   is 3,000 minutes per month on 2-vCPU Ubuntu x64, no credit card required. Do not enable paid add-ons for this setup.
2. In [maocode repository variables](https://github.com/astahmer/maocode/settings/variables/actions) (**Settings → Secrets
   and variables → Actions → Variables**), create `CI_RUNNER` with value `blacksmith-2vcpu-ubuntu-2404`. Use a variable,
   not a secret. This label applies to all jobs in `ci`, not the release workflow.
3. Dispatch `ci` and check that jobs start on Blacksmith. If a job queues indefinitely, verify the app can access
   `astahmer/maocode` and that the variable matches the runner label. Delete `CI_RUNNER` to return to `ubuntu-latest`.

For the Linux VPS fallback, run the [official-runner installer](deploy/ci-runner/install.sh) in **disposable Ubuntu
24.04 x86_64 guests**, not on the Linux host. The workload expects Ubuntu system libraries. Install Git, curl, Node.js
24/npm and Python 3 in each guest. Run the installer with `--help` to obtain the `gh api` command; run that command on a
trusted admin machine, then use `sudo bash deploy/ci-runner/install.sh --install` in the guest and paste the short-lived
token at the hidden prompt. The installer does not call `gh` or store the token. It runs the service as a dedicated user
without sudo and adds a `maocode-ci` label in addition to the standard `self-hosted` label.

Set `CI_RUNNER=self-hosted` only once enough guests are online in **Settings → Actions → Runners**. Each runner takes
exactly one job and deregisters: provision two guests for a docs-only run, three for checks plus unit, or six for a full
run. Re-create guests after use and before the next run. Do not use this fallback for untrusted PR code or on a network
with access to VPS services, private keys or other workloads. Never clone a guest after registration.

## Toolchain

pnpm 12, Node 24, TypeScript 7, Effect 4, oxlint + oxfmt, tsrs for type checking. Versions are pinned exactly.

## License

[MIT](LICENSE)
