# Rescue branches and unlanded workspaces — triage, 2026-12-05

Owner round 24, item 1: triage the 95 `rescue*` branches and the 16 workspaces whose history holds commits missing from main ([branch-cleanup-2026-12-05.md](branch-cleanup-2026-12-05.md), ASK lists). Useless, outdated or superseded → delete; valuable and small → port onto main; valuable and large → one row in [plans/31-deferred.md](../31-deferred.md).

## Method

1. For each branch, the commits `git cherry origin/main <tip>` marks `+` (patch not on main), read with `git show`.
2. Behaviour check on `main@origin` `be228c22`, not patch ids: does a file the branch added exist on main, and does main's code carry the distinctive symbol, text or test (`git grep`)? A lint or knip campaign counts as superseded: the findings it removed either went another way or are still counted by `tooling/lint-ratchet/caps.json` / `tooling/knip/caps.json`, and replaying 6-day-old refactors over moved code costs more than redoing them.
3. Restore a deleted branch: `git push origin <sha>:refs/heads/<name>`.

Verdicts: DELETE 93, PORT 1, BIG 1 (branches); workspaces DELETE 15, BIG 1.

## Branches

| Branch | Tip | Verdict | Evidence |
|---|---|---|---|
| `rescue-a1-commands-to-plugins` | `edbb47ed18908fcadf1766eeeb1949efd33134d1` | DELETE | the six moves are on main (`plugins/{portals,drafts,runs,checkpoints,triggers}/src/cli/*.ts`); its plan is superseded by the landed assembly (`apps/cli/src/contract-loaders.gen.ts`, `apps/cli/test/core-commands.test.ts`) |
| `rescue-zw3-zero-warnings` | `49a00c804b34ea5d6817fce1fc68a786b1f0de74` | DELETE | lint campaign on 6-day-old code; what is left is counted by `tooling/lint-ratchet/caps.json` |
| `rescue/cachyos/c-perf` | `ed0df0312480f98d731934c0824f8fdfea64350c` | DELETE | `packages/transport/src/stream-hub.ts` and the paged history (`apps/tui/test/messages-older.test.ts`) are on main |
| `rescue/cachyos/g1-os-sandbox` | `a251a63eadd49a50d188cc37ae4919ca1add2329` | DELETE | `plugins/tools-core/src/sandbox.ts` + tests on main |
| `rescue/cachyos/g16-cli-shortcuts` | `03aa6eb8e8274f5bbe316ad165c999b63ec828b4` | DELETE | `verification/evidence/cli-shortcuts/cli.txt` and the shortcut setting on main |
| `rescue/cachyos/g6-error-renderer` | `91542f748854fb31564d99f2f624c501db1926cc` | BIG | one plain-words error view for every surface is not on main (no `plain-error.ts`); newer copy in workspace `imp-g6-error-renderer`; row in plans/31 |
| `rescue/emi/c10-theme-accents` | `665936ec26a05350b408833d13da735f4a390871` | DELETE | themes Foldkit widgets; Foldkit is gone from the web app (Effect UI shell) |
| `rescue/emi/dogfood-a1-target` | `b3fa73bb7077d91ac0c4ae208b3bc291d55bf8f3` | DELETE | no-probe kinds count as signed in (`answersNoStatus`, `plugins/ai-accounts/src/subscription-route.ts`) and setup commands are derived (`derivedCommands`, `plugins/plugin-manager/src/onboarding.ts`) |
| `rescue/emi/dogfood-a2-target-h` | `d2273b3228ea9ede02986e7811d23b292ccf2ccc` | DELETE | starter keys named in `apps/tui/src/app/key-help.ts` |
| `rescue/emi/dogfood-a2x-target` | `1f248c60c0e01c0d9f9ba56a22cd192d18571480` | DELETE | live/posted tool call dedup in `apps/web/src/web/timeline.ts`; off-plugin groups answered by `offOwnerOf` (`apps/cli/src/cli.ts`) |
| `rescue/emi/dogfood-target-a2` | `14e6d51c2af9807b6e5b912b412e4fce8789b63c` | DELETE | `offPluginFailure` names the plugin; the turn journals its approval policy as progress (`plugins/agent-runtimes/src/turn.ts`) |
| `rescue/emi/dw31-close-a-screen-as-a-command` | `ee7a2e4aaba2555026a8e51cd28c7ecb0a515bf9` | DELETE | `tui.screen.close` on main |
| `rescue/emi/e-provision-1` | `2d2d668ef25667892986caacedb9dbc724b0e73f` | DELETE | `plugins/ai-accounts/src/provision*.ts` on main |
| `rescue/emi/e0-errors` | `826a61794b171338cf85ea99690c737765b3018a` | DELETE | plugin-host fails with `PluginLoadFailed` + hint; lint campaign otherwise |
| `rescue/emi/e0-knip-a` | `d9b3c06d512baff6e391d70f78758fdfce4597dd` | DELETE | knip campaign; remaining unused code is capped in `tooling/knip/caps.json` |
| `rescue/emi/e0-knip-b` | `861dbe11691f95898d1497d69587e425fbc5539f` | DELETE | knip campaign, superseded (caps) |
| `rescue/emi/e0-knip-c` | `2c77bc4cf748391a771128e45124b4bfa4395977` | DELETE | knip campaign, superseded (caps) |
| `rescue/emi/e0-knip-d` | `8e0f86477833eadfa0bc78018a43694590ca6a17` | DELETE | knip campaign, superseded (caps) |
| `rescue/emi/e0-params` | `2f7d24db08abe57197f6231ea8fc353946097068` | DELETE | lint campaign (`no-unknown-parameters` ratchet) |
| `rescue/emi/e0-params2` | `7ca4f887b6d29c93c49089e9774740c35001885c` | DELETE | lint campaign (`no-unknown-parameters` ratchet) |
| `rescue/emi/e0-ternary` | `873f5ec4330b608bc9334a3229f31ddfe3c26163` | DELETE | lint campaign, superseded by the ratchet |
| `rescue/emi/e0-typeof` | `12ace1559e12fc74d23eb288a5656f2b3eb6c679` | DELETE | lint campaign (`no-runtime-typeof` ratchet at 6) |
| `rescue/emi/e0-unknowns` | `4bb04623bb5bba951b4904bebbac0244bd2d3afb` | DELETE | lint campaign (`no-unknown-returns` ratchet at 1) |
| `rescue/emi/e0-widening` | `98d5c914caaca6bcf2b05b7c6de86023ea6280b8` | DELETE | lint campaign (`no-known-value-widening` ratchet) |
| `rescue/emi/e18-default-tui` | `b52b50160b78c055ff68160236f2829458bf49ac` | DELETE | `apps/cli/test/default-interface-pty.system.test.ts` on main |
| `rescue/emi/emi-a4b` | `ccda18a22a3d22a927e53e6486d4a5b82a8a4b18` | DELETE | Settings section/origin and plugin filters are URL state (`apps/web/src/web/url-state.ts`); board card in `plugins/backlog/src/ui/board.ts` |
| `rescue/emi/emi-watchtower` | `4b05400cc110052067211297f3685e72b4210a3d` | DELETE | per-source due check (`lastScanAt === null`) in `plugins/watchtower/src/weekly.ts` |
| `rescue/emi/fg-compositions` | `500c0359e7a107201641039ef25772bd8ab670af` | DELETE | `plugins/compositions/src/ui/*` + system test on main |
| `rescue/emi/fix-e2-self-improve-ceiling` | `6fffff0765beb9c7237ab5053b04bd3d6250b750` | DELETE | `dailyCeilingMicros` in `plugins/self-improve/src/settings.ts` |
| `rescue/emi/fix-f5-web-quality-session` | `c4ccb0509392f5cc83b56aa1bd97be01456788d1` | DELETE | `apps/web/test/settings-header.system.test.ts` and `?` binding on main; the session report is history |
| `rescue/emi/fix-g5-best-of-n` | `60ea8bf394a453cb6586c51980450ad474e48722` | DELETE | best-of-N landed (`packages/runtime/src/best-of-builtin.ts`) |
| `rescue/emi/fix-ga24-instructions-reasons` | `89a930fa1d61fb56305f67e7a998f3b09c434ea1` | DELETE | islands table loaded lazily (`pluginIslandLoaders`, `apps/web/src/web/shell/plugin-contributions.ts`) |
| `rescue/emi/fix-gf4-tui-fleet-landing` | `9b9d6d7f9d6b550f8416b76d6c143f4360cab213` | DELETE | `plugins/fleet/src/tui/fleet.ts` on main |
| `rescue/emi/fix-gh10-epoch-reaper` | `ba8d3e3df5121c872ddb02b0d97621f6ae38e145` | DELETE | `plugins/fleet/src/move-cleanup.ts` on main |
| `rescue/emi/fix-gk24-dogfood-mistral` | `a94a5867d3cc4210e2814f8c3db2d39e9e015918` | DELETE | quota reset/skip shown by the ai-accounts plugin UI (`plugins/ai-accounts/src/ui/status.ts`); the dogfood report is history |
| `rescue/emi/fix-gn15-tui-agents` | `3724d18288e4fcaf944afbf0f558cfe3aa1057f7` | DELETE | `plugins/agent-presets/src/tui/agents.ts` on main |
| `rescue/emi/fix-gn3-prompts` | `bf5fd1cdeb92bcc0019f0d27a9ac67fb03cbc14e` | DELETE | `plugins/prompt-stash/src/{tui,ui}/prompts.ts` on main |
| `rescue/emi/fix-gp16-question-verify` | `3d2c5db08ed07a329a7a850039ebd32d23de3691` | DELETE | `plugins/project-checks/test/after-turn-verify.test.ts` on main |
| `rescue/emi/fix-gq6-plan-steps` | `56bab7eacfbf4110d5d91f64427764da54698b12` | DELETE | `plugins/plans/src/step-runner.ts` on main |
| `rescue/emi/fix-gq7-plan-from-todos` | `af04ea5a5366dc82bf7533a311281738a8e0ee4e` | DELETE | `plans.fromTodos` in the generated tables |
| `rescue/emi/fix-gr27-dogfood-knip-memory` | `417789e6c8eae65760963624ccfc5cc821514250` | DELETE | dogfood report only; history |
| `rescue/emi/fix-gt12-team-privacy` | `ccc97cc51ec233df150538f822d70800d63d86cf` | DELETE | `plugins/team/test/privacy.test.ts` on main |
| `rescue/emi/fix-gw13-cli-render` | `833947f0effeba1edfb5f3a2ba34bbddbd2caf6d` | DELETE | `@maocode/cli-plugin/render` and presentation helpers used on main |
| `rescue/emi/fix-gw21-builtin-entries` | `ddc72f78879d1427137fa80e804630a793315bdf` | DELETE | `packages/runtime/src/builtin-entries.gen.ts` on main |
| `rescue/emi/fix-gw6-page-workspaces` | `ef1d74deabe50b29905234c0ce6ad270b699c345` | DELETE | `plugins/webmcp/src/cli/page.ts`, `plugins/workspace-jj/src/cli/workspaces.ts` on main |
| `rescue/emi/fix-gy21-knip-codemode` | `53261b8990f0cdde3141e89b6ebf5ffb937377b2` | DELETE | codemode has no knip cap on main (0) |
| `rescue/emi/fix-q2-cli` | `e38d0ce3a4a02e92fb3a1a26d930e9826bba5f97` | PORT | the hidden-screen slash notice and the verb-before-screen order are not on main; ported (the quality report and baselines are history) |
| `rescue/emi/gc22-x` | `dcb9fb3ca0f3add7ecd3f8ba9de8e7a4c80e5bde` | DELETE | config screens drawn with the CLI vocabulary (`plugins/config/src/cli/config.ts`) |
| `rescue/emi/gc23-x` | `adcbd7ccfa157fe7ec15f458fa8ab1bdb3c2a684` | DELETE | `presentation.keyValues/emptyState` in `apps/cli/src/commands/{lkg,upgrade,status}.ts` |
| `rescue/emi/gh2-runs-panel` | `27447566ae019a4a8700a1a38ad8fea6d46a30aa` | DELETE | `plugins/runs/src/ui/runs.ts` on main |
| `rescue/emi/gi10-tui-devices` | `fdc59460169aaa42fd8c9a2ae3bd0f73d8f7f401` | DELETE | `plugins/relay/src/tui/devices.ts` on main |
| `rescue/emi/gk1-whats-new` | `6209ed33152e630c92b9dccd08ad123136cb0eb2` | DELETE | `plugins/plugin-manager/src/whats-new.ts` on main |
| `rescue/emi/gl22-quality-panels` | `0b1e8c9f087d280f2adfb7e1a7babe58fb7b6b2a` | DELETE | phone tests for runs/processes panels on main |
| `rescue/emi/gm12-transport-pin` | `76838de76d515cdc03f26c10739132a0d919db37` | DELETE | request pins (`PinRef`) in `packages/transport/src/{protocol,server,client}.ts` |
| `rescue/emi/gm13-artifacts-pin` | `0330781fc3f777318b3cfddd790abd26a9b4e4e1` | DELETE | pinned dial (`pinnedHttp`, `nodeDns`) in `packages/runtime/src/artifacts-builtin.ts` |
| `rescue/emi/gp14-benches` | `15db7eb490a71ed5670c411f5cdf6b18821f8be5` | DELETE | claims measured by `plugins/codemode/bench/spawn.ts`, `plugins/runs/bench/records.ts` (plans/17 E2, RP1) |
| `rescue/emi/gp17-mail-read` | `10dfe8b1494ff3a11831d760105051c35394f785` | DELETE | `plugins/agent-mail/test/read-cross-process.test.ts` on main |
| `rescue/emi/gp19-old-worker` | `066cbf79efd37cb54afd713a25a7b01ad32471d7` | DELETE | `plugins/fleet/test/old-worker-stream.test.ts` on main |
| `rescue/emi/gq94-sqlite-aliases` | `b5cdd219d0392a23755423084f8d4cfa0fb0bb00` | DELETE | every import is `SqlitePlatform` on main; the aliases are gone |
| `rescue/emi/gu1-test-record` | `1d9d77326fbb892baffa7ccf722af395eed0ab77` | DELETE | `tooling/test-select/main.ts` on main |
| `rescue/emi/gu11-11-approval-sentence` | `2ab4c6c402bf42b0bf063fcaf2d3bbeff6940fed` | DELETE | `approvalSentence` in `plugins/agent-loop/src/turn.ts` |
| `rescue/emi/gu12-12-goals-empty-action` | `d0f82bb24851896b7e83e80315ad4ab8b382e0a8` | DELETE | `goals-empty` / New goal in `plugins/goals/src/ui/goals.ts` + test |
| `rescue/emi/gu21-trigger-steps` | `58453e12a7d518c5965ca15801a9c07c0d8120ea` | DELETE | `plugins/triggers/test/pipeline-retry.test.ts` on main |
| `rescue/emi/gu4-cache-audit` | `7404dfc80431522036573acaf68696790bbe5685` | DELETE | `tooling/cache/audit.ts` + test on main |
| `rescue/emi/gu9-9-phone-tab-overflow` | `ea5e7a3fa358508df977d72fb0cdf28d03cfae4e` | DELETE | `packages/docklayout/test/phone-switcher-overflow.test.ts` on main |
| `rescue/emi/gv48-web-proofs` | `55d9de1469468d77ef385f1c190bfae9ae7d63ff` | DELETE | polyfill covered by `apps/web/test/page-actions.system.test.ts` |
| `rescue/emi/gz20-knip-five` | `83da74665c1e58f93af5eb5b4364ef13f81280a1` | DELETE | knip campaign; those plugins have no cap left (0) |
| `rescue/emi/m4-mao` | `fc7dd03edf18b050916888c7bbda2edc930ef13b` | DELETE | `offOwnerOf` / `offPluginFailure` in `apps/cli/src/cli.ts` |
| `rescue/emi/p1-perf-cli-server` | `be0d9eaf19224e9cdc8e47d338a8eaba2a84fe9f` | DELETE | `plugins/events-bus/bench/append-breakdown.ts` on main |
| `rescue/emi/p6-cli-cold-start` | `768209cccd7993380bbde89b44cdd695ee23480f` | DELETE | `apps/cli/src/exposed/plugin-state.ts` on main |
| `rescue/emi/q35-mao` | `0a8e2d1c44e10c3c1a2fcfc12b1752fef91af67e` | DELETE | `apps/cli/src/commands/serve-restart.ts` on main |
| `rescue/emi/sw-forge-poc` | `310f7e6f844ab23638ebb3012ad731370584487e` | DELETE | `poc/forge-bench/*` on main |
| `rescue/emi/sw-o9-perf-wins` | `0478f3d6c40dbcffd5b95b3b7087a1a4f0236465` | DELETE | benches on main; the plan note is history |
| `rescue/emi/sw-reland-conflicts-b` | `201a2edb5f19c3b9c1220855d763a9e5152deafc` | DELETE | Models/MCP/improve/reviews moved into plugin islands (`plugins/{models,mcp,self-improve,reviews}/src/ui/*`); `renderRevision` in `plugins/webmcp/src/reads.ts` |
| `rescue/m1/d9-tui-ux-c` | `44367dc105dc9bcb0acc9707ebc8f71d9b457972` | DELETE | `apps/tui/src/app/{transcript-find,draft-history}.ts` on main |
| `rescue/m1/e11-tui-plugins-configure` | `46bd205837cc7703676d12821b837a818dee5385` | DELETE | plugins configure/revert screens on main |
| `rescue/m1/fg-parallel-activities` | `b07fcd94b533f372875c7ec50ed5634aa3be93a4` | DELETE | `plugins/runs/test/parallel-activities.test.ts` on main |
| `rescue/m1/fix-c4-tui-config-screen` | `3a1f392c75168ea93dc1c386afdd56bfd7787134` | DELETE | `plugins/config/src/tui/config.ts` on main |
| `rescue/m1/fix-e11-tui-plugins-configure` | `15f698e798b645bdaa8effeafc75af72b009b431` | DELETE | same as `rescue/m1/e11-tui-plugins-configure` |
| `rescue/m1/fix-gc12-x` | `7e463fb36f32fb3172201a284914722e5c81c1a5` | DELETE | `apps/cli/test/compositions-output.test.ts` on main |
| `rescue/m1/fix-go17-pnpm` | `8c93699ef7cd8e0d03322ce4ff9658e038867ff6` | DELETE | `statusLines` for `mao mcp add` and unresolved-secret report in `plugins/mcp/src/{cli/mcp,client}.ts` |
| `rescue/m1/fix-gv38-gh-recorded` | `59feb4f97b0339e9fdd9ff094a73a9fc5ee94de0` | DELETE | GitHub periodic checks registered in `verification/src/checks/index.ts` |
| `rescue/m1/gc17-x` | `2bce05d0956343d5fab48cf268f317429f78c5ae` | DELETE | thread screen drawn with `presentation.keyValues` (`plugins/threads/src/cli/threads.ts`) |
| `rescue/m1/gh17-webkit` | `1ce3499eca46d6f084078bc652a71be88ab4539c` | DELETE | `apps/web/test/webkit-composer.system.test.ts` on main |
| `rescue/m1/gj25-25-repl-first-use` | `a30a231f490e1e0ea909f6e0c95f9df4b881ef38` | DELETE | `apps/cli/bench/repl-first-operation.ts` on main |
| `rescue/m1/gn25-dogfood-policies` | `5025a9cf9fd8990aa0883380824cadeb6af880b9` | DELETE | `plugins/policies/src/ui/policies.ts` on main; the dogfood note is history |
| `rescue/m1/gn4-4-night-exposures` | `3e5975d8820269554332ca838db6bef4bb00306c` | DELETE | `plugins/mcp/test/night-exposures.test.ts` on main |
| `rescue/m1/gp22-scene-frame` | `32a44b18c18aed08be3a4984b4662805962af6a2` | DELETE | `capturePicture`/island box in `apps/web/test/scene-captures.ts` |
| `rescue/m1/gs15-tui-subagents` | `818efc24840e3e6ba571dc1c9263623618adc5e5` | DELETE | `plugins/delegation/src/tui/subagents.ts` on main |
| `rescue/m1/gt24-members-requests` | `01693ad323ddf3bdd154ead320ec096a6beb91d9` | DELETE | `plugins/{members,team}/src/requests.ts` on main |
| `rescue/m1/gu20-watchtower-runs` | `2cb5dc939fedea432b5eb49da7512bdbb1ca8450` | DELETE | `watchtower.runs` on main |
| `rescue/m1/next-10-shot-error` | `579545677f1943fd2b75a705a370ea86a97a0fb8` | DELETE | "never showed" failure in `verification/src/scratch/drive.ts` |
| `rescue/m1/p5-tui-startup` | `6b862cf34eb33762ebf5b80ff7d78380c1e1a0e9` | DELETE | `apps/tui/src/app/first-frame.ts` on main |
| `rescue/m1/zw4-zero-warnings` | `f054a7c95b59c4a0f8d35c107e98ef1780ee32b9` | DELETE | lint campaign (`no-conditional-empty-object-spread` ratchet) |
| `rescue/m1/zw6-zero-warnings` | `65cc6fa024677bf1cc942aac9030479ad7ad7aab` | DELETE | lint campaign, superseded by the ratchet |

## Workspaces

All 16 are clean (`jj status`: no changes), untouched for more than 2 hours and have no open process. Ten of their commits snapshotted a `node_modules` tree (15 000+ files): only the source paths were compared.

| Workspace | Unique commits | Verdict | Evidence |
|---|---|---|---|
| `ci-throttle-first` | `bc0cfa2bf4` | DELETE | the local action is gone and `tooling/ci-circleci/generate.ts` refuses `./` actions on main |
| `imp-d11-web-w4-settings` | `804e1e463d` | DELETE | Models and MCP sections are plugin islands (`plugins/models/src/ui/models.ts`, `plugins/mcp/src/ui/servers.ts`) |
| `imp-d3-deterministic-d` | `4625ad59d9` | DELETE | conflicted feature map regeneration in `verification/src/scratch/feature-map.ts` + `feature-map-fix.system.test.ts` |
| `imp-d5-self-improve-c3` | `c131ebe828` | DELETE | retro trigger and ceiling on main (`plugins/self-improve/src/retro-wake.ts`, `dailyCeilingMicros`) |
| `imp-d6-knip-c3c4` | `c4245955f3` | DELETE | knip caps, superseded |
| `imp-e11-tui-plugins-configure` | `44e624547f` | DELETE | plugins configure/revert screens on main |
| `imp-e13-ledger` | `7a6aedda3d` | DELETE | ledger reconcile of 2026-11-29: history |
| `imp-e3-webmcp-revision-names` | `f8d2bd35c4` | DELETE | `renderRevision` in `plugins/webmcp/src/reads.ts` |
| `imp-e9-web-improve-proposals` | `90967df277` | DELETE | `plugins/self-improve/src/ui/improve.ts` on main |
| `imp-g6-error-renderer` | `07f60135fe`, `7c54378a0a`, `8ea4a2bd01` | BIG | kept with `rescue/cachyos/g6-error-renderer` as the source of the plans/31 row |
| `imp-gh3-reviews-panel` | `0192ade594` | DELETE | `plugins/reviews/src/ui/pending.ts` on main |
| `imp-m1-a6-steps` | `9b6fce8788` | DELETE | `plugins/plans/src/step-runner.ts` on main |
| `imp-next-10-shot-error` | `7565f7a8e8`, `044dbb34db` | DELETE | "never showed" failure and `settledSelector` in `verification/src/scratch/drive.ts` |
| `imp-next-15-accounts-scenes` | `e3f0b0a4cb` | DELETE | drew the old `apps/web` Accounts island, now `plugins/ai-accounts/src/ui/*`; scene coverage belongs to round 24 item 3 (features without a screenshot) |
| `opus-a1` | `e54129919f` | DELETE | the cli-commands-to-plugins plan landed: 23 argued keeps in `apps/cli/src/commands`, `contract-loaders.gen.ts`, `core-commands.test.ts` |
| `p-forge-opus` | `44b6d067ee`, `1048ba7236` | DELETE | `poc/forge-bench` and its node-import exemption on main |

## Ported

1. `rescue/emi/fix-q2-cli` `b629b6a66b`: a TUI `/word` whose screen the server hides names the operation it lacks and `mao ops describe <id>` (`fix(tui): a slash word whose screen the server hides names what it lacks`, test in `apps/tui/test/input.test.ts`). Adapted: main splits `place` from `channel`, so only a `--url` server hides screens. Its second commit `e38d0ce3a4` (REPL verbs before screens) is not ported: on main `tr` already ranks `/tree` first (the `firstRows` assertion of `input.test.ts` passes).

## Deleted

1. 2026-12-05 ~10:50: 94 origin branches (93 DELETE, 1 PORT) with `git push --porcelain origin --force-with-lease=refs/heads/<name>:<sha> :refs/heads/<name>`: 94 `[deleted]`, 0 rejected. Names and SHAs are the Branches table above; restore with `git push origin <sha>:refs/heads/<name>`. `git ls-remote --heads origin 'rescue*'` → only `rescue/cachyos/g6-error-renderer` (BIG) remains.
2. 15 workspaces: `jj workspace forget <name>` (removes the git worktree), then `rm -rf` of the root after checking it resolves under `/Users/astahmer/dev/maocode-threads/agent-*`, `jj status` is clean and no file changed in the last 2 hours. Kept: `imp-g6-error-renderer` (BIG). Their commits stay in the repository's object store; the SHAs above restore them with `jj new <sha>`.

## Plans (round 24 item 2)

Owner: numbered plans may now have their links and mentions edited, so the plans kept only for those links go; a parked plan goes when its open chunk fits one [31-deferred](../31-deferred.md) row. Every mention (numbered plans, READMEs, code comments) now points at the successor named below or says "the retired … plan".

1. Deleted, kept only for a link (21): `adapters.v2026-11-27`, `agent-browser` (→ plugin README), `config-compose` (→ 09-decisions), `devlanes`, `inspiration-2026-11-30` (→ 15-inspiration), `effect-ui-module-v2`, `effect-ui-phase4` (→ 30-effect-ui), `forge-decision.v2026-11-29` (→ `poc/forge-bench`), `intqueue`, `invite-collab`, `team-space` (→ 04-federation-multiplayer), `lan-carrier.v2026-11-27`, `lazy-boot` (→ its bench README), `remote-edits` (→ agent-runtimes README), `replay.v2026-11-27`, `session-lifetime`, `spawn-cache.v2026-11-29`, `test-select` (→ `tooling/test-select`), `turns-survive-cli` (→ 05-execution-durability), `url-state`, `usage-charts`.
2. Kept, still holding an open decision: `ci-providers` (live CI switch, owner steps), `composition` (audit 2 builds on it), `os-sandbox` (macOS and Windows mechanisms `CANDIDATE`).
3. Deleted, parked (14): `adapters`, `cli-fast.v2026-11-27` (startup-2026-11-30 holds the measured orders), `cli-wrap-tools.v2026-11-27`, `devenv-tools`, `fleet-update.v2026-11-27`, `kv-batch.v2026-11-27`, `perf-web-2026-11-29`, `sandbox.v2026-11-27`, `share-drop`, `tui-ux.v2026-11-27` (open chunks → plans/31 "Retired working plans"); `discover.v2026-11-27`, `plugin-first-cli.v2026-11-27`, `self-improve.v2026-11-27` (landed: Discover F–H, the CLI assembled from the distribution, retro triggers in `retro-wake.ts`); `webmcp-research` (chunk 3 is `webmcp-bridges.md`). Roadmap rows 4, 5, 9 and 12 left `plans/work/README.md` as landed.
4. Kept, parked and still valid (6): `deterministic`, `hmr-everywhere.v2026-11-27`, `notifications.v2026-11-27`, `plugin-ui`, `startup-2026-11-30`, `ui-parity`.
5. Not edited (the lead owns it): `VISION.md` 10.15 still names `plans/work/turns-survive-cli.md` in plain text.
