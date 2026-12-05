# Remote branch and workspace cleanup — 2026-12-05

Owner-authorized cleanup of `origin` branches and stale jj workspaces, run by the branch-cleanup helper for the lead.

## Method

1. `jj git fetch`, then `git for-each-ref refs/remotes/origin` for name, tip and committer time.
2. LANDED: tip is an ancestor of `main@origin` (`git for-each-ref --merged origin/main`).
3. EQUIVALENT: `git cherry origin/main <tip>` marks every commit `-` (patch-id already on main) or the commit has no file changes; 5 branches whose commits were squashed on main count when `git merge-tree --write-tree origin/main <tip>` equals main's tree (merging adds nothing).
4. KEEP: `main`, `keep*`, `ci-green*`; tips in `::working_copies() ~ ::main@origin` (any workspace at scan time); committer time within 2 hours; any branch with unique commits.
5. ASK: `rescue*` with unique commits.
6. Restore any deleted branch: `git push origin <sha>:refs/heads/<name>` with the SHA listed below.

## Dry run

Total remote branches: 1733. LANDED 213, EQUIVALENT 1233, KEEP 192, ASK 95.

| Prefix | LANDED | EQUIVALENT | KEEP | ASK | Total |
|---|---:|---:|---:|---:|---:|
| `gq*` | 6 | 95 | 19 | 0 | 120 |
| `rescue` | 3 | 7 | 0 | 95 | 105 |
| `gn` | 5 | 84 | 9 | 0 | 98 |
| `r*` | 81 | 5 | 8 | 0 | 94 |
| `gp*` | 8 | 73 | 5 | 0 | 86 |
| `gk*` | 2 | 73 | 6 | 0 | 81 |
| `gg*` | 4 | 67 | 0 | 0 | 71 |
| `gf*` | 5 | 53 | 2 | 0 | 60 |
| `gc*` | 6 | 41 | 8 | 0 | 55 |
| `ge*` | 0 | 52 | 3 | 0 | 55 |
| `gm` | 4 | 32 | 16 | 0 | 52 |
| `gj*` | 0 | 50 | 1 | 0 | 51 |
| `gr*` | 2 | 42 | 6 | 0 | 50 |
| `gu` | 4 | 39 | 4 | 0 | 47 |
| `gw*` | 6 | 31 | 5 | 0 | 42 |
| `gh*` | 2 | 26 | 11 | 0 | 39 |
| `gt*` | 4 | 30 | 4 | 0 | 38 |
| `gv*` | 2 | 30 | 4 | 0 | 36 |
| `gd*` | 0 | 34 | 1 | 0 | 35 |
| `web*` | 18 | 17 | 0 | 0 | 35 |
| `ga*` | 1 | 30 | 1 | 0 | 32 |
| `gs*` | 3 | 27 | 1 | 0 | 31 |
| `dw*` | 0 | 28 | 2 | 0 | 30 |
| `go*` | 1 | 27 | 2 | 0 | 30 |
| `gl*` | 0 | 27 | 2 | 0 | 29 |
| `gy*` | 3 | 24 | 1 | 0 | 28 |
| `e*` | 1 | 23 | 2 | 0 | 26 |
| `land` | 8 | 14 | 3 | 0 | 25 |
| `gi*` | 3 | 12 | 5 | 0 | 20 |
| `gx*` | 0 | 15 | 5 | 0 | 20 |
| `gz*` | 4 | 16 | 0 | 0 | 20 |
| `gb*` | 0 | 13 | 4 | 0 | 17 |
| `next` | 0 | 13 | 3 | 0 | 16 |
| `fg*` | 2 | 12 | 0 | 0 | 14 |
| `d*` | 0 | 10 | 3 | 0 | 13 |
| `docs*` | 6 | 5 | 2 | 0 | 13 |
| `c*` | 0 | 6 | 6 | 0 | 12 |
| `dogfood*` | 1 | 6 | 4 | 0 | 11 |
| `tl*` | 4 | 6 | 1 | 0 | 11 |
| `fix*` | 1 | 5 | 2 | 0 | 8 |
| `p*` | 1 | 4 | 3 | 0 | 8 |
| `emi*` | 1 | 3 | 2 | 0 | 6 |
| `f*` | 1 | 4 | 1 | 0 | 6 |
| `sb*` | 2 | 4 | 0 | 0 | 6 |
| `ci*` | 2 | 2 | 1 | 0 | 5 |
| `main` | 2 | 2 | 1 | 0 | 5 |
| `g*` | 1 | 1 | 2 | 0 | 4 |
| `push*` | 0 | 0 | 4 | 0 | 4 |
| `sw*` | 1 | 3 | 0 | 0 | 4 |
| `loc*` | 0 | 0 | 3 | 0 | 3 |
| `qa*` | 1 | 2 | 0 | 0 | 3 |
| `a*` | 0 | 0 | 2 | 0 | 2 |
| `ci-green` | 0 | 0 | 2 | 0 | 2 |
| `m*` | 0 | 0 | 2 | 0 | 2 |
| `o*` | 0 | 2 | 0 | 0 | 2 |
| `opus*` | 0 | 2 | 0 | 0 | 2 |
| `perf*` | 0 | 0 | 2 | 0 | 2 |
| `zw*` | 0 | 2 | 0 | 0 | 2 |
| `browser*` | 0 | 0 | 1 | 0 | 1 |
| `cache*` | 0 | 1 | 0 | 0 | 1 |
| `forge*` | 0 | 0 | 1 | 0 | 1 |
| `lint*` | 0 | 0 | 1 | 0 | 1 |
| `q*` | 0 | 1 | 0 | 0 | 1 |
| `relay` | 1 | 0 | 0 | 0 | 1 |
| `ui*` | 0 | 0 | 1 | 0 | 1 |
| `watchtower*` | 0 | 0 | 1 | 0 | 1 |
| `wip*` | 0 | 0 | 1 | 0 | 1 |

## ASK: rescue branches with unique commits

| Branch | Tip | Unique |
|---|---|---|
| `rescue-a1-commands-to-plugins` | `edbb47ed18908fcadf1766eeeb1949efd33134d1` | 7 unique commits |
| `rescue-zw3-zero-warnings` | `49a00c804b34ea5d6817fce1fc68a786b1f0de74` | 6 unique commits |
| `rescue/cachyos/c-perf` | `ed0df0312480f98d731934c0824f8fdfea64350c` | 2 unique commits |
| `rescue/cachyos/g1-os-sandbox` | `a251a63eadd49a50d188cc37ae4919ca1add2329` | 2 unique commits |
| `rescue/cachyos/g16-cli-shortcuts` | `03aa6eb8e8274f5bbe316ad165c999b63ec828b4` | 1 unique commits |
| `rescue/cachyos/g6-error-renderer` | `91542f748854fb31564d99f2f624c501db1926cc` | 7 unique commits |
| `rescue/emi/c10-theme-accents` | `665936ec26a05350b408833d13da735f4a390871` | 1 unique commits |
| `rescue/emi/dogfood-a1-target` | `b3fa73bb7077d91ac0c4ae208b3bc291d55bf8f3` | 2 unique commits |
| `rescue/emi/dogfood-a2-target-h` | `d2273b3228ea9ede02986e7811d23b292ccf2ccc` | 1 unique commits |
| `rescue/emi/dogfood-a2x-target` | `1f248c60c0e01c0d9f9ba56a22cd192d18571480` | 2 unique commits |
| `rescue/emi/dogfood-target-a2` | `14e6d51c2af9807b6e5b912b412e4fce8789b63c` | 2 unique commits |
| `rescue/emi/dw31-close-a-screen-as-a-command` | `ee7a2e4aaba2555026a8e51cd28c7ecb0a515bf9` | 1 unique commits |
| `rescue/emi/e-provision-1` | `2d2d668ef25667892986caacedb9dbc724b0e73f` | 1 unique commits |
| `rescue/emi/e0-errors` | `826a61794b171338cf85ea99690c737765b3018a` | 2 unique commits |
| `rescue/emi/e0-knip-a` | `d9b3c06d512baff6e391d70f78758fdfce4597dd` | 9 unique commits |
| `rescue/emi/e0-knip-b` | `861dbe11691f95898d1497d69587e425fbc5539f` | 1 unique commits |
| `rescue/emi/e0-knip-c` | `2c77bc4cf748391a771128e45124b4bfa4395977` | 1 unique commits |
| `rescue/emi/e0-knip-d` | `8e0f86477833eadfa0bc78018a43694590ca6a17` | 14 unique commits |
| `rescue/emi/e0-params` | `2f7d24db08abe57197f6231ea8fc353946097068` | 1 unique commits |
| `rescue/emi/e0-params2` | `7ca4f887b6d29c93c49089e9774740c35001885c` | 18 unique commits |
| `rescue/emi/e0-ternary` | `873f5ec4330b608bc9334a3229f31ddfe3c26163` | 7 unique commits |
| `rescue/emi/e0-typeof` | `12ace1559e12fc74d23eb288a5656f2b3eb6c679` | 2 unique commits |
| `rescue/emi/e0-unknowns` | `4bb04623bb5bba951b4904bebbac0244bd2d3afb` | 2 unique commits |
| `rescue/emi/e0-widening` | `98d5c914caaca6bcf2b05b7c6de86023ea6280b8` | 2 unique commits |
| `rescue/emi/e18-default-tui` | `b52b50160b78c055ff68160236f2829458bf49ac` | 1 unique commits |
| `rescue/emi/emi-a4b` | `ccda18a22a3d22a927e53e6486d4a5b82a8a4b18` | 5 unique commits |
| `rescue/emi/emi-watchtower` | `4b05400cc110052067211297f3685e72b4210a3d` | 1 unique commits |
| `rescue/emi/fg-compositions` | `500c0359e7a107201641039ef25772bd8ab670af` | 1 unique commits |
| `rescue/emi/fix-e2-self-improve-ceiling` | `6fffff0765beb9c7237ab5053b04bd3d6250b750` | 1 unique commits |
| `rescue/emi/fix-f5-web-quality-session` | `c4ccb0509392f5cc83b56aa1bd97be01456788d1` | 4 unique commits |
| `rescue/emi/fix-g5-best-of-n` | `60ea8bf394a453cb6586c51980450ad474e48722` | 1 unique commits |
| `rescue/emi/fix-ga24-instructions-reasons` | `89a930fa1d61fb56305f67e7a998f3b09c434ea1` | 1 unique commits |
| `rescue/emi/fix-gf4-tui-fleet-landing` | `9b9d6d7f9d6b550f8416b76d6c143f4360cab213` | 2 unique commits |
| `rescue/emi/fix-gh10-epoch-reaper` | `ba8d3e3df5121c872ddb02b0d97621f6ae38e145` | 1 unique commits |
| `rescue/emi/fix-gk24-dogfood-mistral` | `a94a5867d3cc4210e2814f8c3db2d39e9e015918` | 1 unique commits |
| `rescue/emi/fix-gn15-tui-agents` | `3724d18288e4fcaf944afbf0f558cfe3aa1057f7` | 1 unique commits |
| `rescue/emi/fix-gn3-prompts` | `bf5fd1cdeb92bcc0019f0d27a9ac67fb03cbc14e` | 2 unique commits |
| `rescue/emi/fix-gp16-question-verify` | `3d2c5db08ed07a329a7a850039ebd32d23de3691` | 1 unique commits |
| `rescue/emi/fix-gq6-plan-steps` | `56bab7eacfbf4110d5d91f64427764da54698b12` | 2 unique commits |
| `rescue/emi/fix-gq7-plan-from-todos` | `af04ea5a5366dc82bf7533a311281738a8e0ee4e` | 1 unique commits |
| `rescue/emi/fix-gr27-dogfood-knip-memory` | `417789e6c8eae65760963624ccfc5cc821514250` | 1 unique commits |
| `rescue/emi/fix-gt12-team-privacy` | `ccc97cc51ec233df150538f822d70800d63d86cf` | 1 unique commits |
| `rescue/emi/fix-gw13-cli-render` | `833947f0effeba1edfb5f3a2ba34bbddbd2caf6d` | 3 unique commits |
| `rescue/emi/fix-gw21-builtin-entries` | `ddc72f78879d1427137fa80e804630a793315bdf` | 2 unique commits |
| `rescue/emi/fix-gw6-page-workspaces` | `ef1d74deabe50b29905234c0ce6ad270b699c345` | 3 unique commits |
| `rescue/emi/fix-gy21-knip-codemode` | `53261b8990f0cdde3141e89b6ebf5ffb937377b2` | 1 unique commits |
| `rescue/emi/fix-q2-cli` | `e38d0ce3a4a02e92fb3a1a26d930e9826bba5f97` | 4 unique commits |
| `rescue/emi/gc22-x` | `dcb9fb3ca0f3add7ecd3f8ba9de8e7a4c80e5bde` | 1 unique commits |
| `rescue/emi/gc23-x` | `adcbd7ccfa157fe7ec15f458fa8ab1bdb3c2a684` | 1 unique commits |
| `rescue/emi/gh2-runs-panel` | `27447566ae019a4a8700a1a38ad8fea6d46a30aa` | 1 unique commits |
| `rescue/emi/gi10-tui-devices` | `fdc59460169aaa42fd8c9a2ae3bd0f73d8f7f401` | 2 unique commits |
| `rescue/emi/gk1-whats-new` | `6209ed33152e630c92b9dccd08ad123136cb0eb2` | 1 unique commits |
| `rescue/emi/gl22-quality-panels` | `0b1e8c9f087d280f2adfb7e1a7babe58fb7b6b2a` | 2 unique commits |
| `rescue/emi/gm12-transport-pin` | `76838de76d515cdc03f26c10739132a0d919db37` | 4 unique commits |
| `rescue/emi/gm13-artifacts-pin` | `0330781fc3f777318b3cfddd790abd26a9b4e4e1` | 3 unique commits |
| `rescue/emi/gp14-benches` | `15db7eb490a71ed5670c411f5cdf6b18821f8be5` | 3 unique commits |
| `rescue/emi/gp17-mail-read` | `10dfe8b1494ff3a11831d760105051c35394f785` | 1 unique commits |
| `rescue/emi/gp19-old-worker` | `066cbf79efd37cb54afd713a25a7b01ad32471d7` | 1 unique commits |
| `rescue/emi/gq94-sqlite-aliases` | `b5cdd219d0392a23755423084f8d4cfa0fb0bb00` | 2 unique commits |
| `rescue/emi/gu1-test-record` | `1d9d77326fbb892baffa7ccf722af395eed0ab77` | 1 unique commits |
| `rescue/emi/gu11-11-approval-sentence` | `2ab4c6c402bf42b0bf063fcaf2d3bbeff6940fed` | 1 unique commits |
| `rescue/emi/gu12-12-goals-empty-action` | `d0f82bb24851896b7e83e80315ad4ab8b382e0a8` | 1 unique commits |
| `rescue/emi/gu21-trigger-steps` | `58453e12a7d518c5965ca15801a9c07c0d8120ea` | 3 unique commits |
| `rescue/emi/gu4-cache-audit` | `7404dfc80431522036573acaf68696790bbe5685` | 2 unique commits |
| `rescue/emi/gu9-9-phone-tab-overflow` | `ea5e7a3fa358508df977d72fb0cdf28d03cfae4e` | 3 unique commits |
| `rescue/emi/gv48-web-proofs` | `55d9de1469468d77ef385f1c190bfae9ae7d63ff` | 1 unique commits |
| `rescue/emi/gz20-knip-five` | `83da74665c1e58f93af5eb5b4364ef13f81280a1` | 5 unique commits |
| `rescue/emi/m4-mao` | `fc7dd03edf18b050916888c7bbda2edc930ef13b` | 1 unique commits |
| `rescue/emi/p1-perf-cli-server` | `be0d9eaf19224e9cdc8e47d338a8eaba2a84fe9f` | 1 unique commits |
| `rescue/emi/p6-cli-cold-start` | `768209cccd7993380bbde89b44cdd695ee23480f` | 1 unique commits |
| `rescue/emi/q35-mao` | `0a8e2d1c44e10c3c1a2fcfc12b1752fef91af67e` | 1 unique commits |
| `rescue/emi/sw-forge-poc` | `310f7e6f844ab23638ebb3012ad731370584487e` | 1 unique commits |
| `rescue/emi/sw-o9-perf-wins` | `0478f3d6c40dbcffd5b95b3b7087a1a4f0236465` | 1 unique commits |
| `rescue/emi/sw-reland-conflicts-b` | `201a2edb5f19c3b9c1220855d763a9e5152deafc` | 4 unique commits |
| `rescue/m1/d9-tui-ux-c` | `44367dc105dc9bcb0acc9707ebc8f71d9b457972` | 2 unique commits |
| `rescue/m1/e11-tui-plugins-configure` | `46bd205837cc7703676d12821b837a818dee5385` | 1 unique commits |
| `rescue/m1/fg-parallel-activities` | `b07fcd94b533f372875c7ec50ed5634aa3be93a4` | 1 unique commits |
| `rescue/m1/fix-c4-tui-config-screen` | `3a1f392c75168ea93dc1c386afdd56bfd7787134` | 1 unique commits |
| `rescue/m1/fix-e11-tui-plugins-configure` | `15f698e798b645bdaa8effeafc75af72b009b431` | 1 unique commits |
| `rescue/m1/fix-gc12-x` | `7e463fb36f32fb3172201a284914722e5c81c1a5` | 1 unique commits |
| `rescue/m1/fix-go17-pnpm` | `8c93699ef7cd8e0d03322ce4ff9658e038867ff6` | 2 unique commits |
| `rescue/m1/fix-gv38-gh-recorded` | `59feb4f97b0339e9fdd9ff094a73a9fc5ee94de0` | 1 unique commits |
| `rescue/m1/gc17-x` | `2bce05d0956343d5fab48cf268f317429f78c5ae` | 1 unique commits |
| `rescue/m1/gh17-webkit` | `1ce3499eca46d6f084078bc652a71be88ab4539c` | 1 unique commits |
| `rescue/m1/gj25-25-repl-first-use` | `a30a231f490e1e0ea909f6e0c95f9df4b881ef38` | 1 unique commits |
| `rescue/m1/gn25-dogfood-policies` | `5025a9cf9fd8990aa0883380824cadeb6af880b9` | 2 unique commits |
| `rescue/m1/gn4-4-night-exposures` | `3e5975d8820269554332ca838db6bef4bb00306c` | 1 unique commits |
| `rescue/m1/gp22-scene-frame` | `32a44b18c18aed08be3a4984b4662805962af6a2` | 3 unique commits |
| `rescue/m1/gs15-tui-subagents` | `818efc24840e3e6ba571dc1c9263623618adc5e5` | 2 unique commits |
| `rescue/m1/gt24-members-requests` | `01693ad323ddf3bdd154ead320ec096a6beb91d9` | 3 unique commits |
| `rescue/m1/gu20-watchtower-runs` | `2cb5dc939fedea432b5eb49da7512bdbb1ca8450` | 1 unique commits |
| `rescue/m1/next-10-shot-error` | `579545677f1943fd2b75a705a370ea86a97a0fb8` | 1 unique commits |
| `rescue/m1/p5-tui-startup` | `6b862cf34eb33762ebf5b80ff7d78380c1e1a0e9` | 1 unique commits |
| `rescue/m1/zw4-zero-warnings` | `f054a7c95b59c4a0f8d35c107e98ef1780ee32b9` | 5 unique commits |
| `rescue/m1/zw6-zero-warnings` | `65cc6fa024677bf1cc942aac9030479ad7ad7aab` | 5 unique commits |

## KEEP

| Branch | Tip | Reason |
|---|---|---|
| `a1-thin-fix` | `f63e0ac16242` | 1 unique commits |
| `a3-ui-control` | `5b19bb3036c2` | 1 unique commits |
| `browser/spike` | `8985fb8823d9` | 2 unique commits |
| `c12-goal-redrive-cap` | `97b7c26dbd23` | 1 unique commits |
| `c2-palette-refusal` | `18d89d571919` | 1 unique commits |
| `c4-tui-config-screen` | `104d551b3b8a` | 1 unique commits |
| `c7-remote-edits` | `e8aaf48e95bd` | 1 unique commits |
| `c8-wake-manager` | `40c584a9a0fb` | 1 unique commits |
| `c9-self-revoke` | `025ad62a9736` | 1 unique commits |
| `ci-circleci-inline-deps` | `bc0cfa2bf483` | held by live workspace |
| `ci-green` | `d923e51cd61e` | protected name |
| `ci-green-878` | `80f16abb7d06` | protected name |
| `d12-o4-plugin-ui-b` | `a361a071b49e` | 1 unique commits |
| `d2-session-lifetime` | `dd62d0c99f17` | 1 unique commits |
| `d7-webmcp-2` | `4bfcf54957a0` | 1 unique commits |
| `docs-cutover-2-writer` | `1be9d046b439` | held by live workspace |
| `docs-golden-rules` | `caafbee10e31` | held by live workspace |
| `dogfood-mao-fleet` | `21dac3b6d4dd` | held by live workspace |
| `dogfood-mao-fleet-2` | `9800a80578d3` | 1 unique commits |
| `dogfood-mao-fleet-3` | `8881e224abc1` | held by live workspace |
| `dogfood/cli-aliases` | `ef6784477d56` | 1 unique commits |
| `dw27-plans-rows` | `97123a158819` | 1 unique commits |
| `dw7-archived-toggle-as-a-command` | `bdb7f73008b7` | 1 unique commits |
| `e4-goal-complete-tui` | `71d6074927b9` | 1 unique commits |
| `e9-web-improve-proposals` | `23de39246cc3` | 1 unique commits |
| `emi-a1-thin` | `c1d15827749c` | 1 unique commits |
| `emi-g3-turns` | `93073dd90771` | 2 unique commits |
| `f5-web-quality-session` | `841028fea26e` | 1 unique commits |
| `fix-main-unit-green` | `bb4eaaea1854` | held by live workspace |
| `fix-tui-keys-mouse` | `53c4273d7e75` | held by live workspace |
| `forge/f1-f5` | `d02c8d863dfa` | 2 unique commits |
| `g16-cli-shortcuts` | `9e51c8da5ba1` | 1 unique commits |
| `g5-best-of-n` | `895c3040415f` | 2 unique commits |
| `ga2-git` | `f07d60e15256` | 2 unique commits |
| `gb14-capacity-grants` | `975c01cad188` | 1 unique commits |
| `gb21-default-interface` | `2b555e54fca3` | 1 unique commits |
| `gb28-dogfood-policies-bench` | `8fdda6f14652` | 2 unique commits |
| `gb29-dogfood-backlog-cli` | `8669af3125c4` | 1 unique commits |
| `gc13-x` | `644132d8ddca` | 1 unique commits |
| `gc14-x` | `20cb3397ed37` | 1 unique commits |
| `gc2-carry-redact` | `c4e5c940fadd` | 1 unique commits |
| `gc28-stale-docs` | `f3d154764488` | held by live workspace |
| `gc3-drop-peer-outbox` | `c7b8bba9af4d` | held by live workspace |
| `gc5-remote-quota-refresh` | `5cb78e669c1a` | held by live workspace |
| `gc8-x` | `a1e9f2951ba8` | 1 unique commits |
| `gc9-serve-safe` | `41aa347c9fb0` | held by live workspace |
| `gd11-git` | `7ca40515a53e` | 3 unique commits |
| `ge2-git` | `1d7d10d34d4e` | 1 unique commits |
| `ge8-34-web-tagged-errors` | `175dc97e8067` | 2 unique commits |
| `ge8-git` | `42a90c1d2648` | 2 unique commits |
| `gf4-git` | `12dabfa9e59d` | 1 unique commits |
| `gf4-tui-fleet-landing` | `508da5109b72` | 2 unique commits |
| `gh1-1-backup-preview-target` | `1bdf2bbbd6ac` | held by live workspace |
| `gh10-10-skills-history-race` | `55fab287c163` | held by live workspace |
| `gh2-2-past-session-detail` | `858b17bfc58d` | held by live workspace |
| `gh2-runs-panel` | `d8a1e5d1651b` | 1 unique commits |
| `gh3-3-checkpoint-diff-race` | `01b77fd8ef6a` | held by live workspace |
| `gh4-4-signed-out-row` | `37b99ef79144` | held by live workspace |
| `gh5-5-checkpoint-diff-hints` | `c62697f2dd5d` | held by live workspace |
| `gh6-6-panel-link-precedence` | `ed0880fe375a` | held by live workspace |
| `gh6-run-checkpoint` | `e6609efd0e2a` | 2 unique commits |
| `gh7-7-delete-layout-fallback` | `d1412f5fe6c5` | held by live workspace |
| `gh8-drain-move` | `9a0487f4f3d4` | 1 unique commits |
| `gi14-keep-awake-chip` | `4a45258d738e` | 1 unique commits |
| `gi2-packs-panel` | `6b9438666f10` | 1 unique commits |
| `gi6-tui-memory` | `79c0af826716` | 1 unique commits |
| `gi7-tui-skills` | `6d708e98b583` | 1 unique commits |
| `gi9-tui-federation` | `9f5f428032df` | 1 unique commits |
| `gj9-tui-mail` | `864e2810e514` | 1 unique commits |
| `gk10-tui-harnesses` | `bd14f0fb6506` | 1 unique commits |
| `gk22-quality-mobile` | `de351ef44913` | 1 unique commits |
| `gk3-13-presence-derived-lease` | `550239b237fb` | held by live workspace |
| `gk3-14-team-tui-sections` | `901e369249fa` | held by live workspace |
| `gk3-15-notice-clip-code-points` | `17f21c8a9c7e` | held by live workspace |
| `gk3-30-custom-provider-models` | `8fcb3210a9e4` | held by live workspace |
| `gl14-5-vibe-unreported-quota` | `759d1644e8e7` | held by live workspace |
| `gl22-quality-panels` | `44761946ddf3` | 1 unique commits |
| `gm11-lsp-lifecycle` | `387ce68a1736` | 3 unique commits |
| `gm12-1-worker-admission` | `2ea40463007a` | held by live workspace |
| `gm12-13-worker-home-lease` | `8caba3f5f15f` | held by live workspace |
| `gm12-18-provider-recovery-backoff` | `2cbc523c2540` | held by live workspace |
| `gm12-20-parked-repair-handoff` | `3e36c62e0424` | held by live workspace |
| `gm12-8-ci-dispatch-fence` | `32b753c871fb` | held by live workspace |
| `gm13-git` | `8caba3f5f15f` | held by live workspace |
| `gm15-toolchain-floor` | `80a63c05f486` | 1 unique commits |
| `gm18-git` | `2cbc523c2540` | held by live workspace |
| `gm18-kernel-bench` | `161f26a2ec79` | 1 unique commits |
| `gm20-git` | `3e36c62e0424` | held by live workspace |
| `gm22-imports-trust` | `a42af727a687` | 4 unique commits |
| `gm3-11-select-threads-icon` | `2060607f12ea` | held by live workspace |
| `gm7-fleet-maintenance` | `7a89b01f29e5` | 4 unique commits |
| `gm8-update-kinds` | `66db4d79d54b` | 4 unique commits |
| `gm9-test-history` | `0b4945a04e06` | 1 unique commits |
| `gn11-11-first-frame-target` | `25cd7b6dff21` | 1 unique commits |
| `gn13-tui-drops` | `a214cb499e59` | 1 unique commits |
| `gn18-tui-prompt-history` | `b5e07a3cd168` | 1 unique commits |
| `gn23-quality-mobile` | `eddc196d9015` | 1 unique commits |
| `gn3-git` | `35caba1394f5` | 1 unique commits |
| `gn4-11-real-tool-command-hints` | `0d5d06d69f47` | held by live workspace |
| `gn4-9-discover-ships-catalog` | `fcb008b4cc7b` | held by live workspace |
| `gn4-pools-panel` | `67b903d10a3a` | 1 unique commits |
| `gn6-problems-panel` | `f21fc9638c95` | 1 unique commits |
| `go1-interactive-pre-dispatch` | `4beb791015f2` | 3 unique commits |
| `go3-exposed-loader` | `7adc3941375d` | 1 unique commits |
| `gp24-tui-references` | `a90fd8da2bbb` | 2 unique commits |
| `gp28-dogfood-review` | `087d173d1255` | 1 unique commits |
| `gp50-git` | `649ca390603a` | 1 unique commits |
| `gp51-git` | `f03461ab9f35` | 1 unique commits |
| `gp54-git` | `240dec17f1ce` | 1 unique commits |
| `gq10-catalog-fallback` | `9597de97c20f` | held by live workspace |
| `gq13-25-fleet-disk-reading-order` | `963890758c3f` | held by live workspace |
| `gq18-harness-install` | `72a470163d16` | 1 unique commits |
| `gq2-print-chat` | `8146f9cf751e` | 1 unique commits |
| `gq21-webmcp-strip-commands` | `a83e03418f66` | held by live workspace |
| `gq22-cli-output-claims` | `1bdfca1213c6` | held by live workspace |
| `gq23-adopt-logins` | `b081011a8418` | held by live workspace |
| `gq24-per-thread-files` | `b27ac5232bb6` | held by live workspace |
| `gq25-doctor-bundle` | `4c8a685c62e2` | held by live workspace |
| `gq26-team-federation` | `f5e20d456f9b` | held by live workspace |
| `gq41-9-phone-tab-overflow` | `268351c0949c` | 1 unique commits |
| `gq42-9-phone-tab-overflow-commands` | `bfc04d45ff6f` | held by live workspace |
| `gq43-12-goals-empty-action` | `9ede4badc776` | held by live workspace |
| `gq44-12-memory-search-result` | `4d313789ee9c` | held by live workspace |
| `gq45-13-pinned-plan-retry` | `d6523582de89` | held by live workspace |
| `gq78-23-checks-required-now` | `0d0ed8821a2a` | held by live workspace |
| `gq8-chat-bridge` | `fd0405be3239` | held by live workspace |
| `gq9-check-jq` | `deee534184e6` | held by live workspace |
| `gq9-queue-flake-advice` | `556f8d03629c` | 1 unique commits |
| `gr1-rescued-moves` | `5e1f0b697914` | 3 unique commits |
| `gr2-federation-page` | `67cc1be7c8e3` | 3 unique commits |
| `gr26-knip-events-bus` | `97e092b02521` | 1 unique commits |
| `gr3-servers` | `c7b53a3516d2` | held by live workspace |
| `gr4-contracts-builtins` | `bcf43abce2da` | held by live workspace |
| `gr8-git` | `8e24d2d686a0` | 3 unique commits |
| `gs14-tui-problems` | `b63c02d2d1b6` | 2 unique commits |
| `gt10-ask-to-steer` | `792397082367` | 1 unique commits |
| `gt13-team-revoke` | `699f0d094dc5` | 1 unique commits |
| `gt25-share-until` | `408c58d17dce` | 1 unique commits |
| `gt8-ask-to-join` | `50847b7b5539` | 1 unique commits |
| `gu16-auto-land` | `6bf44d2c648d` | 3 unique commits |
| `gu22-trigger-vcs` | `1f8d401889f6` | 3 unique commits |
| `gu28-dogfood-path-hint` | `50d6f8a5482f` | 1 unique commits |
| `gu29-dogfood-scheduler-bench` | `26ce5bfe10f3` | 1 unique commits |
| `gv19-tui-handoff` | `825fb638b46a` | 1 unique commits |
| `gv21-find-folded` | `c4cab33e0e42` | 1 unique commits |
| `gv23-tui-scenes` | `5ca89df71f29` | 2 unique commits |
| `gv47-shell-guards` | `6336b9536983` | held by live workspace |
| `gw1-rescued-streams` | `2ef57fdb4a46` | 2 unique commits |
| `gw21-builtin-entries` | `758b2c13af50` | 2 unique commits |
| `gw4-drop` | `1b50f7e98c98` | 1 unique commits |
| `gw7-pnpm` | `2460fb587822` | 1 unique commits |
| `gw8-cli-kernel` | `728981d2cff5` | 1 unique commits |
| `gx11-approval-mode` | `085da182028b` | 3 unique commits |
| `gx13-accounts-quota` | `5efdf6192f76` | 4 unique commits |
| `gx14-harness-plan` | `6d329f037169` | 1 unique commits |
| `gx22-elsewhere-phone` | `5d1d8997892f` | 4 unique commits |
| `gx26-dogfood-json` | `4696ea0e5139` | 1 unique commits |
| `gy22-knip-assist` | `a9ed75b41f23` | 1 unique commits |
| `land-ga8-git` | `683f724e8568` | 2 unique commits |
| `landfix/dw29-duplicates` | `b857aba8db6e` | 3 unique commits |
| `landfix/dw7-archived-toggle` | `0a04a454e7a4` | 1 unique commits |
| `lint/zero-warnings` | `22ad9722d6cd` | 67 unique commits |
| `loc-gm13` | `8caba3f5f15f` | held by live workspace |
| `loc-gm18` | `2cbc523c2540` | held by live workspace |
| `loc-gm20` | `3e36c62e0424` | held by live workspace |
| `m1-a6-steps` | `b10d399a472a` | 1 unique commits |
| `m1-o33-hmr` | `1a25a04212e1` | 2 unique commits |
| `main` | `4610cde9b79b` | protected name |
| `next-01-vibe-route` | `80a94dfc23ba` | 1 unique commits |
| `next-07-starter-keys` | `e9abfd4c6e8c` | 1 unique commits |
| `next-15-accounts-scenes` | `5989e7d2f55b` | 1 unique commits |
| `p2-perf-web-tui` | `6ba762e8eb24` | 2 unique commits |
| `p3-devenv-tools` | `adb080c3a3f6` | 1 unique commits |
| `p5-tui-startup` | `9f60f30bdd11` | 1 unique commits |
| `perf/audit-1` | `6c679028db2c` | 3 unique commits |
| `perf/schema-jit` | `b446dec79a10` | 1 unique commits |
| `push-kzlvmpkmotwx` | `59916b472121` | 1 unique commits |
| `push-nlzplrpwmmuy` | `39564002ff3f` | 1 unique commits |
| `push-nvkmwwpzvpmy` | `e9441fd1b248` | held by live workspace |
| `push-xrourqlksvnt` | `43e55af57dac` | 2 unique commits |
| `r12-m8` | `ca2de015ac6a` | 1 unique commits |
| `r12-m8b` | `565d070ef7af` | 1 unique commits |
| `r16-a` | `d58ab8700098` | 8 unique commits |
| `r16-rm` | `b5aff2c31122` | 1 unique commits |
| `r22-cfg` | `be80aa268593` | updated <2h |
| `r22-int` | `0cf64fcb0f00` | updated <2h |
| `r23-int` | `4610cde9b79b` | updated <2h |
| `r6-w0` | `21b594c8d9e0` | 2 unique commits |
| `tl-l3-children` | `8f5270647502` | 1 unique commits |
| `ui-control/c1` | `5f6c402fff0b` | 1 unique commits |
| `watchtower-reliability-drift` | `d33956871146` | 1 unique commits |
| `wip-gr5-cli-deps` | `c440e14a0a91` | held by live workspace |

## To delete (LANDED and EQUIVALENT)

Format: `name sha verdict`.

```text
c1-egress-bind e89d13abe514a0ba0078c8cac75facc12bd5149c EQUIVALENT
c10-theme-accents 888baffe1c61cd5bfa7d8063dad2fa967fda2930 EQUIVALENT
c11-tool-failure-summary d1b4d180fce09231ab16e539526777195b553bfc EQUIVALENT
c3-tui-goal-controls 44e15cce8dfbd3e18531afabc11a159e7ae96ec9 EQUIVALENT
c5-thread-restore 393c5ab7a431ec1774e674cf9b315a7d6b60a774 EQUIVALENT
c6-periodic-smoke 0d2d58cbe829cfccf5881c5cce0e84f9e60cc69d EQUIVALENT
cache/v1 a73e73336cef34babbcdcd614ca3e32fac0fed44 EQUIVALENT
ci-throttle 32a98b554a61ec9ef62dc180d838d659a19f1932 EQUIVALENT
ci-throttle-api 93132fee2478e2ba70c312268816aa17b550d551 EQUIVALENT
ci-throttle-first c6a44ec3fb9a0f6d5cde27213be7e2ef0178ed84 LANDED
ci-throttle-min-one 39902eb38bcfe7a39bcf1588ce01dc230673af6f LANDED
d1-spaces-c3c5c7 a2081478f7bc957aadeb498486ac629262e0bb52 EQUIVALENT
d10-fleet-update-d 9f72936c26c3efc2f18835ba22574f8a136249bf EQUIVALENT
d11-web-w4-settings 8c65de95e218b4be7ca073ce70c177e4eef4675b EQUIVALENT
d13-merge-queue-d feee7994424015e8db16fc0f75b46bd560a77d78 EQUIVALENT
d3-deterministic-d 7cfbd04e1bb1e608109eaa547f5bcc36360756e5 EQUIVALENT
d4-sandbox-scenes 96e097a19d42b02899a296cbef9207590a8a5255 EQUIVALENT
d5-self-improve-c3 53aa792f0c723463bd827097d507dd911ca9313b EQUIVALENT
d6-knip-c3c4 78ed343309e909d1eb6733a5a5ab112c3f59b8b2 EQUIVALENT
d8-ignored-carry b4c3fb0b28ac7e3a353ab97a2fefb6cfcef3afae EQUIVALENT
d9-tui-ux-c 387bfbd8a3e51bab44328d246f031dd381ba39b6 EQUIVALENT
docs-cf-receipt 7131d6a190121b6eb441e51ddfceb00a5921cf9c EQUIVALENT
docs-core-before-ui f210997d0ac86ffd6a1da9938c62466c806a63da EQUIVALENT
docs-cutover-1 ed5289e1e995e9154fc6d178c13bff484fb93319 EQUIVALENT
docs-cutover-1-followup f31c60d61759bceeb49edb63a7313ed4b8f7df19 LANDED
docs-cutover-1-l5 d389a01ba93ae4a2946451e57c67ec450a2e6aaa EQUIVALENT
docs-cutover-2 73b43554df1b36a722553578998775bc085eddd5 LANDED
docs-effect-audit 8d728f5c65590965891c071f3d399f440282c0ee LANDED
docs-fleet-accounts 81ce52b3ec50ea8975fd71385d778e2d6f7777d0 LANDED
docs-fleet-priorities 8fa00f7624fed23f2d42da8ad277212b798ddbaa EQUIVALENT
docs-model-tiers be64efb1ad6d89fffd5d4d84e48dcd2cb6e80ce5 LANDED
docs-ui-review-scope 521858291319947913393e20e77946c2492626e7 LANDED
dogfood-e12 d85d2c4f8d5487d29b7201acb375f91564cffbae EQUIVALENT
dogfood-e13 f97641618e4b92dab51f9c028996514a4d18e908 EQUIVALENT
dogfood-e14 c263876bdadc0e1a1daaee55cb38303a224e971c EQUIVALENT
dogfood-e14-target c263876bdadc0e1a1daaee55cb38303a224e971c EQUIVALENT
dogfood-e5 826927676b7febc3f236c868ae4bb178651097e7 LANDED
dogfood-e6 9d34ae133a33c0ea9346f8be96b243288fa6e437 EQUIVALENT
dogfood-e7 b57a73dff152cd73bdf4ef55062230fbf2b0b72a EQUIVALENT
dw1-pr-operations-on-every-chann 20208d0b97193b4c2324faa40303199c898aa062 EQUIVALENT
dw10-agent-browser-reply-desync 0dfb0ad081e1cdea948d213ca72939ce610a3ac6 EQUIVALENT
dw11-failure-groups-by-tool-name bf088cd35f5ee063b95fe7c0086770ed1ae4de54 EQUIVALENT
dw12-side-chat-past-200-messages 28cfb185075858ebdc20a3e567817defe019dc29 EQUIVALENT
dw13-mao-chat-follow-race 7d37d421c2e18df33d201f630c6da8d210ba520f EQUIVALENT
dw14-secret-deny-list 6b67fd9b80e54184f85887bc614e11f4c36ce8bb EQUIVALENT
dw15-storage-claim 7b49d6f3fb7a66e59d61e18e5e557410e2edd70b EQUIVALENT
dw16-tui-controller-parity 60eb4e44a0552b69a7670b9765c730348eec50b1 EQUIVALENT
dw17-sidebar-controls-on-a-phone a2c95923357a02d9d0e95edc2cf5e5400dec4761 EQUIVALENT
dw18-triggers-false-empty 06a17db388849ef88ede5ecfb7c88878b6a6f024 EQUIVALENT
dw19-scene-tests-mount-the-island d66d40fdd92e9d6bbc50aff376911cf379cfdfd3 EQUIVALENT
dw2-cache-operations-exposed 137b0f6c24752ee94114f7c64fde312a1cf54b6c EQUIVALENT
dw20-stable-lineage-position 5366aae9559c3a5e51eb89e1742194dd2b5fdd75 EQUIVALENT
dw21-clishortcuts-schema 2aa5fcd6f8b03619f45d8ffd40c34f521aaa50d3 EQUIVALENT
dw22-mp4-sniff 548a33cd29f1f4a9ababbae4fd0ca03472b98fc9 EQUIVALENT
dw23-tui-archived-page-and-goal-w d245592d616b1723dcf6503fc1872e5857679a3d EQUIVALENT
dw24-best-of-discard-and-abort e61d0a49fc26635ea3574591ffa8bd2e9322b08a EQUIVALENT
dw25-lint-changed a231d600b9e9366f266819ef095f197df28eb0d0 EQUIVALENT
dw26-vision-numbering 9ac8b8ce11a4c6ded4c81a9d49cbc44870e8bc3d EQUIVALENT
dw28-spaces-search-ranking c32c21bcc17337ba6029431635d63fa3256a1963 EQUIVALENT
dw29-duplicates 7626782f5772e3ecc49dd4e9b772194e190585f9 EQUIVALENT
dw3-phone-scene-captures a61075220dcf64c472a16438122897c3873ec852 EQUIVALENT
dw30-hints-and-tautological-tests 185b7139df87005071c054c27ad44ffad645848a EQUIVALENT
dw31-close-a-screen-as-a-command d8e7022335dd035e96457139934b19ad899415b9 EQUIVALENT
dw32-cache-owner-token-fallback 76e273c6dc6983c53fbab5222407612266dcd186 EQUIVALENT
dw5-preset-cache-staleness 3621129d5d0ad85a29e545ac4874f6bdb41ebf7b EQUIVALENT
dw8-sandbox-proof 63bb0e95bd77757aaad52a07a9ed79b0f7e7418e EQUIVALENT
dw9-schema-jit-proof f138721e7a3f9acab4cf843646e4cece4d840e42 EQUIVALENT
e1-web-fetch-pin 8873170f3b14f3987ffe875eddc10a7844cd0836 EQUIVALENT
e10-profiles-island 240ede0d5575b2516e31bf69eda6a06c51ee0487 EQUIVALENT
e10-tui-accounts e0e24040b5881927ff954663dd6643e6200b0e00 EQUIVALENT
e11-eui-docs 1823add6496af043fd4f504a447d1003dad4bb3a EQUIVALENT
e11-tui-plugins-configure 5ce2564d81720c2572a4f00d1177219232c50b44 EQUIVALENT
e12-backlog-cli e24ca35b63f21d9191896a3dcb0b942a3952dfb3 EQUIVALENT
e13-ledger 354179ea2539435692f557896c5e4eb3b7a6e04d EQUIVALENT
e14-question-nav 89842d14cefed996e833036a2747b4f7cae1ccf5 EQUIVALENT
e15-watch-xproc f6ab9e5555f5e3658e9ff26c0e5de61186455a2a EQUIVALENT
e16-onboarding-offer 88ee1671d5664c1a16b126587d727bb8402153ae EQUIVALENT
e17-tools-grant 2676f9479c985faa9cd7927ea1bf450439a69144 EQUIVALENT
e18-default-tui fe7d2d91bfe67d3c4e76dc00e8a08159d0590c78 EQUIVALENT
e19-confirm-pty b3154b23a7004870eb890961b03e8209df050298 EQUIVALENT
e2-remote-quota 510a2f7b971f877cc54a83e67def41f119ffa57b EQUIVALENT
e2-self-improve-ceiling 0605840fea8ebdaa5e07a18d4dd1fab68ce35a27 EQUIVALENT
e20-palette-approve 246634da7f807bd818aa7c80be22ba5dc12e72b6 EQUIVALENT
e3-deepseek-price eb1e59d81ad9c754d6a2ad9a3d7cb7a176d3a3be LANDED
e3-webmcp-revision-names 6cd924c617d7325f35afc85e6d6cdd5980da3afb EQUIVALENT
e4-remote-row 298d2ef87bfb1cb6944b76186deb67c863df945f EQUIVALENT
e5-old-worker-frames 31f6f746adc2467c8010fbefdbbffdd9a1302403 EQUIVALENT
e6-responses-image d8f2e650d266fe586491549bc2ead77a22809c90 EQUIVALENT
e7-backlog-poll c915f7364ff2a028440f470c1e5c1c559042a47d EQUIVALENT
e8-mcp-elicitation a30257a3520ce09a043d2bd655b98834ff2cda79 EQUIVALENT
e8-web-sessions-history a9d719cbf5241471bc8d47f10adefad4dcb2ef42 EQUIVALENT
emi-a4-url 4b89bb33c5eb512cb44115fef612ebe70608cdf6 EQUIVALENT
emi-g11-bus ea5b811626bfb51a7370a26cbf549ff03b1bd2dd EQUIVALENT
emi-g8-thread 689cbad2e90271414899f25f851505a37878bc0e EQUIVALENT
emi-watchtower 353d9ac3ac941f4bb7ab4d15e05ecd7bdd3fe4f5 LANDED
f1-eui-phase2 83099eb1df2127dd0c7f4894a61fb3cdc45b331e LANDED
f2-watchtower-scan 03f5e6af6c2cacdaaa9cfa6845368be95af6e3b9 EQUIVALENT
f3-changelog-skill c68e3c73d2e8f362ab6d7ec5ad3f41296d81798c EQUIVALENT
f4-g3-remote-proof 84d1326b6e2f4e50443898623e699949b384917b EQUIVALENT
f6-provisioning-c2 e486a221d5a19cda3c950879514f9cb5b404bcb9 EQUIVALENT
fg-cli-status f467ce422496f448dd639e25fc7601d5d9c1a76b LANDED
fg-drop-panel-proof 21e2bfe4d38aaab600d7e0c14e6bbf4b3719a54d EQUIVALENT
fg-fleet-drain d85f06f3456d89415ee8ff62d79d2a2eeb845d44 EQUIVALENT
fg-p1-perf-cli-server 1fa17aecd6cd64bf26d54ddef2d7c419b6c3cd22 EQUIVALENT
fg-p2-perf-web-tui e04a207d5a3ee99a0e3baa0cbfea460eed1d8735 EQUIVALENT
fg-parallel-activities 7b032af4b9fc7fdbd59b26ffc426a02c8cdb1a1a EQUIVALENT
fg-payload-bench a6affaed6adc93bbf1dfda8ce25c363487f1bda6 EQUIVALENT
fg-plugins-quality 7ea7369212f5642729ff4d93a5c61bd9585bdcdd EQUIVALENT
fg-restore-extra ee585fc15fb95ae6c6737aaba732022077d63fae EQUIVALENT
fg-thread-paging 4f0ef3967a60095648496e4716e2025944f7287f EQUIVALENT
fg-tui-traces 585e6082021df79d161bddf378a50f2780ec395b EQUIVALENT
fg-url-state-proof f8c265505be913242717ed36d7b929eec0cda246 LANDED
fg-wait-until 5b1aacdeb5d6fa48c0712e8da54accd74f0045e4 EQUIVALENT
fg-zero-warnings 3059e32e2022cc387fbb71e3e42d710be11754db EQUIVALENT
fix-assist-host-home 5584c6514587b925d7efdc9cd65baaf092d2b960 EQUIVALENT
fix-boundary-rewind-lines 2a29612e2d7bee9afc61fcc2058776cfde100a46 EQUIVALENT
fix-generated-pr-flags dbc00bac740301c433467fdd308b88c544752e5f EQUIVALENT
fix-instructions-list-exposure a90a3cf1e435fa59096019c31ac16b473077eb2c LANDED
fix-main-tui-empty-refusal 0c9245e5188f925248c9878ad2c81506ce684d7e EQUIVALENT
fix-web-entry-headroom dd79820e148b74a2392a1814b133932abbf82890 EQUIVALENT
g1-os-sandbox a29a6d2883d6511857174e9effafe7475a7d96ee EQUIVALENT
g6-error-renderer 7d591a893caddb08cbcb6f0b5f5a7e18e19125c9 LANDED
ga1-git 25375978a99b07994b296ed12057fca41f459635 EQUIVALENT
ga10-wake-proof 9f6901d0632cdde065e484bb9540998d90717c57 EQUIVALENT
ga11-clipboard-image 7ee27ab1ceefb5f0bf1f6482a50fc2fd03cf1d06 EQUIVALENT
ga12-draft-ime ea1b0a255a524f1ef1b26900481deb32cc69b2da EQUIVALENT
ga13-offline-shell 16b0d9fd6dbbb7f08cdca72e3e65f4938c0b7208 EQUIVALENT
ga14-tui-tables 665bd94140a4fa09a64621c8cc6644055d5a1eb8 LANDED
ga15-tui-side-diff 362dd0524b48e7d80130f6b754f8fcc279b93443 EQUIVALENT
ga17-screen-act df214539039f78be75f3237aee40b4cba2615fcb EQUIVALENT
ga18-tui-notices c698e250bce605f53e249675a8bed2cd94d28a15 EQUIVALENT
ga20-memory-skills-url 9db1b112c9b5e25713644cf637ed8033717c5c8e EQUIVALENT
ga21-activity-triggers-url 31160e161838244224c4413c0795407a65c3dbf8 EQUIVALENT
ga23-health-actions 5f45b11f9b67e27210846d0ec54e8f5b7b793976 EQUIVALENT
ga24-instructions-reasons 9ccbb9fd5559fa65067e3f2bc20ce5d05435a1bd EQUIVALENT
ga28-dogfood-people f4a9632ece5e9ed2483a874068f3de60de8f2e9a EQUIVALENT
ga29-quality-tui 1da6196cbd69dd1ff400f06e7a8a3abfd0d4248d EQUIVALENT
ga3-git 2659fa6a64ad6ff4079ac4f47bca594b32218d1e EQUIVALENT
ga30-quality-setup ef3223e456c613685177e214ff7ad818d8d1e0f9 EQUIVALENT
ga4-git 86bfdeb6ff68bebbf3e250c83d2417612bb1a09f EQUIVALENT
ga4-tui-starters 42c0b481e8763f66a4e98933e07a86b67d245e68 EQUIVALENT
ga5-git d66905ae276d2e5e29197ad0691f45314bd6fd2f EQUIVALENT
ga5-tui-browsers 35a33e6fe3e7a4a1a7e0c87b2f51e7f9966eed64 EQUIVALENT
ga6-git 2cba69bf700ed028c8b983fb8b5005f30bdaa660 EQUIVALENT
ga7-1-worker-cache-rollout 25375978a99b07994b296ed12057fca41f459635 EQUIVALENT
ga7-2-web-cli-artifact-cache 53a538bba3909aa9a0f72cbcef94477c9ad1ab17 EQUIVALENT
ga7-3-import-dsh-accounts 6572a2e9d936076f38dfa2e84e8cb5ddf8987b08 EQUIVALENT
ga7-7-commandcode-runtime 87971b622c60e3f4581b35d4e577ed4996e1a211 EQUIVALENT
ga7-9-real-web-day 677c6d32adb78e8306752383388875e7abbd7529 EQUIVALENT
ga7-git ded6aa0d9388146b5569e3459c278d3924663aba EQUIVALENT
ga8-git f7eeedafbe7ad30824bd0f467a8f05043e81c09b EQUIVALENT
ga8-traces 4792b0ed2aad3571567e1200e011653dea3c7395 EQUIVALENT
ga9-usage-phone 0d4fbb545758ca7b02a230e108e5452d0ff66669 EQUIVALENT
gb1-budget-proofs b28c95cc82b8b0bd6129539614e165f41811c054 EQUIVALENT
gb15-codex-app-server d9391d5ad99c64b428a79cfcf8c14735ea2086cf EQUIVALENT
gb16-runs-simulate 2457566d38e7ff68fb76cfe740e14ec7d5d63771 EQUIVALENT
gb17-lazy-manifest 194cb5e9f31f4bfa6088c1beadc8b6f35dc6b145 EQUIVALENT
gb19-completion-boot 34aadc4a9e775b917ab671ea602553473e86ea57 EQUIVALENT
gb20-v8-flags 397d6f618e4c162b78c2e0ddaceb7ce531f8fa3d EQUIVALENT
gb22-catalog-prices be2659318ec2d8e7560711201d909946ac8e7736 EQUIVALENT
gb23-knip-docs 68c73e4572c232a70914ff66e4fb2e967fdba03a EQUIVALENT
gb24-knip-small d8e62fa97979d1a36da214376939dd8d7a0c5ac6 EQUIVALENT
gb25-shard-awake d1b962f7e06793db9ecd417bf8cb7cc56b85c328 EQUIVALENT
gb26-sorted-pin 01667d79e33d32d1bda7f2bcaf1d02428f215e31 EQUIVALENT
gb3-review-proofs 4af59396e8212965ba0978c128dd73738ac5729b EQUIVALENT
gb30-dogfood-knip-relay 749874124c3c659ff4493e2808f0ea4ef33f7e55 EQUIVALENT
gc1-git f24ee566022576e274ca849943ce910ddb07737f EQUIVALENT
gc10-git b1228038d9b62e393e5bbb7fe5169ca3761cd352 EQUIVALENT
gc10-web-holds 6d24d8c073c0aec70bd1b84c6cbd8ba9722e8e5d EQUIVALENT
gc11-git a744278c2b7fd9dbd871fce89bace428d0bb093f EQUIVALENT
gc11-x ed7542946fbf563361f952f8f1623040ce6aa973 EQUIVALENT
gc12-git ff699e1d4bdb45f11d5550b37cde61a787ba636e EQUIVALENT
gc12-simulate-steps 6235afb2b6575d995f3c3bd08e4d1aeff98bbf15 EQUIVALENT
gc12-x 7cc0aab5cf2880cff5e2e93bef4c2bd2521529b6 EQUIVALENT
gc13-git e38f905f0931e3c4968a0b9868c32c45c4a1be94 EQUIVALENT
gc14-git 5c2819dbfcf5c1ef35877f42b4300bcec54eb1e5 EQUIVALENT
gc15-git 69121258692b0c1e5d7e179103776a26a4306df3 EQUIVALENT
gc15-pi-protocol 9fce89eac192ea12c9eb903bacd60ce0b6938726 EQUIVALENT
gc15-x 65d85edf329438f63f3c8ecd034443df44f87f5e EQUIVALENT
gc16-git 37f53a6f8d7d012b709e830e8ee09b918b1c1922 EQUIVALENT
gc16-session-defaults 17301c840dad675f9006a2962e1fade1c97f6658 LANDED
gc16-x bb555fbe0a4593fde1d6b5646ee61abdc4d6ca9e EQUIVALENT
gc17-git 0ff856707e84ad9e33757152fae07cd528b20401 EQUIVALENT
gc17-x e19215a7f29111a013adfa031c04714260555e0a EQUIVALENT
gc18-git 868c6865bf0f58997fe220264137fe201c5f37ce EQUIVALENT
gc18-x 4970acd88dc1a4578c216332f680bae994108f2b EQUIVALENT
gc19-git cfbbf9f4060e7f93bf2e828843034d1888139a28 EQUIVALENT
gc19-x 9a61802bfc2099b9bb91c8831bb69d672af2077e EQUIVALENT
gc2-git dbdd4b0f6c056ffde0ca239694b4f8bdb6be4c68 EQUIVALENT
gc20-web-derive-once f7291a0958b9b2692ad56e979105bff1975ccccf EQUIVALENT
gc21-multi-repo-pr 8daf6a596c43c3b18c8337e47876fbcb92142e55 EQUIVALENT
gc21-x 06991a8d89d8a07febaa1612352bc732cfe67745 EQUIVALENT
gc22-git 146f3cf23df59da249d261f37c439c8e6d74b65b EQUIVALENT
gc22-org-reporting 875ecf5bd9851129874c28cdbe4c44e163c9b7c2 EQUIVALENT
gc22-x 40f30c3ced406368bba94401121ad6127cfb5a24 EQUIVALENT
gc23-git 651aba1d386f953b1f5110ea686c313acf0d338e EQUIVALENT
gc23-x fb8f65671af6f703fece1b008a1c6b679582cc35 LANDED
gc24-git e81e3e648d48a6b91a9b0697d28742fe65b08e94 LANDED
gc24-x cd246964879b88391357fc4b6e2894d4d3ff1218 EQUIVALENT
gc25-x 28ace700b7a61a6e6f6e7a7c910e49e16b210eb5 LANDED
gc3-git 69b648f48240cd66d3a198e9e381fd6802dda9fb EQUIVALENT
gc4-cli-detach 025cb248edc3954b9f05ee9493ee94a4f2ae11cd LANDED
gc4-git 44119b86ccfd3db4bd57422a0d9cd733c62bb0f5 EQUIVALENT
gc4-x ee0838dcc3792bf487a03cb91b590fc54fda6cb5 EQUIVALENT
gc5-git f0130698fc1916029cf9b954fba5ba32520e6166 EQUIVALENT
gc6-git df6a2f848b47418ae518d4b7641568a70526bfb6 EQUIVALENT
gc6-workflows d2409dc1f46936a3a2b238db2094adcc60b0c7e9 EQUIVALENT
gc7-git d0026301ff6f704b929d81488ea005bff18c044a EQUIVALENT
gc7-run-effort 0612b9f537e75a058f6d5c4d902003b706c26d77 LANDED
gc8-git 1685d00eeaec32cf8cd87a9a254a3b169b9a19b7 EQUIVALENT
gc8-portal-publish 4a4792701d536632d1c724998fcf493b84f2fbe8 EQUIVALENT
gc9-18-holder-billing-read 868c6865bf0f58997fe220264137fe201c5f37ce EQUIVALENT
gc9-git f8a4c2402c2bc5c6bde489cb0df2dc3523c5bc18 EQUIVALENT
gd1-notification-route 6c4fb6f99a5ccde26adcd09ec25714445103dfba EQUIVALENT
gd10-git 2d3cc673668a09335a39ab1b224fadf27bf897c2 EQUIVALENT
gd12-git ddc7fe38514d2b6924bf68ac19a5ec8991fa720c EQUIVALENT
gd13-git 8b8274ca675883e919d05d3771975af2e8776504 EQUIVALENT
gd14-git fd3520b8d7c9f654731ebfab3b0127e492135e8e EQUIVALENT
gd15-git 436f1011478525d3117ed121d4bd799131cf27e4 EQUIVALENT
gd16-git d5e1834702f618753d5e1c6d29be695fb7d244fc EQUIVALENT
gd17-git d82ebb9bc006ad2c46046935fcbf646e6ed7d85a EQUIVALENT
gd2-git f7c8c135b2898db9d54e95edafff08755884938e EQUIVALENT
gd21-git b5f1a4d4816b275f7dcbf5e2a3b98499261319fa EQUIVALENT
gd22-git 3556aadd049570cd25052138d3ce79a09f3fe34d EQUIVALENT
gd3-dogfood-cli 68902d8f23b8c3ea171787b9106a844315795f2a EQUIVALENT
gd3-dogfood-tui ec18229c373258c960ad86fc30ed8995ee76e64b EQUIVALENT
gd3-dogfood-web 25e07de23e2185d3cb1ff4ad1cafafe51e8a2c37 EQUIVALENT
gd3-git 1b218da9b4d19ae9389e51cea71fae8a74ee8fd0 EQUIVALENT
gd3-mail-read e66256f8553d7f7f20f0493eacc5cb48c3788c3e EQUIVALENT
gd4-dogfood-mcp c890f4b6f6ee0dffb86f93f71bc76ec0401b0de6 EQUIVALENT
gd4-dogfood-plugins 1a1ec0765af57773f196c7e1fae8d72aeb61f069 EQUIVALENT
gd4-dogfood-remote fa704ad2d6b0ab4a33a26a830a027eedac1c9456 EQUIVALENT
gd4-dogfood-setup 3e60c92c4074587950c6f0112d031e3001968c11 EQUIVALENT
gd4-git 3102c124035c2b27ee49268135ac047c4b8b6f24 EQUIVALENT
gd4-osc-occurrences 69ec1250417b01b9dd67463a9604bdf4e1065759 EQUIVALENT
gd5-git 591df1c002652d00f71e80929953022309359bda EQUIVALENT
gd6-decide-client 5ed69df5bcc0b4715668109c415d6c89d707525b EQUIVALENT
gd6-git 0e6b330b9510d42d37e7dada6544d129679a53b8 EQUIVALENT
gd7-git 5e1718126ac3f8eb1844a5f96fb4ef10551156cc EQUIVALENT
gd7-read-receipts 7da42fc928e65d17da039fd3f7ee413fe8a5a02b EQUIVALENT
gd8-git 36b2ce22dabaf77d6d599a1239b389d0f4b4410b EQUIVALENT
gd8-space-crdt 89313481b5a4c752a26d666fbb6f5f8182a3a3e3 EQUIVALENT
gd9-1-ssh-journal-before-install ed40110cb23fa8dbc69f6f6e84ecf52351e8898c EQUIVALENT
gd9-2-ssh-demand-proof f7c8c135b2898db9d54e95edafff08755884938e EQUIVALENT
gd9-20-elsewhere-budget-machines 7fff47b1b7de5b374dd04c621573338e21f576d5 EQUIVALENT
gd9-5-compute-retry-destroy 591df1c002652d00f71e80929953022309359bda EQUIVALENT
gd9-git 7f8a1fdd2d6979ed7d80c413f108ae6c8f4b68fb EQUIVALENT
ge1-git fd74c014bb737eb221f1e133b2ea9efbbaeee1f8 EQUIVALENT
ge10-git f9443747d0e1ab8cd56ef317a713d50866be2305 EQUIVALENT
ge10-wheel-direction e98370f22622b1944e52147cc1435d0574175e61 EQUIVALENT
ge11-git ff7cf57864af1635d35b30c21ffcdad30fd7e626 EQUIVALENT
ge11-wide-overwrite 64f2b414613486b13f8c338fe03d8eda61825840 EQUIVALENT
ge12-bmp-width 8dd95b66fee9260ae9090483ee360ed0165d3d04 EQUIVALENT
ge12-git 5ed4d517afea90861599aeb539c829c004d4bf16 EQUIVALENT
ge13-dogfood-config-unset 0878bea01e549a24ad74d1542b1b7d4e5043ae35 EQUIVALENT
ge13-git 9907fc7741824dc8a5008b25069ce53b951c41fb EQUIVALENT
ge14-profiles-preview 4da1dcec6d1ec716bfdad044277063596ffb6b38 EQUIVALENT
ge15-git 1b57934e13363eff15278bb90f36657bbfaf3ba6 EQUIVALENT
ge15-leftovers-partial ebf26ec85d786c572fec92cd24bb72e57d93c479 EQUIVALENT
ge16-git afeeec7c2c9183d1cedca461e760d9ecd7e3471f EQUIVALENT
ge16-traces-error-filter 48d28dfde2a4c711d2d59f176531b80945a8cc83 EQUIVALENT
ge17-git 1cb70f50e062a0910abeed9e88b94349c6505112 EQUIVALENT
ge17-triggers-preview 908fd0299bcd1c6ab0551e4e518cf50dedfa855b EQUIVALENT
ge18-dogfood-mail-times bfa4028fd5dbc001e0411b1431a7f1269fdd8754 EQUIVALENT
ge18-git 3a1fc186b85923c81dd75de6687edcc0f391a49f EQUIVALENT
ge19-compute-detail 3fd86e41f30f1d8a3d537d2239c3ff21e2791b8e EQUIVALENT
ge19-git a96336cc70c113964d40b1e9214d39ed873cd632 EQUIVALENT
ge20-activity-partial 71753be215e8877fdc98f6820155bb265831506c EQUIVALENT
ge20-git a9e62dad5bcc2e3fe8afc2a9a8aa608116073788 EQUIVALENT
ge21-git 4126e70cff6a3a8bb097603c65c3e523c695ffe9 EQUIVALENT
ge21-skills-invalid 59a62cea91cca68f67e3c92f531c30e80fe2853e EQUIVALENT
ge22-git b75802667a51fca6e21a6e0d75349e99cdc9f1d2 EQUIVALENT
ge22-watchtower-diff 9940fb2f276eee0b146f060fe5accac40593ff3b EQUIVALENT
ge23-memory-filter d5b7d9f1d8431766670dea5579903157bc980864 EQUIVALENT
ge24-git 25e7d8e06c159a42a5acce4b0b201374f36c1aee EQUIVALENT
ge25-git 147039bdb891a4abf78c8345d74a2fb46756f4a0 EQUIVALENT
ge26-git 090ee7ddf7df012f41013bed230816e34605194e EQUIVALENT
ge27-git 292313c1dbc546c0768042ef2095d06400188be7 EQUIVALENT
ge28-git 6277261d5b018a8c0d8fe9b25ec1b0f6764289fb EQUIVALENT
ge29-git ee2397d79d27fc91f220d61dfe565a8638a10b7a EQUIVALENT
ge3-git 074840f3496e63ef179dfe1ddcdd58146cb96571 EQUIVALENT
ge30-git 30699423093e444857e089f6e3302c7f6e9f8600 EQUIVALENT
ge30-quality-firefox 701f25852d9c1bf5acba0c4fb94082e4c60bd968 EQUIVALENT
ge31-git f702763f52ddc6980819da0adfa966f7c4a9eb92 EQUIVALENT
ge32-git 51eafeed8b609855f9d125060620467fc6d8797d EQUIVALENT
ge33-git 2321ff7b9580b64561d0a83e0aa519c285265205 EQUIVALENT
ge35-git 8358f968beef9e2a1c5e57aca826b8cf3fabf91c EQUIVALENT
ge36-git 374151a9daead44b7e056e6589507692e6aa5425 EQUIVALENT
ge38-git a1a9776dd74dd7b6cecd9da06d9c53fbee90e385 EQUIVALENT
ge39-git cbbbdeed815ffd42a3625914e6278d8b4bec60af EQUIVALENT
ge4-git 36e9ee1c03acd45d5873f30fdd765f39bf9d7092 EQUIVALENT
ge5-git 024819d293f1531cac5b64ae1edb0b3f1210e5b1 EQUIVALENT
ge6-git 1de17a4137b78aa5d5d31bef173d783481e59d7b EQUIVALENT
ge7-git 648b2cd19b79c9e93cd0ffdfd99c3ef09dd2df54 EQUIVALENT
ge8-23-al-typed-failures 854955fa0c3ac963c56b6b3fd44e8d042422d2c8 EQUIVALENT
ge8-33-small-type-holes 2321ff7b9580b64561d0a83e0aa519c285265205 EQUIVALENT
ge8-36-tooling-typed-failures 374151a9daead44b7e056e6589507692e6aa5425 EQUIVALENT
ge8-37-verification-decode ee1f39d1053a7c726130bbb1c5fbcbbd13ae1858 EQUIVALENT
ge9-git f824e75c410fe5ae443794252b68b75d14292638 EQUIVALENT
gf1-protocol-layer bc0de99a1080c037c67aa695628bb0451b06cbfd EQUIVALENT
gf10-budget-scopes 7dedae5e4d4475000b83d482cdd753e51140ce2b EQUIVALENT
gf10-git a27b36cc101f44e0698bb417a26d60f4de680a76 EQUIVALENT
gf11-budget-reread 2ac9ee51d3485791e5fbf00c80029b95f887d7b4 EQUIVALENT
gf11-git d7bd943d8c9322b88407c852a406ff7a12f80a92 EQUIVALENT
gf12-38-trigger-template-paths 1bbc4fd982985fcbc8932a5b3e09b22674553aac LANDED
gf12-budget-codemode 73110a3ee5fc7ac707a1b0fba25920e68ef03383 EQUIVALENT
gf12-git ad554729d33f615062bdc665fa13863857a475c4 EQUIVALENT
gf13-budget-external 0229401013a86c4b3493b57dc13065bac6d14862 EQUIVALENT
gf13-git 53488b741d955a384b87fbac41273cf54fb9a2c8 EQUIVALENT
gf14-git 0102526080dff953b07abe70bf8840baec9fdffd EQUIVALENT
gf14-peer-budget 573cf77b9363d600feed26527b9fea981f45730e EQUIVALENT
gf15-git fb860d521f3293bb71e067d1972ddf2652444781 EQUIVALENT
gf16-git f17af7656e981315d3ae28dd405eb086aaba5bb9 EQUIVALENT
gf17-codeintel-refusals c6b6268c9bb38c0cbd29abcca16455442ea9024c EQUIVALENT
gf17-git 06150eabc89b7d7287c76fce0d45288ba87ce1fe EQUIVALENT
gf18-dsh-events 15d70bc5ca784b1eda134914a8ac79a55c8bfca6 EQUIVALENT
gf18-git 07a33a3e04fe7b8ff650c6d4dfe7427a8117dd16 EQUIVALENT
gf19-git 10041182fd432b3037c2c588ca152a50116ad372 EQUIVALENT
gf19-mail-read 7422bcbe2d51600b10f3d6c35ab4f5239ce7af30 EQUIVALENT
gf2-git 5fb03a85838af6923d5294f6f2d681d5e7272d2a EQUIVALENT
gf2-protocol-fixture ed5fcf53c378bc1d52daedbe10edf322b19b1e70 LANDED
gf20-ctrl-c-pty b59b155b0365ff35f723cefcb8338d304743bb66 LANDED
gf20-git ac5f32a09e33ad6f8aeaa1efed5b7aa926a4c299 EQUIVALENT
gf21-git cc66de7264ca915cfd75fd3f5d1ae669f234af68 EQUIVALENT
gf22-git 516f8c9182cb227a9ae78f923b784d1ccf6a9893 LANDED
gf23-git 1b604f806f838f4a43b0a26d886ceea4d62959de EQUIVALENT
gf24-git 14fc600a7d5e56b0c3db073cd5f492a4ba8ca7fe EQUIVALENT
gf25-git dc8c68145b5d6eb142cf22dd063647d33df65ee3 EQUIVALENT
gf26-git b82be0bf25965cd2876ec2a1b989af49e116a551 EQUIVALENT
gf27-git a495dc93562124e1ccb3ea4787e24a60de9cc70a EQUIVALENT
gf28-git feec0c939deec634797cc103cdb6c469a16486bd EQUIVALENT
gf29-git 89e24249e533704c8544140d6410f2d6c931ce89 EQUIVALENT
gf3-git 5207c5f7da9f158c858a90a5afb9c795b41775a5 EQUIVALENT
gf3-reasoning-effort 6bcd72d3c4c1180f1336936720afe2d9347de5de EQUIVALENT
gf30-git 3891026b98f785f670f446c62bb49b616f701360 EQUIVALENT
gf31-git 0d8385ef7d19b99e0b6d5dc90ee5078a412ce15e EQUIVALENT
gf32-git 7f43496c71d124f1ef2cc8b789ac4b6b6ec6244d EQUIVALENT
gf33-git 197839eca642c73a8f2dc251004c0ca9a593ddd8 EQUIVALENT
gf34-git 663e7df1bce1a4caa45ea47d3d2a223d44c89ac2 EQUIVALENT
gf35-git 47aa48e254647eda64d1c4f894c345ae0803752d EQUIVALENT
gf36-git 1fa1880d8523f0137181e9322c247181845b64fb EQUIVALENT
gf37-git 78b83341e9c060435a8a9090fa78956183980bf0 EQUIVALENT
gf39-git 348b411b44d1b4e02329d0847a0eaefe363a7d4a EQUIVALENT
gf4-tui-fleet 2b5b44a583f09d5b708d4899305019ab4e36bd85 LANDED
gf5-1-remote-turn-timeout e28a21a7858e0b2cf36afded5ec5b9e5710a4f25 EQUIVALENT
gf5-17-disk-floor 06150eabc89b7d7287c76fce0d45288ba87ce1fe EQUIVALENT
gf5-3-hosted-coordinator-survives-reload 5207c5f7da9f158c858a90a5afb9c795b41775a5 EQUIVALENT
gf5-5-remote-setup-and-trust 238a7280131b3c8806602c74eb99be249c7045e4 EQUIVALENT
gf5-tui-compute 58ef63054663080036a0620d1296dd8336b76b5e EQUIVALENT
gf6-git b21f380a0456e71e0f2cac1c3a91989d2370456b EQUIVALENT
gf6-lint-changed fe17d13d05220cd2fdfd5ec8f7d73f0c35761184 EQUIVALENT
gf7-git 09ddbd87142b840dfcbbea319bd0cad526548c34 EQUIVALENT
gf7-redaction-corpus 64bfc8b68b2e04e336d82b6cd6d01af58be54f62 EQUIVALENT
gf8-git b7d1f122a133f298b1ed7f5ff63a78ec25753e87 EQUIVALENT
gf8-review-hybrid a1a187b94746106e1dcf34e2fcf6b42f97be3d18 EQUIVALENT
gf9-git 18e4fda1f962b501608878703858288018017ade EQUIVALENT
gf9-review-restart 174270a5359d0ff1e8fa160ea35fa76fd393425f EQUIVALENT
gg1-git d84ce4663127c3eee7ea78aabc3edb667fac6988 EQUIVALENT
gg1-repl-mentions 1d4153cb86da4665f6b8dd1a5e6716a48b198067 EQUIVALENT
gg1-web-graphemes 0fefe4f6bdc270473c3b7eb589923d9d804f627c EQUIVALENT
gg10-git 786b0ca8eca453046c2cfb109a5b95072a6d9ea5 EQUIVALENT
gg10-timeline-cards b7c8ab85509d801cc91adfc67135eafa0c077b9b EQUIVALENT
gg11-14-bounded-snapshot-sender db04f0a2bf4233e7e2edb0a3283af3b57e5f7adf EQUIVALENT
gg11-git d82ee7028143f780ecf8a04bccbbcd28ba73cf0a EQUIVALENT
gg11-members-viewer 4c43fb61ac9b7ed550a0155ad32270f4eb2a673c EQUIVALENT
gg11-tool-row-handoff 0a5e758ee9a5757ddbf74f13f5da5486eb646a5a EQUIVALENT
gg12-git 14620502ade11962076a3bfc971f6faa30f1a262 EQUIVALENT
gg12-keyboard-attribution 6fe9b02c20f5286a514192d2884fe4a916bc70ad EQUIVALENT
gg12-live-tool-timing 4336b9785ca168eef4280cb3bea26b9aeae172a1 EQUIVALENT
gg13-dogfood-review 2ecf500607d60a7f5d2723b5a4ec1c3b3f43d61d EQUIVALENT
gg13-git 62cfd606d43674b222cda8741da319f982f463c5 EQUIVALENT
gg13-palette-budget-wake b2e5e90e79ca75a79a19fc461f0720f9113e5dc9 EQUIVALENT
gg14-git db04f0a2bf4233e7e2edb0a3283af3b57e5f7adf EQUIVALENT
gg14-setup-pty 5f9ca7194b555ca54072443827891bac2ca55d0c EQUIVALENT
gg14-side-promote 19b867d78730570dd831a9e5cd16a5755bd77197 EQUIVALENT
gg15-dogfood-reference 8f532d9ef8074aa35538ad4ef81eee9116c7ef23 EQUIVALENT
gg15-git b51aebbf9f4f4e2067d117dc298e951230791546 EQUIVALENT
gg15-tui-daemon-attach a3830cf8a7debd5a01a7d27fa9bfecfac8c996dd EQUIVALENT
gg16-replay-pty e0669b3727b9f355c66c6136fc0733bfc54ee0ba EQUIVALENT
gg16-task-verification 5988b67a83e3c4f5e6f973830042b685f3022370 EQUIVALENT
gg17-active-blockers 7a8b2e5523496b789ae62dd427205166cae172f0 EQUIVALENT
gg17-compute-proofs 292230a8e2f5db794816ea25b4e3c061f4e3feea EQUIVALENT
gg17-git 2f766b3aba1367ad215f54ec42c7cc9b4ff34900 EQUIVALENT
gg18-git 43e34bfea0c65de47924a9a0359c65f132c3b9b1 EQUIVALENT
gg18-manifest-xproc 526b217cd7117bfd532c2abae2d7b44fc0829cf4 EQUIVALENT
gg18-queue-cancel 73501a1ad8173beb1b603e1011e28fb80386c546 EQUIVALENT
gg19-git 33a85a558ed62f7720744880eef88f096c218230 EQUIVALENT
gg19-policy-arguments 4823ef73696d91a7dced6daa6f103c60558a8fd3 EQUIVALENT
gg19-steward-webhook 78f8782fdba91bef360a6caedd219cbcd9f57afe LANDED
gg2-git 2c3b116abd36a9eb83f9513dbe290d8dea00b3f7 EQUIVALENT
gg2-project-labels d9012cc3be0f6d43cf218a533a28ccfa48caca7a EQUIVALENT
gg2-thread-subscriptions 19144267ada71a42c6bcc3ec975ffc26d385eca9 EQUIVALENT
gg20-drafts-search 5359a3fb765dd975959efacfe9e926a3599aea7d EQUIVALENT
gg20-git c01ff3c7982ec67f07b3578caf0deaa4ca48cda6 EQUIVALENT
gg20-onboarding-offer 90c91994c674edef5c67905b73cf1a6e6188b5e5 EQUIVALENT
gg21-decisions-detail 46b63107cbfd594eaeaf4cb30e1e0a1fe2671064 EQUIVALENT
gg21-git d1d0e084fe727bf9aa829b4440c43d9a92cc946a EQUIVALENT
gg22-git 043afc998ec472fa3e99c89cb5c43c927d7027e0 EQUIVALENT
gg22-holds-empty 432f470f29d74cdab3d8d7b11228ec0628260d8e EQUIVALENT
gg23-color-precedence 0e6020c414429b9577b8dd6785ef142a7e4c152f EQUIVALENT
gg23-git 4634921139692f248d75b8ebeb02c64c23eb8702 EQUIVALENT
gg24-git 985eb4cdd26d05f3612dff25c115a53f33e9062b EQUIVALENT
gg24-sandbox-filter 9a18c234f241531060d1f0beb7b0e60eb53321a5 EQUIVALENT
gg25-scene-matrix b807edb427eb4e502438343db5766f38a4e8d7f3 EQUIVALENT
gg26-pr-confirm-body f975fc38b27402afde54ac8ce5b8facb3a078cd2 EQUIVALENT
gg27-process-logs 1b3f2ef933ec298688fa4d3a62855204c5316ab1 EQUIVALENT
gg28-sync-release b793f6a8697f9b9d53a2654f1d41e22e28467b78 EQUIVALENT
gg29-phone-adoption-proof 7fcf1d21aa5ad90901dbcf190707565e5027003b EQUIVALENT
gg3-git b1f84b6a9555056aa374572e2c0043019cab53f1 EQUIVALENT
gg3-leftovers-owners c01eaa0edb7a3aeb61f67fda3f524ec2db5e8156 EQUIVALENT
gg3-mentions-stale 31447fb740ddd8e971e32be296fccbc8384e29e0 EQUIVALENT
gg30-quality-zoom 6613d072ebc7bfe68966af1abee2d06290bca7b5 EQUIVALENT
gg4-feature-lists b091e5c7c65a3df190c85e91134185ab31a5eb93 EQUIVALENT
gg4-git 742512ff5fb987d9a15259d991cd50282ad8db68 EQUIVALENT
gg4-inbox-evidence b3c6579899733ab69396c480866d38a0ef7bc924 EQUIVALENT
gg5-drop-activity bbec570699afaab27d864a6623bd6c3fde194f43 EQUIVALENT
gg5-git 724b150e2856b3531e9baa7dce7485c5dd1260fd EQUIVALENT
gg5-review-hunk-reveal 711b4eb9f52b259595bb235016ce4f605fc36a5d EQUIVALENT
gg6-git b79d2905cf27dde1e295c4269c45c7e6c17d7270 LANDED
gg6-picker-search 37731c79a039bc1692917d3f9d8aff0336cdff21 EQUIVALENT
gg6-plugin-trigger fca2baac43cb4e40ec0ac0ea7583d08d22fb3005 LANDED
gg7-git 346ce48ca0b8fa0fb6bdf1ece286ddf9c37d26f1 EQUIVALENT
gg7-palette-number-lists d52750f183780d8a4039d1f4890c7c5861fae876 EQUIVALENT
gg7-remote-search-watch 26fb7f7525b4b0b8391e7ff37f79473619f06244 EQUIVALENT
gg8-cursor-order dacabc391181df1fd3389ccbb14d6744e0c779e0 LANDED
gg8-formatter-render 3d33feb3210b1c2e8b91353d9c8c4909dfb66329 EQUIVALENT
gg9-git 61cb9301332aa2dcdebebb36d173440011911008 EQUIVALENT
gg9-thread-purge b9b23a9b69ac97707b29f1a459d6c199774e9466 EQUIVALENT
gh1-goals-panel 6ecd986eca6393033a54c67f63b383ba17303d0f EQUIVALENT
gh10-epoch-reaper 7bbf3e22378458600528856ab1cd2eb09f4d4ebb EQUIVALENT
gh10-linux-namespaces f9576c90c6928cc851e7be259814e2687e96bf75 EQUIVALENT
gh11-11-usage-cache-denominator 04aeade86167db8f26033fb74eb42e23795ab85d EQUIVALENT
gh11-fleet-channels 15e03c701a7b64339ec41cf9db5ed4cc94978277 EQUIVALENT
gh11-memory-ledger 5cc387e29ee8a85bbafa6cdbdbd35c422f75a655 EQUIVALENT
gh12-fleet-ui badae64203740a57e759c12ccc7b69b394864e48 LANDED
gh12-mail-peer edbf9ac174d95902554d737758fad124c8aaa8f3 EQUIVALENT
gh13-dsh-linux-sync c50844c185c7ed574febdcaddb2abe6b2eb50fff EQUIVALENT
gh14-artifact-cards d4b1f227e0b6c4de938a6d7329b4f6dfc06c400b EQUIVALENT
gh14-cross-host 7aae62e8b1fc664fb47bca37f274e08da11ee912 EQUIVALENT
gh15-home-relocation d784e69d692bfdc48fd4226fe6d134d8a05f56b7 EQUIVALENT
gh15-touch-dock 6ebd6d38c04077562cab5faed2f7e6040b2e8ff3 EQUIVALENT
gh16-webmcp-generations 98e00134918ea60efdd31acc19999d4ee249bca1 EQUIVALENT
gh17-webkit 44f29f8c6a3d59119d4c1f50ba86008b787cc5d7 EQUIVALENT
gh18-linux-benches 4b573cd55e82809090b78e564311120ba23bec5b EQUIVALENT
gh19-surface-parity a88a75c1b255d1d0cacd4bfa54546d6f7e57f8b6 EQUIVALENT
gh20-fault-sweep daccc3fecbaa58fca76a06b2ff79530b3d34bbc6 EQUIVALENT
gh3-darwin-pressure 4ef8459f36a5876a433da9b2e5d2eb93f36d54d5 EQUIVALENT
gh3-reviews-panel 7077de7864a289569ee4b30eb4978e3e81ee37ce EQUIVALENT
gh4-a2-end-to-end 0fb0f28274c753f121a98cb16d940ffac9e1d154 EQUIVALENT
gh5-tui-controller 5724f3e877c9f8812e68397148e3264fc7125234 EQUIVALENT
gh6-ui-replay-driver 4502e3995c40cfd65b440e10605fb51ad4c7e73a EQUIVALENT
gh7-entry-budget 4634eaf0d235ef9e893b77abc209edfe4dfd558d LANDED
gh7-worker-placement 9cc49abc7771eb018eaae8e3989d8f8f6369873a EQUIVALENT
gh8-profile-create 4940710dbfbb61e431541018ec25e7fa2ab5a574 EQUIVALENT
gh9-install-sources e675c7172779e6c8c8c0b52094b76b3c277c5b08 EQUIVALENT
gh9-movable-scratch 6f99811352fdfac251d5414fa4ee946277932221 EQUIVALENT
gi1-thread-list-rows abbe6f207bc2b52d070d2fa08d313d86915f7e3d EQUIVALENT
gi10-tui-devices e79c018c6382bb9f8d7796547c8c8eabeac45fef LANDED
gi11-tui-pairing 05d105f122853fc9ac33ea3330eff9a89c71c1cf EQUIVALENT
gi12-profiles-guide f74d36c4c4aebf1d35570c5f8bd078e810f40e9d EQUIVALENT
gi13-sandbox-plugin-page b4281260d87dfa7f46ae81f8717a0f48f5ad67ea EQUIVALENT
gi15-status-running b3a7391acee011ee5f85ae6fa103897a577b403e EQUIVALENT
gi17-portal-two-installs fce9233e49621a880abcd1a87591306a3694f324 EQUIVALENT
gi19-tui-usage-groups dd1dfa861c352c8de3af41adbdbf15e3cc91956d EQUIVALENT
gi2-unkernel-do 78f8782fdba91bef360a6caedd219cbcd9f57afe LANDED
gi20-resume-picker a394d8120661269c0639710269a83eb86d708d44 EQUIVALENT
gi3-setup-accounts 51af493221f9d8a6e8caf2832be5b4c690b20d0b EQUIVALENT
gi4-lan-portals a585c2f9dc8692364da51394124aea89fdb72aba EQUIVALENT
gi5-agent-browser-channels 159b2554d87793ed254ee54317413daf0319efdf EQUIVALENT
gi5-other-agents d8f44618165c5e356d46600d30bab3a68bac85da EQUIVALENT
gi8-tui-traces 78b794808fabb9506384a710ee0f7c9c9cb43400 LANDED
gj1-1-sweep-observations 518fcd0b7ab93fb51517da579a899d1e69b51047 EQUIVALENT
gj10-10-checkpoint-patch 18f1360d1a2bed046674595ba979f9a65260d3a9 EQUIVALENT
gj11-11-worker-treeshake c12d96e6f5ad5ba7dc9e6835c6d452ef4e4e47f0 EQUIVALENT
gj12-12-worker-freshness 1c531cf8aa4ad12512827457d5c4a0760aab8361 EQUIVALENT
gj12-tui-drafts f812a5c01a376ad3298fdaf6d7596f08c33a4e6f EQUIVALENT
gj13-13-cold-home feebb8ac39916a1a94e46e021b3bb6fb8fe768cf EQUIVALENT
gj13-stale-reply a79ab70d52ec8b4c6556670337d26d7a45e69c96 EQUIVALENT
gj14-14-side-chat-reopen 7ffdb76cedeff58b483991816e45cbcbf17d6a39 EQUIVALENT
gj14-import-fence 54893203815bb046c69eb66e5931eee5ea2897cf EQUIVALENT
gj15-15-reference-replace 9ba9124ed2cc58bec9f440e27f865ff8c4926030 EQUIVALENT
gj15-checks-hooks-turn 1ffa4d38d925977ff56a76d355f6c97c4e5b3951 EQUIVALENT
gj16-16-attachment-media 1a73570c755d28a30993023e83c5d13ae7a5d9ca EQUIVALENT
gj16-served-csp ab77fff9c80d269c6023fc690ea1bff0a5430f3d EQUIVALENT
gj17-17-notification-specificity 334a4d7be9bc0e537f165d5023b8100753e5159e EQUIVALENT
gj17-text-width 225cf88114a340f749adb88647da0af7436c94f5 EQUIVALENT
gj18-18-retro-wake-claim 68a22042d31dc2877a77e586e141f96176ac40ac EQUIVALENT
gj18-pools-50x 85bcb48d26b6338f9eaab1853836a9007e98b10d EQUIVALENT
gj19-19-cache-argv 220876fc5a85be7d175f3eab48bd3a7f5b7db989 EQUIVALENT
gj19-config-save-load e49fe42c43d7f73192806a66f3c4e5c41849fba7 EQUIVALENT
gj2-2-rescue-base d56a1330356bb14fe33b04fc32d2472e6de3662b EQUIVALENT
gj2-drop-panel 803ceb2ad6c1258a6f613a7557cbdc2c3f0eeb51 EQUIVALENT
gj20-20-id-prefix 8dab1500d21770a9c93483addd063e567d0a03af EQUIVALENT
gj20-policy-backup-benches f10322bee83bfe57e5e8f974194ca32755f5ef47 EQUIVALENT
gj21-21-queue-retry 689145a727214f7cebfe7097b5fe706fcb84f08b EQUIVALENT
gj21-upgrade-prefixes 4e0d4c951cfede1ef11fc89d0205e97439cc5e2e EQUIVALENT
gj22-22-asset-file-kinds d80d37a78ad81e489058f2ef42ed1bf9a46b9213 EQUIVALENT
gj22-cli-timings 763fca2f85bac3d510215dd3e77d65c36199f7dd EQUIVALENT
gj23-23-presence-client-kind 5164d7c9326304eb268435b173f49f259c1a6036 EQUIVALENT
gj23-reload-bridge 0797d25a0aba84d6ccc9b36047d98a42b2842844 EQUIVALENT
gj24-24-backup-clean-stage a38452cbc6b318df41162568b7c618eb0154cdd5 EQUIVALENT
gj25-25-repl-first-use a9e1eae7ba9e726977e783795f6a4e3d7d237424 EQUIVALENT
gj25-relay-flow 3b2e7b83755db35c5edfc61e987ea7acfe7f7829 EQUIVALENT
gj26-26-relay-peer-processes cd9f89380f951edd517bfbfbb9fc9a2fee2f7cc4 EQUIVALENT
gj27-27-context-usage 10c6650bde136300ed440e8cc8b61bc5661ae200 EQUIVALENT
gj28-28-dogfood-recovery a52f88d046bdf57acd90d13d937cc81b0e06bf24 EQUIVALENT
gj29-29-dogfood-diagnostics 13f5e81db4b273267be5cbadba6aeeb16a33a243 EQUIVALENT
gj3-3-ready-diagnostic 0f2afb6d8f6f77016cb17f77b94aafe8808acdce EQUIVALENT
gj3-watchtower-panel f64d288e792c698d41128ea78c72d91360c349b8 EQUIVALENT
gj30-30-dogfood-preset 9d224697b5d57b3d58be1a1e4a351b85444c50e8 EQUIVALENT
gj4-4-shard-coverage f35d339da56fcce481e40f698981565302f22e82 EQUIVALENT
gj4-deliverables 17425ac3867def5f4122df0a7fc342490feb82ef EQUIVALENT
gj5-5-process-log-utf8 2800e80378a70db70ebc45f43cb9b5892977a7b2 EQUIVALENT
gj5-runs-follow-stop 098debff2fd8f76e6e03b3bff1b65f079c034934 EQUIVALENT
gj6-6-handoff-bytes e5f69ea85f4e72b7a5cff15ea80c208acdca1fa8 EQUIVALENT
gj6-plugins-discover 8226a4be6818f4041d3b4130823e5ff5e18ba75d EQUIVALENT
gj7-7-space-fences 089a4c69ef655bdaaaae3d19bb9c1e942d95755e EQUIVALENT
gj7-tui-activity b69759543ca1a987039678d18fceb7a1221544ac EQUIVALENT
gj8-8-driver-ambiguity 4cc2eccf139331f7e5713bd83b4fc1df0064d977 EQUIVALENT
gj8-tui-tasks aebb9f23496182d28a08ffb22fdc5d37585df202 EQUIVALENT
gj9-9-draft-unicode dbd1c62bedfdb9dc5856af0275e3edb825c73e5b EQUIVALENT
gk1-1-vps-readiness 27afa19cfaee211e8fdc0af3e7081d5a16348869 LANDED
gk1-git aea1e8a10cfd616c460c597c5f3eb1c6a0781d3b EQUIVALENT
gk1-whats-new 8d9e652c675f760fec8bdac95c6086f577337f76 EQUIVALENT
gk10-10-pass-live 6c92f3b82f0f8ba5968fa7ca226b6682807cfd99 EQUIVALENT
gk10-git 34fdec475b9722795fa29b19fc71008560b58675 EQUIVALENT
gk11-11-terminal-hub 22af4a6853fe1a4b03638f1959b991e2103a5fde EQUIVALENT
gk11-git a6c3703ae58e2d37604e4b52dd81b087b51684a8 EQUIVALENT
gk12-12-osc-length 725d9e603c572dd6b6188e37d49fc3881c0c3fb4 EQUIVALENT
gk12-git 40d6a34703284d80186026fae9ddc1d36c3100e2 EQUIVALENT
gk12-tui-moves 61be0ae7a5b8c38effe3e41174a0f72578b0a787 EQUIVALENT
gk13-13-idle-follow 4345f28dc33d2d45fb6ce88c8a7ed633c599607f EQUIVALENT
gk13-worker-uploads 772fc61200783d0d4d6b17005145eb118e663564 EQUIVALENT
gk14-14-bun-upgrade-check fc8e8f7e1e122e083590c738fa43b3a3abfa0efd EQUIVALENT
gk14-lan-reconnect 9d203234240b8b63c0f174fa571697a59db23200 EQUIVALENT
gk15-15-launchd-proof 94eaa0ffe0b96bf44a6886e86aeb6a4a16e6043b EQUIVALENT
gk15-headless-unquarantine 15e983190975fb8a6ff806272f4e1b7b2a6aad45 EQUIVALENT
gk16-16-usage-order 60ac27a19ea7d293bf63382cfe632cda11dd372f EQUIVALENT
gk16-git 3043d8c0db25dc31f775e88e0c5204d68600669b EQUIVALENT
gk16-item-to-review 7206808d519c561c4dc6c902c641e0e7b8f183c0 EQUIVALENT
gk17-17-cache-mode 11b8b85abb609aa93ab73e4c27a3c97f371bdbe1 EQUIVALENT
gk17-agent-portals 511b286d6be643320b22f10e1c2f367ad0d6916b EQUIVALENT
gk17-git a23b56e3d25fde80b28cdd1cc36b91c3d2849edf EQUIVALENT
gk18-18-prompt-revisions 7e6c17ff3d77d0de391a96c34a26e6fa8e6247d0 EQUIVALENT
gk18-git fe97eaef255595c693fe9e24b427f272d731caad EQUIVALENT
gk18-remote-verify 6707a2a89e61b1eafa36b6edcefff1c95942969a EQUIVALENT
gk19-19-plan-lru 7b0b4e22cf8126794cbd363dd463627cc4eb8db3 EQUIVALENT
gk19-git f6702d9189e65794037a2998070021e6661f33af EQUIVALENT
gk19-replay-phone ca446606f958562b9ae74f8eb7fb881af53c64e2 EQUIVALENT
gk2-2-picker-lazy aff3f6c38cad71dbd9c8fb42d731ae525f2ffd29 EQUIVALENT
gk2-child-settled ae10e6605deee5c7d0d0b0c2f01d95791a75550a EQUIVALENT
gk2-git ea26b7b25da532b54d61e12af3576a85daa407fe EQUIVALENT
gk20-20-migration-rollback 785b9b3c5378a5f77e2a07369ccd9e3d3527d9b8 EQUIVALENT
gk20-git dacc7a60900b34ee14b569dc862ef6c2bf7f1881 EQUIVALENT
gk20-quality-setup 2b05c6147d85970bda7fc3ddfbba8e2f1ea31e22 EQUIVALENT
gk21-21-backup-names adf98568f088d661764cd1257d87929bbc61462d EQUIVALENT
gk21-git 7a80a86df3d4494f4d4d6f5eab306398a9a32f2c EQUIVALENT
gk21-quality-plugins e1018107257751f65fa5b90fef9a1d67b0bfa8b3 EQUIVALENT
gk22-22-leak-attribution 472ad2d3dc9f8a0a6faa35dc33598c92243cbc91 EQUIVALENT
gk22-git 2ec617b63d1b3a5468f61d69aab286386843962c LANDED
gk23-23-alarm-delivery 6b558946e471ab7f855c31e8df7745779d78b864 EQUIVALENT
gk23-dogfood-cast fc2b63e29046bcef4d3bdbd9b3d874edf226368e EQUIVALENT
gk23-git eed37cf191bf77274e03ffc105b0930938ca6a1b EQUIVALENT
gk24-24-lock-probe a25a3d18583ced8dc55d0839f38ba2615575d560 EQUIVALENT
gk24-dogfood-mistral ebf99a2257e7125fad4ba81729d321934313b530 EQUIVALENT
gk24-git a9c9c4b3df9c4d248bc21737bc95b69752c80d30 EQUIVALENT
gk25-25-version-partials c99d330993a2430368b46c2ec1cff600285d6c25 EQUIVALENT
gk25-git 33e19555193ebfce2de3eccc081f68b23ea5a995 EQUIVALENT
gk26-26-upload-catalog 82f9c995ff2517773cc1e0c6e3c122bfcccc703a EQUIVALENT
gk26-git 1790f46f71ca1b3b36b00f4370232ee1c1e9e758 EQUIVALENT
gk27-27-scratch-memory 417f03c39d5ea95f27e9b9917f274bec67f94c81 EQUIVALENT
gk27-git f858bd8c32a46a6b5bd77adda675d7f47ef6f616 EQUIVALENT
gk28-28-dogfood-mentions cbf217a99aebff6d589b014f9427c5440a458245 EQUIVALENT
gk28-git 9c9d71646c196c97bde93fc1c1899bfac4c39025 EQUIVALENT
gk29-29-dogfood-reference-task 31763744fc0adbabddb4ebd8311a7ced6d0a18bd EQUIVALENT
gk29-git dcff047adfdc172998c5e808fe221d82f08f27c8 EQUIVALENT
gk3-3-composed-import-preview f47fc676598f87695cb76049195bb212c97d58ef EQUIVALENT
gk3-3-placement-counts 72bdaf1332732fa14287a6aa87ebe77202708c31 EQUIVALENT
gk3-file-changed 11a10384e5959d6471f8c6d3d4e42a04704f605b EQUIVALENT
gk30-30-dogfood-host-inventory 08e72720357f9fe1b579638a7c903d256c32616f EQUIVALENT
gk4-4-generated-startup 920404b7d23237ee9db0814dbc68af6d79cc8415 EQUIVALENT
gk4-git 32acecbfbc41d6ac10a82304bf212ba022ff491c EQUIVALENT
gk4-watchtower-advice ca27538a7ca2a3ca555abd6e84c85dccf8553adc EQUIVALENT
gk5-5-first-config-watch 3764d6483693f077d1dc06c0896c1e592af634c5 EQUIVALENT
gk5-git c0b63c7f51e85460f86f07d1104a0d0167ff57a7 EQUIVALENT
gk5-goals-advice eef1d67118205683ce2c33d160eccd40b16edfe6 EQUIVALENT
gk6-6-compression-bytes ce449837cc8076fe034042ac4089f5ba0db2a7d7 EQUIVALENT
gk6-git 638148200e2fb3b686211b5db7ddb2994b27f01b EQUIVALENT
gk6-memory-rerank c7ce5ebe9e0c58af7c0cab3209ee61d10204d263 EQUIVALENT
gk7-7-ops-profile 0a509f7b9f0708240fa32b4468ef63b241527cbf EQUIVALENT
gk7-git 5d4156053e4da1b56836860b4b651c7a8eae4555 EQUIVALENT
gk8-8-alarm-state bdb4493523d62a5df4be30a32da9c9f0314f1e59 EQUIVALENT
gk8-git eff0294838abd8852f4c87b7e2ae0e81042c20e5 EQUIVALENT
gk9-9-vps-tls 91c5a916804ad262b0230b3ef43da90de812f485 EQUIVALENT
gk9-drain-streams e9b091a3ed4350289efa549261a355d201103937 EQUIVALENT
gk9-git 03264bbffa647296884d4987e0e20a3c25011a1d EQUIVALENT
gl1-git a5369a8eb482f198a3c97d2c98315f63dd5b6c52 EQUIVALENT
gl1-idle-sessions cba96b2bcc6536d47a4f6e3311090b0098228b21 EQUIVALENT
gl10-spaces-panel aef7d1e4bced33c1d4569bb8be640e4987425f71 EQUIVALENT
gl11-do-alarm 262bf4050d2891900ee83e33a00446a60bfaafca EQUIVALENT
gl12-usage-contract e3f4b0a511c4359685d2fa391a6438af4ae4122c EQUIVALENT
gl13-bun-serve 5fe7611ea0fa785dca9e3220411c3bef0d88f451 EQUIVALENT
gl14-storage-do f4e2b749b99362ffe54137e035804eeb5eb0d25d EQUIVALENT
gl15-otlp-jaeger 599e0e78204a612b8e4f1a1a910f24b854b1b9c3 EQUIVALENT
gl16-secret-service-live 9908038db108c953157690758a670ad40955fcd7 EQUIVALENT
gl17-keychain-live fff46c2f03cddbacd8e6d5e3cdcb39ad5d396afb EQUIVALENT
gl18-claude-hooks b0e93033c38bc05599c2bb2c5e6c2b76ce951a29 EQUIVALENT
gl19-tui-tmux d16473d5bcaf23cf9dfc48b90d3b156cb1821a7c EQUIVALENT
gl2-git 02c977d27a98a3ad92bd428abfa127ccb54c58a6 EQUIVALENT
gl2-sandbox-cgroup a5590e6d64d267dad4e1a10ab37b827fea7c156f EQUIVALENT
gl20-cross-host-bench a99eba01689c2d1a9b6ab969d0b7d7e256589872 EQUIVALENT
gl21-quality-tui dd74682cf8bb198a08564f314547e699291597fb EQUIVALENT
gl23-dogfood-presets 7e04abe5cc5a4ba46e2389357d30b31db1e85b4e EQUIVALENT
gl24-dogfood-marketplace e50c504337f8980cd31f90b798439b47b264b0d9 EQUIVALENT
gl3-git 8612d58cfebd36b7c4f4130f8cf41bc866ccab63 EQUIVALENT
gl3-risk-advice 1e03b336614d018f80b148f56d8435597cd41fba EQUIVALENT
gl4-git 590a8faf0f839b7fb6b4746e05e244819fb5e265 EQUIVALENT
gl4-urgency-advice 02ae7b0e3402a93a85faf9263851e16b3a7b9fb4 EQUIVALENT
gl5-readiness-advice 7b3780dafa7675658e16e774a78b8ac2ac786b64 EQUIVALENT
gl6-supersede-advice f6b94a43391cf6fc1db5e2eeb23f8e6067ce77e6 EQUIVALENT
gl7-tui-backlog 71f75ba7694883ca7c95632a1841bce7e35a0701 EQUIVALENT
gl8-tui-triggers e37db0186dcda5c7101d9d13b1831ac99cad78ce EQUIVALENT
gl9-tui-goals 275d323c3039354a188dbdfa6efaa616907bb736 EQUIVALENT
gm1-git 9d40d6d88d7e6e1825ae15eb348bf30b72189930 EQUIVALENT
gm10-fleet-limits 027c258f02dcb44987d2b8bfd8fbf1d9460f5d70 EQUIVALENT
gm10-git 06bbd974c62775770b0af5a96868acdbd604d3f4 EQUIVALENT
gm11-git b0ae00d3a488fed48c1b5475038d9ecc7fe7ae69 EQUIVALENT
gm12-10-official-worker-proof 205f107a35926632da26905a6a93657d7d8a3193 EQUIVALENT
gm12-16-partial-archive-retention 075775a268c1a6a640f24a2f62a34c1b6f4167e5 EQUIVALENT
gm12-17-reviewed-dispatch-tick 8057a0aaece9a3e1c43f1ef91682b9e754c14788 EQUIVALENT
gm12-19-hosted-ci-throttle 8c9ed4652c51bdc856740d5779df9809fa25bb3a LANDED
gm12-3-landing-gate-profile 498e49dcdfb7f394a71a5a79c1326c2ae4534995 LANDED
gm12-4-canary-01 deda63022536c5038484431be7f4a2e3811be7ee LANDED
gm12-7-completion-handoff-proof 8c7d9f6a380e0d00418a8042c76857484dc35d3e EQUIVALENT
gm12-9-persistent-fleet-services e792cf16756d2176c178435b9cad866de9189128 EQUIVALENT
gm12-git b3080fb6ba1500566c98bb3cfb9f0e217920349b EQUIVALENT
gm14-git 64c45e1051db48f95a256f9c823adf524b1d84af EQUIVALENT
gm15-git 455bcd5d1d1feae205a837c148397911046bbbdf EQUIVALENT
gm16-git 075775a268c1a6a640f24a2f62a34c1b6f4167e5 EQUIVALENT
gm17-workspace-bench 540c63ca1b4d8eac3763e8201d5b331155f562a0 EQUIVALENT
gm19-git 6705a6a4bc20b161dedb7c032aa930697380a626 LANDED
gm2-git b4b6e73d5db1362f830b42fec9a41f4aa0316aab EQUIVALENT
gm20-webmcp-bridges c46b1b3fd55ad4f4da641983be208f85716c01fc EQUIVALENT
gm21-guide-v2 8d143a0ef968d16d60228b2b5b3b9ff562cb45f4 EQUIVALENT
gm23-tool-search-eval 9873b1d0a413301c9d4a2a6472d9044c841c6de3 EQUIVALENT
gm24-acp-registry 06e3ca001a2207d1cd25cab7973396ca3a641aac EQUIVALENT
gm25-records-bench 92a58757945124b9d6b2746e8a06bcb9d31aca3b EQUIVALENT
gm3-12-phone-settings-dialog 7d49e0982381e9865e54d154bd81938b377231f5 EQUIVALENT
gm3-13-settings-nav-headings a072e381784641921178249a59a86ef7b8d757d9 EQUIVALENT
gm3-git 756db27354d19bc620e2ac447839f8fcd40ad9a5 EQUIVALENT
gm4-git 8db711516c8639cb2d772d971cb79286c190ffbe EQUIVALENT
gm4-portals-v2 0321b24b9440fef682479b207fbf3aca8afe8d3f EQUIVALENT
gm5-clients-v2 1935ff7bc280ad101bc5e708a43f395f88fafe8f EQUIVALENT
gm5-git 20af0be6ddea88db5a0029856eec2b687f0ff48f EQUIVALENT
gm6-git c39cdae4e862bf44e7a4e920a98294dfde34c185 EQUIVALENT
gm6-secrets-v2 6e1a3310d1f5c4796fc9b96ff1e0f0dd5e2e3294 EQUIVALENT
gm7-git 1070fe7d006c8b3034af1e4ca8985506f833c1e6 EQUIVALENT
gm8-git 39005c7899e6f054650cd8aee0759319857f97d8 EQUIVALENT
gm9-git 7208e9acbb399b5cd5feb792dabb50e1428ce6f8 EQUIVALENT
gn1-1-screen-act-human 91d735351bafcc11cf7f9d279d75f4d0ed8496c0 EQUIVALENT
gn1-git edc1996f2ce9e9ad1ef7c0f236da1ce17de47f99 EQUIVALENT
gn1-queue-panel a85d13f97679ab5edadde6b6f44d99b79062e6d4 EQUIVALENT
gn10-10-upgrade-same-version c159de2901c1205e5e998367000c162d63ebaa31 EQUIVALENT
gn10-git 1b3bdf78cf4057f4abb45c5928263cbf89a88f99 EQUIVALENT
gn10-tui-spaces 26753cd39448c2a221efaa8bbddef7f1970a9838 EQUIVALENT
gn11-git ad99894310426092802f55b9f2f7196ae7053aad EQUIVALENT
gn11-tui-members f2e5b5d51c7a51eff7ad078d2d8b6e2c851de0bc EQUIVALENT
gn12-12-send-failed-filter 07b66215275efa6a3ed0aab2dc8363d39926aecb EQUIVALENT
gn12-git 229910637457303bf45a883fc584f6d55c1f3149 EQUIVALENT
gn12-tui-watchtower 47c3c276d168ab7ba3f846f08c548d78d592c582 EQUIVALENT
gn13-1-selector-record-integrity edc1996f2ce9e9ad1ef7c0f236da1ce17de47f99 EQUIVALENT
gn13-10-scratch-sampling-requirement 1b3bdf78cf4057f4abb45c5928263cbf89a88f99 EQUIVALENT
gn13-11-elsewhere-wire-states ad99894310426092802f55b9f2f7196ae7053aad EQUIVALENT
gn13-12-process-thread-name-fence 49ef88b366d43525bfd5795a307170502d03cc0f EQUIVALENT
gn13-13-portable-restore-paths 3f7e5431851835274e45ee79c67a5d9ab217e632 EQUIVALENT
gn13-13-screen-ops-exist e556453c35c28ffc4f0e4da44c022e79f372e524 EQUIVALENT
gn13-15-bestof-keep-validation c5d789fe964fcdf71108ded2b0db8bd48d0efe7c EQUIVALENT
gn13-16-arch-repository-placement bf63226728d97239906adaeeeb1e3da8ec56cad3 EQUIVALENT
gn13-2-cache-global-inputs 3c3e8400a1337e61b51d5c896c12ce62b28ba002 EQUIVALENT
gn13-3-real-web-day-two 9e2f267d540d3d7c95d3cbc46ed9c62841497d5e EQUIVALENT
gn13-4-bound-handoff-preview 21e75a7c64b55d9498687f1fa51522e19e7cf778 EQUIVALENT
gn13-9-external-turn-claim 6cbd55263c3cb812c5d98d7ced803daec771e2b7 EQUIVALENT
gn14-14-watchtower-enter 3089d1698c2e75317b8834aca90b34dda520fb47 EQUIVALENT
gn14-git 4bd11ac6fe132506ea4009824c4bdfbb39f18ad7 EQUIVALENT
gn14-tui-sessions fe930a3f9550d1b743cf873879b34aa2910eb04d EQUIVALENT
gn15-15-traces-decisions 48b50d74644b75b22b48211059241a6086d6e3c2 EQUIVALENT
gn15-git c5d789fe964fcdf71108ded2b0db8bd48d0efe7c EQUIVALENT
gn15-tui-agents e254edad147d6a206963b072476dd52753caa835 EQUIVALENT
gn16-16-triggers-preview 753c0a2ad19201a96bf7b879f8dd2601bf90cbad EQUIVALENT
gn16-git bf63226728d97239906adaeeeb1e3da8ec56cad3 EQUIVALENT
gn16-tui-setup 5d5f0f47d07bfc2eb66e117dcaf1eaf2aff6578b EQUIVALENT
gn17-17-trigger-resume ef493c5e9958711dc3f519b7db0ff578a9e92c52 EQUIVALENT
gn17-git 0dd81fe1f81fabc50d4b8cfcd0cb32b39716f6e5 LANDED
gn17-lan-fixes b426d7802dd13636ce11dded999da048d42f7a6f EQUIVALENT
gn18-18-tui-next-steps 4ab1923d1bd1c940876afb5a1a9188cdfce9f3ed EQUIVALENT
gn18-git 787a4a11925b286ef29d9717d9e71548b8f439ba EQUIVALENT
gn19-19-revert-scope d1c3a34eb15fe88451cbbd8c3849411921320406 EQUIVALENT
gn19-advisor-auto 95acd1287a84f67fe5327d55fe950e2810b8f231 EQUIVALENT
gn19-git b537fe989003b31d943005895a4d46b267c2f579 EQUIVALENT
gn2-2-share-two-peers b2cb525fd37dedc7ee5fbbd054d623eaf4231e00 EQUIVALENT
gn2-best-of-panel 6cbea757c145e07e5bdaf947dec3dcdba82ade63 EQUIVALENT
gn2-git 250f696adfa51758b8c150382c53aaf369204dca EQUIVALENT
gn20-20-spaces-media d1c8458b4edb7f86cc2ecac324dbe548b1392656 EQUIVALENT
gn20-git 68a2c4a07ff0923967254a077f74d5deeb3ffe50 EQUIVALENT
gn20-spaces-coedit 72736e9de706b8e119947e96784796fae2e1af4e EQUIVALENT
gn21-21-url-state-team b7409bb1e016e54c42a4190496d10877e7f645a5 EQUIVALENT
gn21-onboarding-skip 846990561ba42c2bc24ac5bffb82635d3eecc849 EQUIVALENT
gn22-22-problems-refresh 3eed6c0b29e2a8c1aa7518080d95479cda6b8001 EQUIVALENT
gn22-agent-mail-peers 8d166390136d30d5a3e16c4c98fe51c93d132c9d LANDED
gn23-23-budget-resume b70f9eb7602978aa4ff95a82b426c4b1407fa5e9 EQUIVALENT
gn24-24-shortcut-keys 5afb705cdd731e688dae2903104144c41b44efe1 EQUIVALENT
gn24-dogfood-doctor-pnpm 7544782b9613fd73c34fd7ccdd16e14a4700ad99 EQUIVALENT
gn25-25-mention-hold abc0153bc354ccbc99e3fa218fd4463fca592cd5 EQUIVALENT
gn25-dogfood-policies fa210cd61fad7f3f9b681e336a5ec7b1abf5e71c EQUIVALENT
gn26-26-opt-in-settings b80d61949bd9a7e1ddcd4a273274a7e7ec4dfcfc EQUIVALENT
gn27-27-fleet-hints 81ea305f286337f8c1e8e80ef117719a0b7640e1 EQUIVALENT
gn28-28-codex-app-server 21d5def5442d7a46e1b4e7af9f6f61bc1fe9dde4 EQUIVALENT
gn29-29-signal-advice c56af64082fe798d13c810158aaad4b00afc556d EQUIVALENT
gn3-3-team-admin 9498a37b69629315d6355285d4d9af9b42d502f6 EQUIVALENT
gn3-prompts b7157b0079f001d0770f1ecb960e61a474b30996 EQUIVALENT
gn30-30-recipe-trailers b69cb22a4857502177b5303ae11724c73c3e6519 EQUIVALENT
gn31-31-hints-run b5ab51492676a3c24941bc2bf38e70f5413a1148 EQUIVALENT
gn32-32-weekly-receipt 2bd46ffaed1589edd3f89a596a27dfb31c002247 EQUIVALENT
gn33-33-cli-errors c41a05e90812fe6bb9cc8f8492737c95e4a2aeb1 EQUIVALENT
gn34-34-plugins-list 22782c0ba32af97050cbba2afdc2bc1bc912762c EQUIVALENT
gn35-35-backup-traversal 8021327ea517dbaa1a6f423ffeb0aad9c3a19b44 EQUIVALENT
gn36-36-drain-keeps-lines 12c3e18abb796bb6e69bb28a5f01d6827be88b12 EQUIVALENT
gn37-37-check-script f70f7e751125bf7ffab8fa17e43b8fc39b029666 EQUIVALENT
gn38-38-queue-cache 9cbae0a05a773db51a3a6d4018835ef74f1faa54 EQUIVALENT
gn4-10-setup-no-subscription-work ea6c2cbf006918cfa177cafd162c827b449a862d LANDED
gn4-17-mcp-guide-chapter 0dd81fe1f81fabc50d4b8cfcd0cb32b39716f6e5 LANDED
gn4-4-night-exposures 2c228799fdb07b932d9e08d274356eca3637bde0 EQUIVALENT
gn4-git 21e75a7c64b55d9498687f1fa51522e19e7cf778 EQUIVALENT
gn40-40-stale-docs 6497be87dfc72815718e6e116b9c767f2dccb1f0 EQUIVALENT
gn5-5-handback-report c3050e2f6f5fff5e73ba1a87e6075bd596c22065 EQUIVALENT
gn5-git 283a65d47d47a419449b0c079904764acfcdf930 EQUIVALENT
gn5-subagents-panel f6d396bce1bce03aa560a59c4aa3db360522cd28 EQUIVALENT
gn6-6-ui-assets 4d1d0cfc51a01564485408272051e74803f7c863 EQUIVALENT
gn6-git 4ff0c5bed889d61f3cdd1419cb401077555e0228 EQUIVALENT
gn7-7-others-panel fbcaee4d3b30709ecc5fbdb1a437fe8cc3af8565 EQUIVALENT
gn7-git 49b2012f5ea661d8fd387e8da1b092ad18fdf023 EQUIVALENT
gn7-pr-panel df0f4791f244ee0f3cb4b50e0d93ec6a1457eb9c EQUIVALENT
gn8-8-land-cache-keys 47be264ab858431b70c06ead9f4fbfd32881b073 EQUIVALENT
gn8-git 22cba3daddff31a5ebdd9f13d0d3bc8a27bf2fc7 EQUIVALENT
gn8-setup-tasks 8d166390136d30d5a3e16c4c98fe51c93d132c9d LANDED
gn9-9-placeholder-key 93b1f5df71a82aa5f66b38ce0b950a2ef8430094 EQUIVALENT
gn9-git 6cbd55263c3cb812c5d98d7ced803daec771e2b7 EQUIVALENT
gn9-onboarding-features 3dd985ae94944d7d109719dd5d8cf90b7b03f2df EQUIVALENT
go1-pnpm 2068de53863a14094ccbb0e09474f19765327288 EQUIVALENT
go10-pnpm 5908ec0214fef2eff98ec4f785ca639d7ed688e1 LANDED
go10-tti-modes a504007986f330a9ff45fb6f6308ab949d3046e0 EQUIVALENT
go11-pnpm ca7ff0a2d65d997dec0ae8d10823e88bbd3be716 EQUIVALENT
go11-secret-tool-lazy d0401342a10dce0eb47e7bded995c15936fa7ab0 EQUIVALENT
go12-migrate-warm b731a406f225704c831720f2141447d23fb91554 EQUIVALENT
go12-pnpm 29d965517f4a17869e02908454a234f35857c7af EQUIVALENT
go13-pnpm 4eccb35934a6bf8a3f1e99e1427b6449a9fef7a7 EQUIVALENT
go13-trace-setups-own-time 7e5aacbbc360ad7cc12524fa515e6506a69d2094 EQUIVALENT
go14-pnpm bc1355c2de1c68729c5d91033280413d5ebc9e06 EQUIVALENT
go15-pnpm 020292e0e569dd57bde86f54e3fd1ea7db333392 EQUIVALENT
go16-pnpm c49645d8d3ed6f842860b0fb40524fbee7219036 EQUIVALENT
go17-pnpm e03006b4af54c0c1ca5b54277a7a290abb6099dd EQUIVALENT
go18-pnpm 97163894b6b86ac5581438952d0ef50470a7e7a2 EQUIVALENT
go19-pnpm 8cad1d2ecf0c21148c00dc025ed964ca123b6231 EQUIVALENT
go2-pnpm cb1b286bdd18c073dbe9be0866bc5ddc79408748 EQUIVALENT
go2-repl-prompt-lazy 7d5fa17f99864083e003bf64e4747f9b8ee1658c EQUIVALENT
go3-pnpm de18157f08eacc03e4e76f1ae37092f42a274777 EQUIVALENT
go4-hoist-schemas 972802ecfc2b1efa25ad72ef31fe5369c3975e74 EQUIVALENT
go4-pnpm 047c27844f2a693c83da5e154aa2d2c6478f70d5 EQUIVALENT
go5-pnpm 169567dbf4e50d4bdf0d80a429c99af0e6df5b0c EQUIVALENT
go5-source-compile-cache c9606799795d89779732443b17e811832c253a4f EQUIVALENT
go6-bundle-ascii 25ce3d2dad7580be9a48ce521bb00daef7a41f7b EQUIVALENT
go6-pnpm 1df3dec0729fb124efeba82cd67d55aad71c7957 EQUIVALENT
go7-pnpm 5a040ce346d28b2a1ba7b303b5aae97fc0efcf30 EQUIVALENT
go7-tui-first-paint 5d1badc186b33e0387bdd66ae008392aea317c4c EQUIVALENT
go8-pnpm ddbce8fc6bd1f7230e951c32b2214e0d86b65c2d EQUIVALENT
go9-pnpm 0dfcdde21385684c3778a45d6a8e01fe95285eb6 EQUIVALENT
gp1-git ac412ee7e7ea11cdf9b5276b2048e0809b53787a EQUIVALENT
gp1-knip-replay 93feda6348ee142b24f9a2fa3ec09a0d518e943c EQUIVALENT
gp10-git e0e75f586164ef2e609a2b3fd7d463e0b35d5f12 EQUIVALENT
gp10-replay-parallel 6af44acd2c75c79cc55162bed4365621958185cd EQUIVALENT
gp11-deepseek-cache f2ffeb111efc732089a775d22910f8d4da4f4fd4 LANDED
gp12-git 2bc52c1bcb0038cbb3db4a09f44a3a735ab6b10c EQUIVALENT
gp12-prepare-rename e89ba28475b0dc8d623a73f1f43e5684738d3a3f EQUIVALENT
gp13-git 49f56f0244a5a90cca3c643d671ee68e9e473ffe EQUIVALENT
gp13-project-floor a769f9468bbeaa6a269fb38020073c7373389b87 EQUIVALENT
gp14-git 3a46da202c22aa1430f57ca399a42d3b554133cf EQUIVALENT
gp15-git c900c2ab5241b58169bf16ac56af8706e39318b0 LANDED
gp16-git 81da814e83b78046141addd4183d62a1ac811c0f EQUIVALENT
gp16-question-verify 169688dac08e7c2427e0195e43f914080c73a3ff EQUIVALENT
gp17-git 1cbc61793f1f0109aea7cec62d58f7093e8d7c96 EQUIVALENT
gp17-mail-read 215b553f96e4b2457bf4767e622458911e105b0f EQUIVALENT
gp18-webmcp-reload f86ff72ce1fff30405282d13dd14ad124438bfd6 EQUIVALENT
gp19-git 0f330ec91a9cb852a9330fc52f0aa84f76e440a3 EQUIVALENT
gp19-old-worker 908c270eba402b9bbba49aac2366f98e34e6b95f EQUIVALENT
gp2-git d9f47ac768b79ea507919f1f1f7645e053a98266 EQUIVALENT
gp2-knip-conformance 9597fd45cfda3245179b32b2f33393c2c790fe72 EQUIVALENT
gp20-git 1f9362dc841c42f86fc14bab5b39ce14e9d05bbd LANDED
gp20-serve-manifest 72533ed7ede80aed67e19b4e459a36887c4df92d EQUIVALENT
gp21-default-tui e27e6a7ff4f8690a626725bf877136289fc9e27d EQUIVALENT
gp21-git a96d5c876e3473855c4f345f995aec84eaba8e05 EQUIVALENT
gp22-git 2637764e401075681009d88d77f80d1bc380207e EQUIVALENT
gp22-scene-frame 51616da067eb53612b7c709624be61191da20069 EQUIVALENT
gp23-tui-plan b040fd620ef2b219b6bc4a2016801918700855b0 EQUIVALENT
gp24-git 413c13649942560b2326ed592fd8e56415951020 EQUIVALENT
gp25-git 2f41de5eaeacec7812e3056caec96af9720562d4 EQUIVALENT
gp25-tui-policies 19a54dac4ce462ea47ebd6521fb042369e83eba5 EQUIVALENT
gp26-dogfood-tasks 088f9ca8b099ebadd2c48ae096edafe26e3e158a EQUIVALENT
gp26-git 3fc9715bbebd023560cd2e56376994b4e2c08601 EQUIVALENT
gp27-dogfood-linear 2cbe2e78f0a26ab876d598d9ea2d0d8419b1692d EQUIVALENT
gp27-git f0d2c9622cb8d9610c90854800d4d513fb2bcb4b EQUIVALENT
gp28-git cbde1d9790801e4735b22e60999da8cb3bf67113 LANDED
gp29-git cf7ae8d9c086f8c2ee626a501862acfd9416ee4d EQUIVALENT
gp29-quality-tui 661cb75c0a02fa0f716b76e70dd136b6de0982e0 EQUIVALENT
gp3-git 56b7ef6c91e8007aa2d5e5c8740ea7aeb731422e EQUIVALENT
gp3-knip-checkpoints 99511fb35ab8a2e29830c401213d464a73c444e2 EQUIVALENT
gp30-git c85d5341d4e4cf841644d33776e47a59f4da54a4 EQUIVALENT
gp31-git 84be5331839c30a650f576429d5c14c11901ae1f EQUIVALENT
gp32-git 55be67d1978178ff50eff147968ef72de11a5435 EQUIVALENT
gp33-git ae248f6f2f280fff4594f4eb77d39a94d6400f1d EQUIVALENT
gp34-git 0d50e1ad7970007504c7bd7fe61e8ca126426ee7 EQUIVALENT
gp35-git 2ee3c25d86070aeaa513e1512d18b4cff6ec0add EQUIVALENT
gp36-git 136f297a80ff42f0dd34478c0521633e163730bd EQUIVALENT
gp39-git 8b4812f6adf2b690ffbc22d4cb3955c17cd713d4 EQUIVALENT
gp4-git f0e08b83c48d5b7c5c3f19a0176ce7927fa0a33e EQUIVALENT
gp4-knip-sessions 40ecbf26eec4238d0145a32edee70741e5122dc6 EQUIVALENT
gp40-git 23e292370afdf926d5d8105ca9f3e2e1fc8486f2 EQUIVALENT
gp41-git df4053e75a9a1be5c4c07e1f7d77a231a66beb92 EQUIVALENT
gp42-git 2128cbd023425c9e1daad7cb58714ce33b680f58 LANDED
gp43-git cd4e2abe125b279dcd7de5a8280cd0bc91b02f8d EQUIVALENT
gp44-git 9e11f27a4799e3e4ce2540a0de3b00a069e7b1e0 EQUIVALENT
gp45-git 4e05eb5171e151f956b2ae37034f332b37140bd7 EQUIVALENT
gp46-git 570d3a193c05c13dcdb7087340d9b1fbca09b07c EQUIVALENT
gp49-git 63e555cde3f7a2b5bff63f4d59b97c74c90e52db EQUIVALENT
gp5-14-checks-select f186c2dc2020f79bd36a8db9e136a2bd7a46ba74 EQUIVALENT
gp5-git c88940048a8e831922abd4c93a2378330adecb56 LANDED
gp5-pr-checks-head 3612f890c5645be754a04ae5e37d2a59b6c92893 EQUIVALENT
gp51-git-landfix 4d8828af2715046598b5635b64cfd03ef269a598 EQUIVALENT
gp57-git fee0c6525ecd506bde7b1618758adc9a69f9d17b EQUIVALENT
gp58-git 2aee775b5152de52391b2e542e9ba578f3e30bf6 EQUIVALENT
gp59-git 7994e1f28dc4c6ec9410ae9d1f634bddd8b78b7b EQUIVALENT
gp6-budget-oneshot 0d35b48d0f3775563c529f0bde5a5621bac2865a EQUIVALENT
gp6-git 1907a6339a067f05107dcf1d3a7748e2053006db EQUIVALENT
gp6-reserved 4757fd4503780e6968802c33e2561c2631985889 LANDED
gp62-git f4fef31259f7ef0682d92b23be77dcf6391ffc09 EQUIVALENT
gp63-git bb930ef489c06b95fad5e6347ac51ce3d9c25962 EQUIVALENT
gp64-git 8f15d4ddf47d56137bacd885fe23a3a1ca555d22 EQUIVALENT
gp65-git 175faf202a2897f695eed0013ecf7ed9d5c1a80a EQUIVALENT
gp66-git bc01848ebfd9a1f862c3309e1e9af0c44b56e28a EQUIVALENT
gp67-git 1a82502ed77f9526b27b86030a784d19dbceecf9 EQUIVALENT
gp68-git 521235f5a06cad7129d105026d706a2ed93671ea EQUIVALENT
gp69-git a36d8f03ef7eda3ada23974173dce8e761cbaee9 EQUIVALENT
gp7-backup-stream 5055567464d734ba11060da5d85281ba9e557508 EQUIVALENT
gp7-git 53e5f1d6ddc8038192cf83909c3b07f8c697bb53 EQUIVALENT
gp8-git 7fc03f0a2021b126ae08c5fb95ab89ece6ffadbd EQUIVALENT
gp8-recipe-trust 6f3b5e3c9ac2d6d502bde2263e1e08efe1a3d7eb EQUIVALENT
gp9-approval-review a147c3ddf61e8f84f875bc29d8b7c43182d17881 LANDED
gp9-git df208abb09dc187667284142d02da4f147f2aaea EQUIVALENT
gq1-god-plugins d610eae7a25c39c8a606ae12f0e4a86c30fcbbee EQUIVALENT
gq1-ratchet-calls 27f3f2f7727a28d796ab91923de98a42a2810d3b EQUIVALENT
gq10-improve-advice ef2a7128a409e444095d173441c3533efeee71d7 EQUIVALENT
gq11-handback-advice 82ea21d751bb2587df97ffdc466506a20b71e9bc EQUIVALENT
gq11-system-leftovers f7c0f4a522ff01d93cdfe0d718fadee2d73ae006 EQUIVALENT
gq12-21-vps-memo-inputs 98afbcd65b52055a83b711b3d44adbaadbf31987 EQUIVALENT
gq12-land-cache fe797d50d6c4b92ea0be93eab5836980b3eeecb1 EQUIVALENT
gq13-queue-cache 8d27f5baaa654000b70e69e174a1ee8e859dd0e5 EQUIVALENT
gq14-cache-enroll f9ed1e8bae4f084ade36776239b24cc26432d460 EQUIVALENT
gq15-runs-error-tag 987bbd2d4ef4bfc133759b02a60ae14fcbe859e5 EQUIVALENT
gq15-x 1917786cd18ba059b38f21b22136d3abd57b2277 LANDED
gq16-cli-dead-ends e075ef1f2e3d5d155a315e65206b233e24d0ad3f EQUIVALENT
gq16-x 1917786cd18ba059b38f21b22136d3abd57b2277 LANDED
gq17-decisions-registry a796f024e26c5e27430ec3cb7f7b9432c80a78b5 EQUIVALENT
gq17-upgrade-swap 1fe07d0e59487f159fb1ed627e8563003f19c8d7 EQUIVALENT
gq18-web-sessions 1b89e95af283004b3239e71c3414a73b002aed74 LANDED
gq19-provider-template a3ffbac5115b74c3d79437529dd2e55c3922f000 EQUIVALENT
gq19-sandbox-hint 2f273461dd5d3d1636e6967862a98fa22ab5aa15 EQUIVALENT
gq20-plugin-requires 0c3e19d0c491741dd521dd468197826fc0fac47c EQUIVALENT
gq20-timeline-keys cab3a0d384f1f5c0f89cffe48fe2fe0084de8f25 EQUIVALENT
gq21-requires-install 3bc6ccc3c832ea6d187b4bce5f48632521b1fba1 EQUIVALENT
gq22-harness-federation 8cf7ebff53d2c5a6214ad64a0377af7591778f57 EQUIVALENT
gq23-serve-restart 4f32cf587525350a9dbc6944de79e0bd2e09600d EQUIVALENT
gq24-quality-web 5230c74de88ce3ebe2b59b90e40d34bc3ee95784 EQUIVALENT
gq25-model-proof 8795def64efee7ff515987201d4c27e3e27facea EQUIVALENT
gq26-test-remote-numbers 11083904cb675e8148573d6cc8e70028c5ad4544 EQUIVALENT
gq27-thin-client-boot 2e9b2e22834c06151963ccf89f785a9948aa5bf6 EQUIVALENT
gq27-worker-awake d22ac5f3ae17bc9e124c9d473dd8dd943cc3e305 EQUIVALENT
gq28-carry-redact bf6e900708565a62df0a7adb1fe7fc1e86f8b938 EQUIVALENT
gq28-fd-guard f64aeb6969496b9f8c92736cadd56a2f6ce1cb17 EQUIVALENT
gq29-org-reporting 74c67cfc2b3fec4a4d6b1001343ad6589c272ebd EQUIVALENT
gq3-tui-keys-controller 8625778050c1795c1c68aa77b1efa9ca26d72364 EQUIVALENT
gq30-org-hiring 486e52e97177c53a6f197bd32aaebedf5edc9e39 EQUIVALENT
gq31-q15a-pi-protocol 37e9026d405ebcae9aa81c73899b7929b8e6f930 EQUIVALENT
gq32-q15b-pi-runtime 7f7a457ce3dea5ee4740e820b1e30ec3400e63a2 EQUIVALENT
gq32-vibe-billing 3f15db35c26d71368c1d89d851bf6125090fbee5 EQUIVALENT
gq33-browser-panel c4a5564b407b9c748fb83f24ba1a8c1c3fbd188c EQUIVALENT
gq33-q10a-web-holds-part 8b1b28481e6091159da51044644a608603774c3a EQUIVALENT
gq34-browser-research 8595a8945dff251edeeef241ddc8eaa97a2b87b1 EQUIVALENT
gq35-8-sign-in-requests-read 3ec8224319cbe01539d4e307bfa500abbdd2b064 EQUIVALENT
gq36-9-replay-input-end e110869af2c56e16d1396a1ae32186abaf269483 EQUIVALENT
gq37-17-settings-close-target 02e343b04495b91723d47d7e5855bf4078b0ccc4 EQUIVALENT
gq37-payload-compression 899efbc09c7afc787d5995fe9e9de702f385cb41 EQUIVALENT
gq38-19-problems-hint 7ae84f37dfd673e717a04cffd8c9f88deec86a0a EQUIVALENT
gq38-tui-first-frame 88c4b7991eac434342fbae77080d26778233c337 EQUIVALENT
gq39-21-backlog-off-vs-failed aa7a5e19a8c3cbb79a6b599f26ccbf5492cae99b EQUIVALENT
gq4-web-palette-controller e698d4a750e6386bb8afa3c63bc7bfbcc582d6b9 EQUIVALENT
gq40-22-activity-failure-next-step 134b2ad9319074f6f34ede919c69f6cc5a01af17 EQUIVALENT
gq40-x 438d55521c697ae27fa34df3d983c45b62323093 LANDED
gq46-14-landing-queue-read 4efcf102f0f30ba49f51238292b6e676b20960da EQUIVALENT
gq47-15-session-expiry-read 2b50bf8ae40269775c01698892f243011c34e95d EQUIVALENT
gq48-16-nested-setting-toggle 719dd09a4a536878e659e86a1c1b76da9e972eca EQUIVALENT
gq49-17-replay-picker-retry 99b5ba418dd5d71f05cb491627203458bc258a68 EQUIVALENT
gq5-url-state-check 063da9596af8558fe6127d8446f06ffdd6343871 EQUIVALENT
gq50-18-process-log-empty 9b7991fc24d35c7f18a898e06de37189babc8f13 EQUIVALENT
gq51-19-device-match-code de742e220dc20a2de6b45a812299fa8db1b56021 EQUIVALENT
gq52-20-members-read-states f6e0de8cd403b808472dfc16800d1bed880cf6d9 EQUIVALENT
gq53-21-shared-draft-list b3acc7edb0d298d064f907607c003d1eb2892750 EQUIVALENT
gq54-22-replay-seek-a11y 4645f4318380065403c7f0d0754242ceaebdf331 EQUIVALENT
gq55-23-account-quota-words 2d054e11acbdb6bb17313794057d142692254c94 EQUIVALENT
gq56-24-health-hint-width 43131c624c8408d338392fc25a5bb7855e83fb1c EQUIVALENT
gq57-25-checks-receipt-identity 72ee1e8d7e61546f22772caa95dbdb79e512b6bd EQUIVALENT
gq58-hot-swap-draft-slots 68f039405bc892127ead731ef6b6920e5a871b4f EQUIVALENT
gq59-side-chat-ime-enter 553acf38524b8fba73c150ee475e9a04ae5f38e6 EQUIVALENT
gq6-plan-steps 101e7a091ce16e1567ef90721246f0be9e53c038 LANDED
gq60-provision-list-expiry e1647e5a6b8b1b265c4b9bd76f0658be882791bb EQUIVALENT
gq61-team-repo-default-port 99bf32608c0fb99f7b1313ab319e0a48b8976da6 EQUIVALENT
gq62-team-trailer-block 1bdd26cb07a84554a748a56449d97fecc42f27b9 EQUIVALENT
gq63-fleet-convergent-delete 5089c142bd52d8fb1fdc5c94e3ad655270d8e4c0 EQUIVALENT
gq64-8-fleet-cache-fit dc26d9ee445da17573f0bd73aa5331009b06f265 EQUIVALENT
gq65-9-shared-server-env-boundaries 8912b7336a517e46c10c79b0722525b613ac4da9 EQUIVALENT
gq66-10-shared-server-home-key b7afd473fcee5e91e7861b521cf3a16bfffb367d EQUIVALENT
gq67-11-replay-interleaved-unary cecd08a138727dedef215a3c9b080fc0ce110bf4 EQUIVALENT
gq68-12-dock-close-focus 616be9edcb5613e91dac18065762c630c185a1e5 EQUIVALENT
gq69-13-checkpoint-patch-stats 986b91ab92c82af5a1b45be9d863f40accdf72c8 EQUIVALENT
gq7-plan-from-todos 66b8e4abc1899b715bc82eff561f30acdd8ec211 EQUIVALENT
gq7-quarantine-panels 811b9d891fa2aea432bcf072078eed62a61c6b23 EQUIVALENT
gq70-14-review-diff-filename dce76fc3a20e574a86105d7952c8c6560c57d992 EQUIVALENT
gq71-15-trigger-structural-json 3f3bc03dd322207a046199273be3073117c7640e EQUIVALENT
gq72-16-draft-future-cursor df82d8ea3bef32a2893b69b7e95d99d56b27c438 EQUIVALENT
gq73-17-requires-binary-kind bb1011521c0345fc9a973d752e4fb7226e87a7bf EQUIVALENT
gq74-18-presence-live-watch f92f389338505d4635ffbb88a8e5381f5c077326 EQUIVALENT
gq75-19-lua-empty-error-list a812daa4deb86331267c7427a02ea87cbb8ad692 EQUIVALENT
gq76-20-sdk-ref-escaping 61d2ecb88916310ae8da55b7263d902b08e61ac5 EQUIVALENT
gq77-22-cache-same-tick-eviction 8b1fc51600231407fd8a2f1c5af4b583a6ec56ef EQUIVALENT
gq79-24-judge-whole-verdict abff0decdf2c7c0820070f5911331d45ef7f4035 EQUIVALENT
gq8-plan-judge aa36f8d6fcc561315c1a0636697c9099d04b9e41 LANDED
gq80-26-bounded-output-unicode 777e1381b348a903793fad7ebc81de924edb1530 EQUIVALENT
gq81-27-builder-config-quoting 3c71959673fa1521c8dc2c22046708ad71391846 EQUIVALENT
gq82-checks-registered 5007a87922e12354b5926e233ee9ade31e939c9d EQUIVALENT
gq83-tui-screen-rules 2b2803e900cb83901f792042d371d6af989e1e65 EQUIVALENT
gq84-wiring-proofs 3b14a48dc17706c4e4eeba5d06208480b053a683 EQUIVALENT
gq85-panel-palette 2b1274c5eef170e274a2ff46a07b160997f6ccdc EQUIVALENT
gq86-settings-hangs a86235e00c79fd3dfdd48f0eb7d102f9ff71c7f8 EQUIVALENT
gq87-served-pairing f8a62a658ce37c0c88d5c3c738d4cba6929683a4 EQUIVALENT
gq88-quality-short-viewport 0be8fef490a78769c080d6e130b352944a50beca EQUIVALENT
gq89-plan-next-step d0bb6d3cd99d5a01b3d2241c03b7facb6bbf310e EQUIVALENT
gq90-ready-disclosure 5e774828970ff20724e7c24ecb20e757c870abaa EQUIVALENT
gq91-28-dogfood-notice-once ba627a0e510e37c245b7dbafeb30e9490e570925 EQUIVALENT
gq92-29-dogfood-guide-membership 59f735c4b98356cba185dd6573011c7e5deae994 EQUIVALENT
gq94-sqlite-aliases 22e18561ba8877afd9a58ab9a0319a602e27474a EQUIVALENT
gr1-git f33a4cd6aa03e436d45721734fd7a0fea5fd37f7 EQUIVALENT
gr1-knip-watchtower 0499675c30c49807be5024472489fb0ce41ec8f0 EQUIVALENT
gr10-git 319152c7c3e35c416286fd802e1fe3fb348bf2ef EQUIVALENT
gr11-empty-keys da81f556de9205c33f049d084b2f933795249180 EQUIVALENT
gr11-git daa5778fa04524d26e359a118166ab89fedf06da EQUIVALENT
gr12-git 2c22f0b33d3f9896f0e252cb064f7d005f4baefe EQUIVALENT
gr13-git 53cc61babbcf5b9627614c2710b88e1d5063c931 EQUIVALENT
gr13-userns-refusal 02ee7908fc013d5ca51d27277bbf31c778ff4a4c EQUIVALENT
gr14-git e6943731a1552306ce7739ebd23ff105daa7b384 EQUIVALENT
gr14-hostile-helper 743b1e3dcfcdcf332a15b278fdec3bc8b3f768a7 EQUIVALENT
gr15-flow-relay 68ea9c8f2770221f80958ffbe7a2f9dc9d891b5f EQUIVALENT
gr15-git 64ef4ffe86b9319b09a7d65dad611e4f1146cc78 EQUIVALENT
gr16-git f5962d29da950cecaf5bac0f32ceae56753f6aa3 LANDED
gr16-remote-quota 41e3714632d156c7a23f121b5543347273a93def EQUIVALENT
gr17-git 87a52f18e0fe622ec498fdb1142a31cf03fdb4e2 EQUIVALENT
gr17-sandbox-darwin af2f96f2ba5ff02b8afb2ee808cf7b1c00828ebf EQUIVALENT
gr18-git 81200b949f8773bdf60b0dbec9568d649b33800b EQUIVALENT
gr19-git cf52db500eb09b82beb057338509f192ccaf5a9c EQUIVALENT
gr19-tui-holds 024fced419e9842e682d8abb2eac982e7807b7cc EQUIVALENT
gr2-git 5a7fa0a0a4c29f800207a6327a7b19de205fe3f6 EQUIVALENT
gr20-git fb8e3903d10d987a1a6973171d0aa1371a1cc371 EQUIVALENT
gr20-subscriptions 82e8e552c7b762bafa39e7985a6ddda07222eca8 EQUIVALENT
gr21-git 7fca216ada59761adebfa207f0049485eaa07043 EQUIVALENT
gr21-retro-wake b6a0384ebde4407afe87aa149d69c099a5867f79 EQUIVALENT
gr22-shell-trailers 6f7d394e9cd5ec0300248c6e268d0d7243e189a6 EQUIVALENT
gr23-config-scene b19a902095e24d9dbcb2337968d8870f9481ce4a EQUIVALENT
gr23-git f2578b2b18b21d69e107bd7ae6a087969c7d33cd EQUIVALENT
gr25-jj-pin 7e4cb665db1a44015ba4bc2b9785946e316acc7e EQUIVALENT
gr27-dogfood-knip-memory 11043a6f52e8cb695cdf3e923d68c0f619f1af4e EQUIVALENT
gr29-dogfood-skills 37994aabaf367e61247537e3eb40b27401bb699e LANDED
gr3-git 31c7974ce594b10c8d276a1889025cba8aab6bd9 EQUIVALENT
gr3-knip-ui-control f49e0d392d8130638c0d585e8d4a6ef9039ad121 EQUIVALENT
gr30-knip-code-intel 3cd2a2391708e92bd189fca514db319e38800518 EQUIVALENT
gr4-git 2d6e50508ddfd9eefcbe58225127b8bad40f7661 EQUIVALENT
gr4-knip-evals d0ef289e1dcee37c615e3edaf8dcf7bcb5bce38d EQUIVALENT
gr5-cli-deps 92f83579895d14b0c375196ed9d506b5bb5d1abb EQUIVALENT
gr5-git ada2fc3d5c1b46c58a32b700be9725c8b51c57db EQUIVALENT
gr6-git bc82e9444bd188bf8d1a357dc6c90aa6444b7140 EQUIVALENT
gr7-git db75de278ac10c3abea889aa67055be2095ec89b EQUIVALENT
gr9-14-vibe-gateway-error e6943731a1552306ce7739ebd23ff105daa7b384 EQUIVALENT
gr9-19-confirm-quota-recovery cf52db500eb09b82beb057338509f192ccaf5a9c EQUIVALENT
gr9-22-reviewed-order-handoff 197f593c4bf1020d431ce62d405c0a7bd6af1165 EQUIVALENT
gr9-6-timeout-evidence bc82e9444bd188bf8d1a357dc6c90aa6444b7140 EQUIVALENT
gr9-git 7fb6e2c25f9b89126d4afd3d5c68e7bab1fe5626 EQUIVALENT
gs1-git 5227d69ba822a9b12dd488424bfe7b9e6d664b35 EQUIVALENT
gs10-git 4278a7f44d13799d63393e4414a6c6b0ae7297ca EQUIVALENT
gs11-git ac2fac1214aedd19cbab1d95f9b1809e1576a7f0 EQUIVALENT
gs12-git f4bdcc9d2c476af11fd3d57a52b7993c9b4c18e6 EQUIVALENT
gs13-git 2fd806e5b0a3c4e7d0308ab92746cba01f58cbae EQUIVALENT
gs13-tui-bestof a9f21b818b4ad23c364f3755cc215257454ef3fc EQUIVALENT
gs14-git adfb16e29fb2d29ed38e61c3dbe660e779de4c6c EQUIVALENT
gs15-git 7b355d520496a9ee1f6f66fd2d292eeebeda9aab EQUIVALENT
gs16-tui-pr 7af515e874a3be0bb932b5d6a7af672b4b0309a4 EQUIVALENT
gs17-git d2b6baf0eaa32330b68748eb6172896b86247317 EQUIVALENT
gs18-git 13c2f37653f60b942d850cad37e466dd74071f21 EQUIVALENT
gs2-git 2cb894e3c4cc9ea6c4dcf18dc990e78f2542d5bc LANDED
gs20-send-failure 1ed873a526cccad408035196622d2fba619d6f90 EQUIVALENT
gs21-mention-root 97936c579db41188590d0ffeade0da1d0f1258d6 LANDED
gs22-composer-selection 25df65ae2e9d0380eaca3ddd7127faa66fa4237b EQUIVALENT
gs23-tui-purge 438d55521c697ae27fa34df3d983c45b62323093 LANDED
gs3-git c7afc9a231b79d9f3d0dcfa384d74e61e2364668 EQUIVALENT
gs5-git 242e5486d75b92e70febd7f181127b795548f623 EQUIVALENT
gs6-1-changed-check-record 5227d69ba822a9b12dd488424bfe7b9e6d664b35 EQUIVALENT
gs6-15-elsewhere-mcp 97d47ba730794bc7ca84a3e2b74c602765853bc9 EQUIVALENT
gs6-16-lan-bind-credential-hint d064bbd4e84e2ac72253010890b010a523031148 EQUIVALENT
gs6-4-select-gate-bench 625db3018e04fbb9ad8639587fd5c8f27cbb1bd6 EQUIVALENT
gs6-6-external-thread-model 78bc35310b078e05b8a02d2bb9e98b9de2791e5c EQUIVALENT
gs6-7-vibe-subscription-default b2e3241bd3c3e97c76d0249e0cd8de79ff1e69fe EQUIVALENT
gs6-8-tui-thread-model-choice cd98a5f12144ebd5fcb6e70bf26dff3a9f0f6792 EQUIVALENT
gs6-git 78bc35310b078e05b8a02d2bb9e98b9de2791e5c EQUIVALENT
gs7-git b2e3241bd3c3e97c76d0249e0cd8de79ff1e69fe EQUIVALENT
gs8-git cd98a5f12144ebd5fcb6e70bf26dff3a9f0f6792 EQUIVALENT
gs9-git 1bb2ebc3d43e8151d96357a97f2d408a86fe62c3 EQUIVALENT
gs9-plan-step 9070c5290920322ebf735c58805670458b15323d EQUIVALENT
gt1-1-device-ceiling 42588bde4740724556d583a705b9f09a3dec2e2b EQUIVALENT
gt1-status-elsewhere 850903913cdd8798fc90fc6d56c6193ab0d7ae93 EQUIVALENT
gt10-10-chat-budget-ids 8e3fec8723166ce8c72fe9eda7c5ab3a9f665804 EQUIVALENT
gt11-feed-presence d7d77dcfdb3396109fb93d247ac39763ad0bb834 EQUIVALENT
gt12-team-privacy b388bde5d7bf43b2c39074007f64d504500715c5 EQUIVALENT
gt14-team-notify fb8f65671af6f703fece1b008a1c6b679582cc35 LANDED
gt15-web-team e48376dd43668b415d2fdfabc3b052591ea8d433 EQUIVALENT
gt16-web-elsewhere 8c1acbc08f94371fda26ebfa1d89ea2b78c4ceae EQUIVALENT
gt17-tui-team d22cac5d5a3756e0ebe131910f6b0320b6f2e84c EQUIVALENT
gt18-team-story 8d166390136d30d5a3e16c4c98fe51c93d132c9d LANDED
gt19-x bf538308d49d16cdda8487d0c8b528dde58f0bd6 EQUIVALENT
gt2-2-exec-spend-admin d3ed580993d3c2f21d306dd72c5b23a6b8420930 EQUIVALENT
gt2-fed-cached 8812f47f1168b64b721a06ba895c70c7df21dd10 EQUIVALENT
gt20-x 674e2afa037c2fcbe5f86ce44cc4524d290e40b5 EQUIVALENT
gt21-team-shares 06bb81d21e02982ac260b2a312552d685e90cb47 EQUIVALENT
gt23-team-invites 80e1746d2640376c1bb2f0eec1e079004fc1e768 LANDED
gt24-members-requests f03ebd6a7a74187e013a7eee9746f6fb74ded7c4 EQUIVALENT
gt26-feed-cache 71e1b6fa707df8178c1e163c92208ebd0789d733 EQUIVALENT
gt28-chat-policy 7763575e529c5cf3b6bf39088ec6d8cd87467411 EQUIVALENT
gt29-chat-budget 1999eb8e23c8043d988bec571dd7e0ac58d67a91 EQUIVALENT
gt3-3-team-peer-identity 8839211f09fae5f2ed2bda9a9f4e3c2428eebeb0 EQUIVALENT
gt3-peer-timeout c20258906f9f791c2fe24695fa8d8ec01fdd0bbd EQUIVALENT
gt31-discord-interactions ef4dea7c3d7425b93f2dce6826df39bcf6786e52 EQUIVALENT
gt32-chat-channels 01bff45eb6807e2a350e26b99361d99d62039b7e LANDED
gt4-4-members-human-only fbeed7aef8cb08615a69f73111f583f6b87ebcca EQUIVALENT
gt5-5-web-approve-decision c1d1b28ee8ce8624be481e125216d9830ecbf08d EQUIVALENT
gt5-feed-bounded d07e9583e59225b15f2b3cb5cd1fe7699a8cfea8 EQUIVALENT
gt6-6-questions-answer-person 37a15afa2371377fe494ce23ae1ff1607d8445a9 EQUIVALENT
gt6-roster-v2 45a46a2471abfc19f0cbbaa5d397cb16facac441 EQUIVALENT
gt7-7-screen-decisions 73c8f695d5d6ea7852f11c19b92762eb7c24f73c EQUIVALENT
gt7-team-link 8d64cd340e10abfa7ca9e17b39fecfbca565388e EQUIVALENT
gt8-8-chat-guest-grant 638d26527e9edeb3d2e780560b201fb22cfb3c66 EQUIVALENT
gt9-9-chat-speak-as 823503b5bedd66112612deef96309eed3b0369fc EQUIVALENT
gt9-team-admins 57d41ba6694ed8882433a6fde9359c79cc6f22f1 EQUIVALENT
gu1-1-screens-place a44ad8102102a44cbc5829f6a3ac9339e8f570a8 EQUIVALENT
gu1-git 8ee12aea208e7c621b4bb9fb059f25a97b93a41f EQUIVALENT
gu10-10-config-refusal 6f31aa95ef58c9b2d37e6d6def028758fe469537 EQUIVALENT
gu11-lazy-mcp-catalog 3245d630b522780fe9f611794c86526f21eefd7b EQUIVALENT
gu12-alias-table d3e85ee07abd144596692e96d50c3f2b1926363c EQUIVALENT
gu13-13-empty-next-step 25c259fa72c940068e9ed89aee45999331865e75 EQUIVALENT
gu13-thin-client-boot 9723d3a3d377c4053dd8fc4ddaaae0eb82e10317 EQUIVALENT
gu14-1-slot-replace 8ee12aea208e7c621b4bb9fb059f25a97b93a41f EQUIVALENT
gu14-14-tui-setup-screen fc811263265cb57911f8bd0ba00f022f311fc61e EQUIVALENT
gu14-2-dialog-host 40ff866d74ff309a49793814a956d119a2a9c244 EQUIVALENT
gu14-4-web-shell-regions 6705a6a4bc20b161dedb7c032aa930697380a626 LANDED
gu14-5-thread-regions 477c5bde7e1eb769eb84e47ff3e9c0ef41b1727c EQUIVALENT
gu14-startup-budgets 40d28ff7e51cd201eda6b6b0e61f5fbd4302b9fe EQUIVALENT
gu15-15-thread-commands d5f4a43a353da202c3417ff396cc3bdbf9f9e8df EQUIVALENT
gu16-16-webmcp-strip-phone 1a3af953d211fb2395701ea2f3d0f8fe3b68f52d EQUIVALENT
gu17-fleet-drain 5a07812bc0b2cb34fb4546d9c081bd280f7a38cd EQUIVALENT
gu18-remote-snapshot 6767cdd9cf3b58cbe44ab512f9a0eca0a5e93445 EQUIVALENT
gu19-s3-store eabc715f5e305396096a68a8fa0ae8795e22af8f EQUIVALENT
gu2-2-served-onboarding cbcb546fdf2aadbd0d2009612fc45f276398858d EQUIVALENT
gu2-git 40ff866d74ff309a49793814a956d119a2a9c244 EQUIVALENT
gu20-20-runs-waiting-hints 51afa719bc8452815e85e0129ff3013321c586c9 EQUIVALENT
gu20-watchtower-runs 0d00327528a7527abc62ab7725e0240f14a803cd LANDED
gu21-trigger-steps 7b691d51588ca01b59a1adddf70d55506caa38dc EQUIVALENT
gu23-23-runs-next-step 8c59229beaf9a5ce1850a9fded076851f7fd8521 EQUIVALENT
gu23-question-restart b135b59e2960bee3e4f9a845c0910d76d585bcd5 LANDED
gu24-24-people-source-words b3ca8bb087634429f102607c172269fcfcdadfc4 EQUIVALENT
gu24-after-turn-proof 51bc9ece9a79160b94fdb785b70a7d8218adc9d0 EQUIVALENT
gu25-microvm-fixture cab45dd48df4179bc3736415d6e9de779e1cc22e EQUIVALENT
gu26-headless-unquarantine e94c69c68ce4fb321920b2650af7857f2f2616b3 EQUIVALENT
gu3-3-slash-exact a86398df048480314dbf486402f11c3e2d3d3286 EQUIVALENT
gu3-git 3fc710b85f1e7a92f69d194db2032206d0364af4 EQUIVALENT
gu30-dogfood-wincred e25765ec7e45862bfbc3f6001305dbf4de6d0924 EQUIVALENT
gu4-4-setup-release-catalog 9487733e568dedd042f1454886c5c52848fd0535 EQUIVALENT
gu4-git 6705a6a4bc20b161dedb7c032aa930697380a626 LANDED
gu5-5-onboarding-command 6b37f50f73a14d5641de8e06e32b8e7ee2c6a5b2 EQUIVALENT
gu5-git 477c5bde7e1eb769eb84e47ff3e9c0ef41b1727c EQUIVALENT
gu5-land-cache-remote a59172d9c3dd1fdb8905038bbc879dbb0159bb50 EQUIVALENT
gu6-6-error-remedies 602f5397fdd4af01ae1965b7ee72d4d116faf937 EQUIVALENT
gu7-7-adopt-logins-honest 2bdd5bdb3199fd50dc55e4ed657b86c226016a7c EQUIVALENT
gu7-a1-guard 566fa0b59f4d7e1b2cef38006d256d28f58c7c42 EQUIVALENT
gu8-8-setup-plain-words bd500725f0ca9a4c571e9fdd335f893d28de7ed1 EQUIVALENT
gu9-git 6b6ed76e536c339d648416e39f9dc9e2d41489e2 EQUIVALENT
gu9-provision-cli 4f5382042f67b8b8947ef189abbf7f65d3a33e21 EQUIVALENT
gv1-backlog-ready a39e8b67a849bfbe4bc1d3ce93838b64f72c8912 EQUIVALENT
gv10-leftovers a33151b46f4a01a44c547aa09148b5f38bb433b7 EQUIVALENT
gv11-hello-panel a48ede78f474d550243afdb299efafb5d6501ebb LANDED
gv20-tui-runs 35ba8e329634dee67a555e4c6fa8a41595311764 EQUIVALENT
gv22-screen-help 227340485386b2eb09286b685fa995a65eb0ba0b EQUIVALENT
gv27-dogfood-discover 7fdf815266905f67204d93312301f54ae9c70223 EQUIVALENT
gv28-dogfood-awake 9daac180825d0b35afb270c35c3425bb49e867f5 EQUIVALENT
gv31-model-checks 3cb4ff5e155731636c3e4a532abd88adc9c19130 EQUIVALENT
gv32-account-checks 6a0a7a3111852d2347043425e4856b053a5783c9 EQUIVALENT
gv33-runtime-args 072fdd6cc67bb657479149926d1e2e6f8e00ef18 EQUIVALENT
gv34-provider-fixtures e534c6956309dc0666bbe4cbb0cb2ab82ef86f5f EQUIVALENT
gv35-plugin-smokes cf4077aa2a32bfbe8360867cd924981f31b43165 EQUIVALENT
gv36-lsp-proofs 5e1bab55ef36ede12078c1f0a7759de765bbd4a5 EQUIVALENT
gv37-engine-checks 89bc2a841f8b8756a2887ea7695dfeeea9a6dd8e EQUIVALENT
gv38-gh-recorded 6b07395e09b857b755f74ff1e9e59eebad25c820 EQUIVALENT
gv39-pinned-artifacts b15a8c481b141ea8295e769408a77c816e463f7b EQUIVALENT
gv40-trust-linear-activity 43e492ae7df9b9ebc8a7e449f8a23c13f93f66d7 EQUIVALENT
gv41-hub-authz c2b83602ddfa91877d79da7db2202c57cdba8f92 EQUIVALENT
gv42-qr-nat-tls 8976a1de77c0ed29268a6226283dc66a03b99bb1 EQUIVALENT
gv43-foreign-binaries 95d47f712c9799c659a7cb1ab704ebf9fca7cfb3 EQUIVALENT
gv44-dock-touch-keys b3fa2adf750de40e50eaf5ad68245130b8cff8a3 LANDED
gv45-web-reds 378a448f72cb5088a41efc2a005eaed5292af171 EQUIVALENT
gv46-settings-captures caa22e677d5dc5c035ae20488bafc874e683f6dc EQUIVALENT
gv49-browser-engines e05d8754ebc045741aac9987a054da59cd568398 EQUIVALENT
gv50-docs-builder ee9dbb8381dee5174cfb5a6b443c0af93e17c301 EQUIVALENT
gv51-surfaces bfbc0a781c64d1129d7efdd417e5c01447011deb EQUIVALENT
gv52-secret-proofs c4e9402333c57d000c0e279b585eafc1163400a8 EQUIVALENT
gv53-perf-numbers 7fe0c26e0f2d29f4344de933af95f6b77ab61025 EQUIVALENT
gv54-catalog-truth ec9efe104d46c7ceedea4a3ada1b8578d663054b EQUIVALENT
gv55-stale-open fe01490e5d219a3497bd65c3f413704cab248677 EQUIVALENT
gv7-checks-card c2ba50103215fa8fa2029d7374fa85fba2af3f46 EQUIVALENT
gv9-settings-bodies 69c5631d483ca6e801d0a453b6c9de00d16601a4 EQUIVALENT
gw1-git 842b18ed597d8da5e81ffd56449339c11150de68 LANDED
gw1-x 089d902e417d32a9c41a81dfb85a905cd61dfef5 EQUIVALENT
gw10-discover-packs 272ff081598145a16ec9c025d559cce8230c7f40 EQUIVALENT
gw10-pnpm 4493c255ed4ca055e027ea08f725ee8cd3acacef EQUIVALENT
gw11-pnpm 78b219974443f11b625c2d7502906d639f20f03a EQUIVALENT
gw12-pnpm d99f0f7c188f7db98bd3163746266c8319eda42b EQUIVALENT
gw13-cli-render 3a7b5da53e0b65cf5400a5c79dd1a17a43575096 EQUIVALENT
gw14-pnpm 2907f12188aebc7107b040bb8a0b098861edab7a EQUIVALENT
gw14-status-complete 5147d06e3275d8a77ee96a95277b4d174a9dd2fd EQUIVALENT
gw15-chat-print 5e8d2bed4c5f6e8501f5d27339409d584a27afd6 LANDED
gw15-pnpm 23a3cfd72ec2867838f7de8c65ecb2497a7746cb EQUIVALENT
gw16-pnpm dfa39d88c5c23bc17b820ee8b07ce194bc2a68d0 EQUIVALENT
gw17-bootstrap-imports 963667a385208b04e39bf4f72b92ce9858b8993f EQUIVALENT
gw17-pnpm aa017e7a2a63fd42cd08f21b2f53d87f2ff50c76 EQUIVALENT
gw18-core-imports 555d7034933ca4ce111b0bef779cc76ce54d246c EQUIVALENT
gw18-pnpm 94a8a1b529f5b51f077ae3d4ac65980b96ce95c9 EQUIVALENT
gw19-distribution-generators d323058c3c0faf304cabe745b4d6aa4233fcadd6 EQUIVALENT
gw2-node 68a8815f2a2b048c41b468512fda389ed59a3606 EQUIVALENT
gw2-rescued-rewind-wake d80c705398dcf9957f151d7b1842f0616e9f28a2 EQUIVALENT
gw20-contracts-table ec7f009f3a88f287dea6e3d62a7d0260b2515db6 EQUIVALENT
gw22-cli-deps 5c8568dda067bdb56dd0c5e64545ca4fadede996 EQUIVALENT
gw24-assembly-proof ea586ad3723e175301dec6fe40701dc2fd1d6846 LANDED
gw3-git 0d2864587a8aef7fac910e91a0c459ae799fa8e9 EQUIVALENT
gw3-pnpm 5aeebed3270054632c986ff747c2db7902177ff8 EQUIVALENT
gw3-processes-activity 217daa7001a3f9cde32e765c3d7fe8f73bda2367 LANDED
gw4-git db6cc2cd52d87a3cf0b298ac284015ecc5cdf09d EQUIVALENT
gw4-pnpm 5e5374ff1ba587ae8d8910c81da2dad36181934d EQUIVALENT
gw5-federation a8c37a52d0ee28a07f9c86c1eab8aa7955b4bd5b EQUIVALENT
gw5-git c9787bcc9b45a14f4332d78995f89724557ccffa EQUIVALENT
gw5-pnpm e23f4f73af66e76017047e4f1d9302806b237ac7 EQUIVALENT
gw6-git f84b2f6a95c61ad255a7f1739d4cb5e7ad4cc87e EQUIVALENT
gw6-page-workspaces 191c78f8972ab3e114c3cf1f8596e857e5038b58 EQUIVALENT
gw6-pnpm c0d2517d20299659fb041c0d8f3305a77a2526bd EQUIVALENT
gw7-git 8051e174b7048e783a5739c4f6234f1194f1e39b EQUIVALENT
gw7-servers 9304c68d7dc42a0d3972a9315b8f88248b64e734 LANDED
gw8-git 29a8e651464ecd2edd858f772d93bf4e819cc013 EQUIVALENT
gw9-git 53696d0f82cb73bcb3379b58369f70039d3e175c LANDED
gx1-spaces-media e5369e9f3918163bffdfe3e475683370dd115ef0 EQUIVALENT
gx12-portals-audit a2e854b97db3112c0175e4326c322d718aa9ed85 EQUIVALENT
gx15-budgets-resume 55122cc9d9ed5882d098aa3256c0faebc6776d71 EQUIVALENT
gx16-markdown 1d36270fa5e4ed39f49a30695f83ac15513dfd01 EQUIVALENT
gx17-shortcut-commands 4b8ac18f45ec397ed7a068a8375e75950dddef29 EQUIVALENT
gx18-bridge-cleanup 451f8a47576a078edbb293fe96fbb2b3aaf25397 EQUIVALENT
gx19-foldkit-shims b3cb23cb4d61bdad549d567a803b4c4176789f21 EQUIVALENT
gx2-plugin-revert f8576fb2492f5c8eba9b455f97d41a2a6ab39bdc EQUIVALENT
gx24-fuzzy-highlight fc076baf2c8790e66df7e9dc3fdb79a1c8b78980 EQUIVALENT
gx25-dogfood-paging a7993e0c7f27ee0f1cd6b80dc54a68656c848813 EQUIVALENT
gx27-tui-goal-rounds 7eaff2d62c418cdee47fb775734e668a7b8656ff EQUIVALENT
gx28-tui-budget-resume b092934f63b41a14ac7ba9c05bb0eb378b17ff26 EQUIVALENT
gx29-quality-remote-web 03539f55b6208a3ecc87c11a2ce174203cd44a44 EQUIVALENT
gx3-approval-card c4652f6040d1945b0f1a1f87d3b87dcc02bb3db8 EQUIVALENT
gx30-quality-voiceover 5194aa96dcc4e4afec235d0abe4ca46efabebf68 EQUIVALENT
gy1-check-changed 0620be6c94a19305c4ab7278291527cddff622b8 EQUIVALENT
gy10-foreign-caller 96a9208bcbb3074365d04d82575ffda01a906a60 EQUIVALENT
gy11-offline 17ed70dad68b369453332ad0fbcc65ac37f92bbe EQUIVALENT
gy12-pool-idle 1ce324c2f64ba92b975c5c2772db504b85d765d8 EQUIVALENT
gy13-analytics 377d64530d3ef8eca110b9816cea082ffc82689e LANDED
gy14-marketplace-remote e55fc9a47d9653ef123e39be973d55cf4194042e EQUIVALENT
gy15-release-signing 049fc75546f25463588d353a5304890119f88069 EQUIVALENT
gy16-mcp-elicit c63a0aad27297d43dc406f4c8a093ed92c5e57fb EQUIVALENT
gy17-plain-errors 07474868ab4842158dd7730a3e3d73eef51dbea4 EQUIVALENT
gy18-remote-pin cbf042c03530483ef454729acad98e93bc27af34 EQUIVALENT
gy19-knip-agent-loop 36bfc1489750196fefa50c697f4baf4e6b0d65c0 EQUIVALENT
gy2-warnings-stderr f0ff324c2b3ee95913d62c2727a000ed90f42bb7 EQUIVALENT
gy20-knip-sdk 70220a2f3f2bf91488d9afe6e1834e3cd24b7452 EQUIVALENT
gy21-knip-codemode f1694b07e1a28c6983b50d83721d16088cae655f EQUIVALENT
gy23-knip-config e8d22cd23555650c8d686acc64863b2064e18013 EQUIVALENT
gy24-knip-runtime-contracts 24695cab25e9bfb68f985ff0dc47cf6ee6040215 EQUIVALENT
gy25-vibe-status 8c1c24bb0503215e8165953f72b4370513504bc8 LANDED
gy26-builtin-decode 34931232d739c3451629a9266508fcf88b114c99 EQUIVALENT
gy27-no-db-oneshots 8c1c24bb0503215e8165953f72b4370513504bc8 LANDED
gy28-dogfood-knip-instructions e5e6e47d1dea3eb4a35e8dccf3b38778c1148cfe EQUIVALENT
gy29-dogfood-codemode-bench c9ad725ac216e893a1a302b316e9b0085da6e456 EQUIVALENT
gy3-serve-manifest 5b9283b454c7d819bdcc444c15ebf9873ad07313 EQUIVALENT
gy4-leftover-owners a4b1369fbd336037c73855f62f818b3d250e879f EQUIVALENT
gy6-child-stagger 3ab80bdc0b3b155d2f69a5206a75af9b8ac36c61 EQUIVALENT
gy7-retry-after b0cba2e10a1cfc114fad851bd84dfa32969cb0da EQUIVALENT
gy8-user-presets 1ac27a8fddcf9c7769946cc98cb67fb9780653f7 EQUIVALENT
gy9-generation-collect 28435f13dd150604c9aa2c9ecff97afa8e309eae EQUIVALENT
gz1-gitlab-forge f81e6f704367f644bfb85d817e36f5a210c5a2e1 EQUIVALENT
gz10-kernel-bench e9b8d3ef54e73f6c0df38ced9b58849992fa5070 EQUIVALENT
gz11-self-revoke da47fb84cbaf907177af2649570820e0aa8f3f18 EQUIVALENT
gz12-setup-wizard ff244df456aa61475641abdc4efe23dece81a480 EQUIVALENT
gz13-dsh-policies 7b1fcd88eb6c5d94397a039f8b00fcb0a645e24e EQUIVALENT
gz14-mail-peer 4b36d2244fa4a3905870790bffaf8e582969f6d1 EQUIVALENT
gz16-inventory-snapshot b757cf32488e20c62434e482496d267a296419d4 LANDED
gz18-entry-chunk 06a5802da77daaa8f4e94b04cdceb58757b9f6fe EQUIVALENT
gz19-knip-drop 3f1290f016040b9704fcd95f5a369bcae23fcd6f EQUIVALENT
gz2-answer-child 01e6a66fce432fcb712580b57ff9796c1162fcc3 LANDED
gz21-knip-singles 42c2d3c73d58edfe4b8b59beb1e3ac4e98ac1273 EQUIVALENT
gz22-pools-federated f5b9564ac0feeedc51f02a1d420da635d954f132 EQUIVALENT
gz23-harness-kinds 4367be09dd142723dc63d1a78184161adba92b02 EQUIVALENT
gz24-remote-numbers a53037f7f26e3949c12b8a269295d2274a7502bf EQUIVALENT
gz25-replay-pty b757cf32488e20c62434e482496d267a296419d4 LANDED
gz3-message-model d4d8371019adaff97cb1bcbe97e4946194e2ef7a EQUIVALENT
gz4-transport-runtimes 631f35539f9068e2535b28509bd24ba1952edd27 EQUIVALENT
gz5-sql-drivers be5c636a3ff5484870eb0338b318f9fb34d543af EQUIVALENT
gz7-claude-hooks 59da5df8fd300f389aa6747e48d05f9be7d8d07f LANDED
gz9-openai-image 4dc7d2317593b596da7909a42996116107a64a49 EQUIVALENT
land/caps-wm1 be8c719ad28fb94c2735e573c6ae04d80ad5f264 LANDED
land/dogfood-a2x-target fdd71a04857b6aaf2ca7266ce925336d486408ce EQUIVALENT
land/e0-params2 700cd407262dbc8d869bd4a45f32fa0dcdd9345c EQUIVALENT
land/e0-widening 857ba6299055e12a5e442119d874ae4f7726d664 LANDED
land/fg-compositions 6c9a184c29d4c5b44f8ff98817830420e01f64bb EQUIVALENT
land/fix-gv38-gh-recorded a9710d2fcc6792e7107aabd7cd4c0d583f9a9e9e LANDED
land/ga26-session-idle a17ca15314e3efaaa4132eb5b57bd6c6add44591 EQUIVALENT
land/gc23-x 90e82c9f236c8c2a515e0cf7dd3f67ed129011a5 EQUIVALENT
land/ge27-pair-name-flight 9a2a80e49d029bc6054525dc504c56d66e5d80f0 LANDED
land/gp14-benches 312555efa52310b5b21df62d0a1591a4d12736fc EQUIVALENT
land/gs15-tui-subagents c4732bee87715774c8d2b3b35c6a96f7862e3a7b EQUIVALENT
land/gu1-test-record 3cce26835a08cc932d67325abb205729ae146f03 LANDED
land/gu11-11-approval-sentence a5aff19d6b724ae49afc5ff46c35d8511fabd823 EQUIVALENT
land/gu4-cache-audit 780846ac32f8e307581f0c6e2edfec0673425a26 EQUIVALENT
land/gv43-foreign-binaries b97734e21cc9b4cc7ba9d43a8722ea9d5b7d7b61 LANDED
land/gz20-knip-five 2604b1e9a8f54187054da6bf6616b54bdcef389b EQUIVALENT
land/main-red-inline-decode 7d222157ec4dcb28b737ca6a4cd2c58e5efef928 EQUIVALENT
land/main-red-lint-changed d9cae100c86a73bf5889d3c392b9a968358331e8 LANDED
land/main-red-tui-slash f9c9f1eaed3aa71a83227587761af2cf949d888c EQUIVALENT
land/main-red-w2 f2c686f58504364436dd43b0ec90e7d4b6cfa2a1 LANDED
land/zw4-zero-warnings cdf12ffcdd7d227d41c97b4d88c8d5d849561b48 EQUIVALENT
land/zw6-zero-warnings 60b6dc625bb5260095a30840dd44522e6c2538a5 EQUIVALENT
main-green-1130 9e714566b658d611ae015d86be6ae34fb33ea7c6 LANDED
main-green-1130b 2df066f1e948e936536dbd35c56766c0b0a78e9a EQUIVALENT
main-green-1130c d432aa82dd8a0a5bef9000603da947a20eae4eaa EQUIVALENT
main-green-1130d 10a2aab97c45e7fb4f65da155fcba2bb66178161 LANDED
next-02-setup-commands d71c3f5190dd24ddce4e797c30adca77fb41f8dc EQUIVALENT
next-05-m4 03c55cbe4de51731844cba94b3a8cf22fdcf0ccd EQUIVALENT
next-06-palette 84718e811efe0064e4adc3cdd16d8c985c3e70bd EQUIVALENT
next-08-digest-prefix 4c680460e532e73a433c0101ac6d351defccf2f5 EQUIVALENT
next-09-runs-help 1cecccc5417af2d8f56840ed6fed695d00b66084 EQUIVALENT
next-10-shot-error 8665237d23e374092ce29d1127dc284e2f08e764 EQUIVALENT
next-11-backlog-focus 583755d20fdb487ab749ffe754fee4cbb0c1f638 EQUIVALENT
next-12-archive-selected 6b0ef5ae76cc73f168f3b4b7b28e14529df9e217 EQUIVALENT
next-14-space-video e4a0488a38a972a5dff8c7ce3e83dccc82cf4981 EQUIVALENT
next-17-model-first-event fca2ad9bbb1217fa2c68a11d81264b3d62f3192b EQUIVALENT
next-18-shell-outcomes 5ed3160d008e81316b38a4c89a814941e2785fed EQUIVALENT
next-19-gate-inputs 18415578cc12ea666bb35b39e9e64b9fd9f19bda EQUIVALENT
next-20-workspace-copy-safety 983f013f7f932d9f76dfa802c43e32c012bc5f53 EQUIVALENT
o3-approval-mode 7ee3f9d9d6aa23c88ccc0e04c4d9ef88377bc00d EQUIVALENT
o3-tui-doctor afe1ca04165518f64338d35805dc79bc66778525 EQUIVALENT
opus-day-review 652f6c83a96a9ba883c398d539c543e52f621696 EQUIVALENT
opus-tui-startup a1a032686292423d99e43f56cdde88701517d8d5 EQUIVALENT
p1-perf-cli-server 633455bf807300b718582c2ac377411ed9d2dee3 LANDED
p6-cli-cold-start c66bb0759c70e40d701085b8b47218cb1c5aaa57 EQUIVALENT
p7-no-log-lines a6c4d46df27c09361064462d17d0d94302fd14c4 EQUIVALENT
p8-status 1d0713b7acafbe13ef7f5f4af2f154f3d9e0a223 EQUIVALENT
p9-explicit-prompt 54c92aba9907e420f6a273585a33a8b0e849507e EQUIVALENT
q2-cli 48e2ef55dd393568e03682b9bfadd2d42c898da9 EQUIVALENT
qa-gates a70ed29679b2bdef3fd30ee26bf26941febb20a9 EQUIVALENT
qa-headless 0e4a956b19c547365824407a32fd8cc2fdcdf71c LANDED
qa-nf1 a8f4d97df4c1fda1446c3e5896ec10bd578d8163 EQUIVALENT
r10-g5 79ac90660e97fd650b5f38a4a9cf37a38d607b36 LANDED
r11-a1c2 fc735db6557eb4efdea758b8eeb690ff6e6a5a5a LANDED
r11-a2 2bd34d6c8637b64162405ea2a41a5b073c3ba9e9 LANDED
r11-a3 b54ca6b7c6655aa74f32c81155098482c0bee611 LANDED
r11-c1 3174bbf99c4d27f2d0ad0407524ca1be1693da2f LANDED
r11-c3 4b824ac54ac299e1035310e6b10f0e8e919255bd LANDED
r11-c4 03b9d579cc20c646a439d68dd75a2ab981cce20b LANDED
r11-f1 5c53eccc698d4caec7a30f22c39537aeda31d324 LANDED
r11-j1b 61dc9360e20496e0bf297403f39b8f2616ab24aa LANDED
r11-k5 291deeb69bf9655d8ed20e818e365e9aa8b4aade LANDED
r11-k6 2832ce0be950e1db1676621e8fe3a525e988470d LANDED
r12-g1 62a52e1fa7f76f209ba01b50e2b14b82eac1630c EQUIVALENT
r12-g6 f618bc7ab5949d3a448f5a2bcaab9b97ca4cd443 LANDED
r12-l2 196d380e9003588b0b4ab8e5ef1cd59b661bff2e LANDED
r12-m3 f1c3bf591c6f00f0d6d100e4d787f42e2f2a1647 LANDED
r12-m4 b3f7a270f58550efd55f01a7e87a44b92946f72d LANDED
r12-m5 2e9f592ef17ff5721a4a32ac5b93170e8384c0bc LANDED
r12-m7 d6eac5e619c410f31c31bfacf6544083ccf7c4c6 EQUIVALENT
r12-m9 6722e25e4b7a814181f9457648aa44ce8d59208c EQUIVALENT
r12-n1 3963923e8ab3d091403cefd18529c5e8cded428c LANDED
r12-n2 3510b2b6c5c6583051177601c64048315fbe07bd LANDED
r12-n3 69a7894b29df846d493fddadeeedc509058a59af LANDED
r13-a 3c1eb8073eef8c60574b697eb6b4e4430b8d11b0 LANDED
r13-b 35224d486081187eba5513856afa0575085a2bf4 LANDED
r13-c f641cdec7eb7377b4067e52291f1d4d3a6f08e8d EQUIVALENT
r13-d 5cc59bf676c675528a1443fc62b100532043a2d7 LANDED
r13-e 710ad2f05c828507f1c18502c20f73a1cd8cbf92 LANDED
r13-f 913e5f9e562787094bad34de55d850166b3d0afc LANDED
r13-f2 3dc0109bc5a4e052889b1d0f3c1935eb870833d2 LANDED
r13-g 82707c97e119c8829b7a28e1deccd9ad8537bd7f LANDED
r13-h b71a76cb8c1d1a6e6ca3e161ce1bcc7d0567cf28 LANDED
r13-i 96a552bc1084f81bda16db3640cf7c910c4e72d7 LANDED
r13-k 73544f7d1b54960beba4fdc3aafb51145b513ea8 LANDED
r13-l a947911348c61e36b62ca5d926cba62dbcefc7a8 LANDED
r13-n 83295e7181a8878bafe72d9edf63c1cc205f6557 LANDED
r13-o c4004a444c6f64477e9d587f5f1b2d01c62c06cf LANDED
r14-a 0e1d7b265a0272be83771813623541400ced5c54 LANDED
r14-b 59aa3c81465c163fdb005aca43bc4282b1bab740 LANDED
r14-c b4592d3edc3a5625fafbcc6ef72d321287fd94dc LANDED
r14-d b14488974dedfa3ba091e89f788a386145c09b00 LANDED
r14-e 57eb3b49c2855b00b85d82ac471d65c93d1ca053 EQUIVALENT
r14-f 914f64c748817b97e4b276927446fc7a7cb332d0 LANDED
r14-g 2c3f5ae6ff2b252b5e1ce0119906c542951ba903 LANDED
r14-plan ef323677c6d016efd63bf56ce5e1c936575610ed LANDED
r15-a 692d94d9e13ea72a7a874afab86f1e8b014f76fe LANDED
r15-cfg 21e26f862751bae4710fc158ece497a7edaa091c LANDED
r15-proc 0f72b9a9d31de8934cf5196f5c726c48cdc6cbec LANDED
r16-plans df9a5fd24509083eb8d713530e58c97f20dd98ae LANDED
r16-unify 4427412245ea78ef2d91f80717892d7effbc4c25 LANDED
r16-vite 9c908abe21534d1a4bd3b69fea82e4b6cda8d5f2 LANDED
r17-a 3985880f029d34f3775255268602a9e52d638c48 LANDED
r18-a 883fa7ec2cf7c4c4285a9c85cd3479c94ffc140d LANDED
r19-int 49a1a5a7a363adfa7b6d87dadbeec3159b64f654 LANDED
r3-c1-composer-row 3043c8cd9c9b73e1ea6dea83e624ddc2c2223f74 LANDED
r3-c2-composer-menus bd4db9d2070d8abbf5bc74a06543673c69b511c6 LANDED
r3-c2b-mention-sections 31ae07b16888dbd5a4bd657cd52f9911293cf777 LANDED
r3-c3-c5-c6 1894b8baf0bef4349a87bd4241329325e09a7aab LANDED
r3-c4-composer-keep 25f7c5bc55bc06440231993e443e225a208b8d23 LANDED
r3-c7-rail 66db976e3392f0c1739822b4493a3b54ea691c09 LANDED
r3-c8-no-native-select 6a24a1d128502de94996df714dd14ab93bc1bf7f LANDED
r3-c8a-select-field 021a6c0e9a1380bdc99bd0e63761957ac929f9fd LANDED
r4-d1-picker-clients-tips 19c9914abf62a9a06383a79773ec540618bdec28 LANDED
r4-d2a-sidebar-head fca2376569fec7d3164ac8b1f81342d187d7a4dd LANDED
r4-d2b-tabs-top-bar a7322214a5ccf0d43dab52646110f6bfcf0387b0 LANDED
r4-d3-dnd 2c8a7f8255d26a0e43ac0c480c8a8614c93bf822 LANDED
r4-d4-vcs 2c74ef9ababfcb70601703624748ea05d7819b73 LANDED
r4-d5-design 782ab55f404e09e609845b959a4aad6f592ab00a LANDED
r5-e123 ad881eab8ffbe4c007922cf9cf4a2ab936042c10 LANDED
r6-f1 7f203356ac89e973af68ca5540bd038687d517c9 LANDED
r6-f2-b4 132ff72bc874e5d96ed41b4b87844a3042ca7722 LANDED
r6-f3 54f0297923170631c06f31b2968a6263da9f5e6b LANDED
r7-g2 bc8a4fa98ccdf27ed60e4f5947e403908b69de1f LANDED
r7-misc 36691f125132c6147d6dec381b2fe442ad882391 LANDED
r8-h1 1a19685f4b2f786ebc946e6f6f50b020767b0f37 LANDED
r8-h2a 19cfb2d2615d05aff12000862fb976b20e55f65b LANDED
r8-h2b 78c4d4c11a0d9440079bcbf8610199a9860e73e0 LANDED
r8-h2c fae9508739e7d98c30697c690ac94df82412ced2 LANDED
r8-h3 3b64fe35f178ab03f7e3c55502add13cb00844ee LANDED
r8-route 2418b9a50f3d93d6cdff4aac427ed743981d2d4c LANDED
r9-g3 e0fe2e8fecf7c20032efefa560983b01caad4233 LANDED
r9-g4 9f04e66b16bfc463319ce4c39d967480373799ce LANDED
r9-nav a9ab69565e7965f151b38ef6ca3677a660c7bc02 LANDED
r9-p1 0806a9a4edd664fbed3d6bfc19a3b7d8a662e50d LANDED
r9-p2 eca38bea9048b1fe0335fcc577a84241b389c730 LANDED
r9-p3 1336743271acb0c464267c73551a55f9d28dcd60 LANDED
r9-p4 18f474244c817d2886d765783e0351b70d324207 LANDED
relay-gm12-3-landing-gate-profile 498e49dcdfb7f394a71a5a79c1326c2ae4534995 LANDED
rescue-fix-go18-pnpm daf45834478f9db250118996f67ef8ed9874f9f6 EQUIVALENT
rescue-gg17-active-blockers 59966471ccfad51c29ab03c0a17ffd770ee7594b LANDED
rescue-gk29-29-dogfood-reference-task 59966471ccfad51c29ab03c0a17ffd770ee7594b LANDED
rescue-gn1-git-9cd24fbf4 9cd24fbf443af2a28cfd46890bcdd2a27d3b2af1 EQUIVALENT
rescue-gn18-tui-prompt-history b70934eca65ba0169713fb4b09bd6294591900e9 LANDED
rescue-gn4-git-ff7c58a1c ff7c58a1ccf3f3e4b4de0f20a4a4286fc37679ed EQUIVALENT
rescue/emi/ga26-session-idle 4072972e82465b84237b287984f7c107b188faef EQUIVALENT
rescue/emi/ge27-pair-name-flight 8f6a40a9124c2439d4ca1ff0d3c281a23ac2f987 EQUIVALENT
rescue/emi/gl15-otlp-jaeger cc0c71917e5102aaf681f985d8e478927b0719cd EQUIVALENT
rescue/m1/gv43-foreign-binaries 57b0eebe88654dfd230d92d13102f3e8b0605193 EQUIVALENT
sb-1-account-chips 06d49ad23a588c5696cbe134b54377408b15ccd6 EQUIVALENT
sb-2-bar b153b5016e451537706327aaf756e56891668f6f EQUIVALENT
sb-3-docs d540de1a24f13ca3d5edf61817953eb71b7ef4a7 EQUIVALENT
sb-3-working 1754ccca5eac89653a0ab61789e8adbdc4aba485 EQUIVALENT
sb-4-cards d4cd72a9d1eb04d9582cd986a5771aa3dfc35fbc LANDED
sb-5-chip-menu 7b59a174fad1c8eab8edb449c503815eeeb5b232 LANDED
sw-forge-poc 279522eeb2484b3ca89672d15c1e055e12e99bfe EQUIVALENT
sw-o9-perf-wins cd43c1ec6866160a5f1ad2cd69b4d3ccc5d23f05 LANDED
sw-tab-enter-space 864bae03008e100098cfcbed5c1aeb7c6ff3560d EQUIVALENT
sw-worker-recipes 801e1c36119e8f608420d0bc70ee766a2abd4a22 EQUIVALENT
tl-0-plan f39e6aaf09ffb5ae5368f5c56c230cc8410bea28 LANDED
tl-1-facts b7dc7b91cf2343ef4fc4053e466027d45daeb1a8 LANDED
tl-2-marks e02d048701912ab3abc39adcae7ebfa9609be1be LANDED
tl-3-sections ee86a71d132e1c45fea0a51d69e53d6fddb31548 EQUIVALENT
tl-4-row-menu aa8ede7991a96bc3ebe8f3496ba0312c160e33d8 EQUIVALENT
tl-5-project-picker 051a0e9d01e07d13cc49de2a7f34981990d025f4 EQUIVALENT
tl-6-docs b9278ef3c9193249bef08d5b64e3eed8ebc11aa9 EQUIVALENT
tl-l1-row-menu 32c3e6acd93f0d8f2f63028778c111009660ec64 EQUIVALENT
tl-l2-filters c98d0ddbfc12ae5449084aafaae92da22fa0405e EQUIVALENT
tl-l4-style 9b096bd6205230669ec507c273c1664568070760 LANDED
web-ux-1-composer 9c82d7a82bba9b11590ab906d15d834936c7b651 LANDED
web-ux-10-plugin-dialog cc32426c8babf081ea1ed55969d5caf8af2380f6 LANDED
web-ux-11-fold 96dd346148354ff98bad46429a5e222182321472 LANDED
web-ux-12-width 7c2231d78ea599792f68b0572af3bf121d963c3d LANDED
web-ux-13-tool-views ba99ef12156afd5d8094dbc5551497f329d49e9a LANDED
web-ux-14-tool-bodies 84e18adaf9b62b6083fed466f5a32c5200d1c400 LANDED
web-ux-15-webkit-skip a11a8c2ca259bffaa3725e81f5a088629235e61b EQUIVALENT
web-ux-16-queue 625dea1ddf38233afeb724b80cff38c83ec692cc EQUIVALENT
web-ux-17-island-params 0caddaa0aa9eb9b5075e4bbc0bfd5e74e2526a38 EQUIVALENT
web-ux-18-plan-row 157f40cd576d910a8b7e320eaef871f990a4a369 EQUIVALENT
web-ux-19-live-work a3398f39efbb74738f7e1884df297e7b4117b06f EQUIVALENT
web-ux-2-working 4c93a315f7475703f3f8453e2126c473ea753ae5 LANDED
web-ux-20-minimap 52e408b1d5391de63e64d39376b4998619b0a48a EQUIVALENT
web-ux-21-automations 2f55904444f93be28d540dfafefeddfc6aaee5d5 EQUIVALENT
web-ux-22-plugin-tool-views f9dfb57f1e724d3c1cbab93495fca8bd5b097ace EQUIVALENT
web-ux-23-tui-ops 1079f2354fba8043fad135b199835ee688ddd3af EQUIVALENT
web-ux-24-one-ui-contribution 5a3ca971f220992545bfe1f9fb403ac167a85b59 EQUIVALENT
web-ux-25-dialog-split bbf968924a610a96dcdf68b4d235a1e9c218050c EQUIVALENT
web-ux-26-toolcalls f2474953b14a6a03516d0295fd2f0b3e1c84d9ec EQUIVALENT
web-ux-27-since 7969412dd3966649b62bd100bc12163712687a95 EQUIVALENT
web-ux-28-slash 3deeb38662a4b71f3372c333767a4e4cd95035d8 EQUIVALENT
web-ux-29-gallery 72b68ebda87450e6fd92d9a2f4151d48674d9dba LANDED
web-ux-3-chrome bcc65b3d473d00142cc41c0e40ea1280e67c8dcc LANDED
web-ux-30-enter-queues 23c3d2378b6f3f9097f2e10ae186e5e7ef3e5067 LANDED
web-ux-4-meter abead94fa18d4b9c9628973b22e63188c00914a9 LANDED
web-ux-5-dock 2259c9b527786d24d311daf5187d778831dea8a4 LANDED
web-ux-6-setup d4991468efce2d4c877006e5439a1715d29c1e34 LANDED
web-ux-7-tests dea66ac8be83af75b085097e9e540420346bda1d LANDED
web-ux-8-dialog bcabf00fa1d7bfce7797ecdf9af9194941615688 LANDED
web-ux-9-confirms aab16166fde1ffcb2e2fae5b35dafb7778a674c8 LANDED
web-ux-confirms-1 6bfa352714d70e5ce02cbc6088259b3f93b29680 EQUIVALENT
web-ux-confirms-2 a3384feb5976b2a99a563897a6e7bca7091bbdae EQUIVALENT
web-ux-confirms-3 9c0cbe4c7d5a4f7da4f70d807195f67d7d11511e LANDED
web-ux-picker-sheet 59d547bd70a9d918ee540503371da4927747191e EQUIVALENT
web-ux-plan-unthreaded 2ba3af28948b2c499ef174e0c61f23d6bacc83cf LANDED
zw5-zero-warnings 5992a7df415c4a1854013d1aa608378b604ff679 EQUIVALENT
zw7-zero-warnings 315a3e8b311cc806018a82d17d28c52925bcafa5 EQUIVALENT
```

## Workspaces

Rule: forget and remove only a workspace whose `@` is empty, whose `jj status` is clean, whose ancestry holds no commit missing from main (`git cherry origin/main @`), with no process cwd inside it and no file modified in the last 2 hours. Protected: `web-ux` (agent-web-ux), `thread-*`, `docs-priorities`, `agent-web-ux-r20-plans`, `agent-web-ux-main-ci`, `agent-web-ux-cleanup`, `default` (/Users/astahmer/dev/maocode), `maocode-main`.

### To forget

| Workspace | @ commit | Root |
|---|---|---|
| `agent-dogfood-mao-fleet` | `fd9e41c1d786` | `/Users/astahmer/dev/maocode-threads/agent-dogfood-mao-fleet` |
| `agent-loc-gc28-stale-docs` | `751ef205092f` | `/Users/astahmer/dev/maocode-threads/agent-loc-gc28-stale-docs` |
| `agent-loc-gc3-drop-peer-outbox` | `c566ad709602` | `/Users/astahmer/dev/maocode-threads/agent-loc-gc3-drop-peer-outbox` |
| `agent-loc-gc9-serve-safe` | `9f5a58cbc290` | `/Users/astahmer/dev/maocode-threads/agent-loc-gc9-serve-safe` |
| `agent-loc-gh1-1-backup-preview-target` | `afe8978561dd` | `/Users/astahmer/dev/maocode-threads/agent-loc-gh1-1-backup-preview-target` |
| `agent-loc-gh10-10-skills-history-race` | `70242ddc415c` | `/Users/astahmer/dev/maocode-threads/agent-loc-gh10-10-skills-history-race` |
| `agent-loc-gh3-3-checkpoint-diff-race` | `723dd6010a6b` | `/Users/astahmer/dev/maocode-threads/agent-loc-gh3-3-checkpoint-diff-race` |
| `agent-loc-gh5-5-checkpoint-diff-hints` | `83f42d9f028c` | `/Users/astahmer/dev/maocode-threads/agent-loc-gh5-5-checkpoint-diff-hints` |
| `agent-loc-gh6-6-panel-link-precedence` | `a67fa9fbf71b` | `/Users/astahmer/dev/maocode-threads/agent-loc-gh6-6-panel-link-precedence` |
| `agent-loc-gk15-git` | `297a2908967f` | `/Users/astahmer/dev/maocode-threads/agent-loc-gk15-git` |
| `agent-loc-gq10-catalog-fallback` | `239a7f8407f1` | `/Users/astahmer/dev/maocode-threads/agent-loc-gq10-catalog-fallback` |
| `agent-loc-gq13-25-fleet-disk-reading-order` | `c1b299b5b73f` | `/Users/astahmer/dev/maocode-threads/agent-loc-gq13-25-fleet-disk-reading-order` |
| `agent-loc-gq21-webmcp-strip-commands` | `8944a86fade5` | `/Users/astahmer/dev/maocode-threads/agent-loc-gq21-webmcp-strip-commands` |
| `agent-loc-gq22-cli-output-claims` | `49d572526f88` | `/Users/astahmer/dev/maocode-threads/agent-loc-gq22-cli-output-claims` |
| `agent-loc-gq23-adopt-logins` | `b272fc4e6aa3` | `/Users/astahmer/dev/maocode-threads/agent-loc-gq23-adopt-logins` |
| `agent-loc-gq25-doctor-bundle` | `cc8f60f31bde` | `/Users/astahmer/dev/maocode-threads/agent-loc-gq25-doctor-bundle` |
| `agent-loc-gq26-team-federation` | `cfcb51949b47` | `/Users/astahmer/dev/maocode-threads/agent-loc-gq26-team-federation` |
| `agent-loc-gq45-13-pinned-plan-retry` | `27201eea73f6` | `/Users/astahmer/dev/maocode-threads/agent-loc-gq45-13-pinned-plan-retry` |
| `agent-loc-gq9-check-jq` | `407ffdba9094` | `/Users/astahmer/dev/maocode-threads/agent-loc-gq9-check-jq` |
| `agent-loc-gr3-servers` | `4d68796859bd` | `/Users/astahmer/dev/maocode-threads/agent-loc-gr3-servers` |
| `agent-loc-gv47-shell-guards` | `4ac69be08995` | `/Users/astahmer/dev/maocode-threads/agent-loc-gv47-shell-guards` |
| `agent-tui-keys-mouse` | `301200de7c76` | `/Users/astahmer/dev/maocode-threads/agent-tui-keys-mouse` |
| `ci-green` | `26130cf43f4c` | `/Users/astahmer/dev/maocode-threads/agent-ci-green` |
| `docs-golden` | `52955db7e7a4` | `/Users/astahmer/dev/maocode-threads/agent-docs-golden` |
| `dogfood-fleet-2` | `a7b95404bece` | `/Users/astahmer/dev/maocode-threads/agent-dogfood-fleet-2` |
| `dogfood-fleet-3` | `9be3cbb03f25` | `/Users/astahmer/dev/maocode-threads/agent-dogfood-fleet-3` |
| `loc-gf38-git` | `cd1a9a8f548a` | `/Users/astahmer/dev/maocode-threads/agent-loc-gf38-git` |
| `loc-gm13-m12` | `87c493a527f2` | `/Users/astahmer/dev/maocode-threads/agent-loc-gm13-m12` |
| `loc-gm17-m12` | `444b89e50fda` | `/Users/astahmer/dev/maocode-threads/agent-loc-gm17-m12` |
| `loc-gm18-m12` | `ff683dc8a43a` | `/Users/astahmer/dev/maocode-threads/agent-loc-gm18-m12` |
| `loc-gm19-m12` | `e0c864a75d7b` | `/Users/astahmer/dev/maocode-threads/agent-loc-gm19-m12` |
| `loc-gm20-m12` | `e9d9a1517799` | `/Users/astahmer/dev/maocode-threads/agent-loc-gm20-m12` |
| `loc-gm3-m12` | `afe941ad491a` | `/Users/astahmer/dev/maocode-threads/agent-loc-gm3-m12` |
| `loc-gm8-m12` | `6bdf2b3298b4` | `/Users/astahmer/dev/maocode-threads/agent-loc-gm8-m12` |
| `loc-gr22-git` | `27511edcf530` | `/Users/astahmer/dev/maocode-threads/agent-loc-gr22-git` |
| `main-red-contract` | `a2aa0488ac5c` | `/Users/astahmer/dev/maocode-threads/agent-main-red-contract` |
| `main-red-tui` | `d676f1375df9` | `/Users/astahmer/dev/maocode-threads/agent-main-red-tui` |
| `opus-night-review` | `f58ee40cdd7d` | `/Users/astahmer/dev/maocode-threads/agent-opus-night-review` |
| `opus-startup` | `529e64203dea` | `/Users/astahmer/dev/maocode-threads/agent-opus-startup` |
| `opus-vdebt` | `6caff4709ed7` | `/Users/astahmer/dev/maocode-threads/agent-opus-vdebt` |
| `stuck-2` | `39903d79599c` | `/Users/astahmer/dev/maocode-threads/agent-stuck-2` |
| `stuck-3` | `450289ea1756` | `/Users/astahmer/dev/maocode-threads/agent-stuck-3` |

### ASK: empty and clean `@`, but its ancestry holds commits missing from main

Forgetting keeps those commits in the repo; kept for the lead to decide.

| Workspace | Unique commits | Root |
|---|---:|---|
| `ci-throttle-first` | 1 | `/Users/astahmer/dev/maocode-threads/agent-ci-throttle-first` |
| `imp-d11-web-w4-settings` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-d11-web-w4-settings` |
| `imp-d3-deterministic-d` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-d3-deterministic-d` |
| `imp-d5-self-improve-c3` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-d5-self-improve-c3` |
| `imp-d6-knip-c3c4` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-d6-knip-c3c4` |
| `imp-e11-tui-plugins-configure` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-e11-tui-plugins-configure` |
| `imp-e13-ledger` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-e13-ledger` |
| `imp-e3-webmcp-revision-names` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-e3-webmcp-revision-names` |
| `imp-e9-web-improve-proposals` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-e9-web-improve-proposals` |
| `imp-g6-error-renderer` | 3 | `/Users/astahmer/dev/maocode-threads/agent-imp-g6-error-renderer` |
| `imp-gh3-reviews-panel` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-gh3-reviews-panel` |
| `imp-m1-a6-steps` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-m1-a6-steps` |
| `imp-next-10-shot-error` | 2 | `/Users/astahmer/dev/maocode-threads/agent-imp-next-10-shot-error` |
| `imp-next-15-accounts-scenes` | 1 | `/Users/astahmer/dev/maocode-threads/agent-imp-next-15-accounts-scenes` |
| `opus-a1` | 1 | `/Users/astahmer/dev/maocode-threads/agent-opus-a1` |
| `p-forge-opus` | 2 | `/Users/astahmer/dev/maocode-threads/agent-p-forge-opus` |

### Kept: `@` has working-copy changes

| Workspace | Changes on main | Root |
|---|---|---|
| `agent-loc-gc5-remote-quota-refresh` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gc5-remote-quota-refresh` |
| `agent-loc-gh2-2-past-session-detail` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gh2-2-past-session-detail` |
| `agent-loc-gh4-4-signed-out-row` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gh4-4-signed-out-row` |
| `agent-loc-gh7-7-delete-layout-fallback` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gh7-7-delete-layout-fallback` |
| `agent-loc-gk13-git` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gk13-git` |
| `agent-loc-gk14-git` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gk14-git` |
| `agent-loc-gk30-git` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gk30-git` |
| `agent-loc-gm11-git` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gm11-git` |
| `agent-loc-gn11-git` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gn11-git` |
| `agent-loc-gn9-git` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gn9-git` |
| `agent-loc-gq24-per-thread-files` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gq24-per-thread-files` |
| `agent-loc-gq42-9-phone-tab-overflow-commands` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gq42-9-phone-tab-overflow-commands` |
| `agent-loc-gq43-12-goals-empty-action` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gq43-12-goals-empty-action` |
| `agent-loc-gq44-12-memory-search-result` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gq44-12-memory-search-result` |
| `agent-loc-gq46-14-landing-queue-read` | no | `/Users/astahmer/dev/maocode-threads/agent-loc-gq46-14-landing-queue-read` |
| `agent-loc-gq76-20-sdk-ref-escaping` | no | `/Users/astahmer/dev/maocode-threads/agent-loc-gq76-20-sdk-ref-escaping` |
| `agent-loc-gq78-23-checks-required-now` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gq78-23-checks-required-now` |
| `agent-loc-gq8-chat-bridge` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gq8-chat-bridge` |
| `agent-loc-gr4-contracts-builtins` | no | `/Users/astahmer/dev/maocode-threads/agent-loc-gr4-contracts-builtins` |
| `agent-loc-gr5-cli-deps` | no | `/Users/astahmer/dev/maocode-threads/agent-loc-gr5-cli-deps` |
| `agent-o9-perf-wins` | no | `/Users/astahmer/dev/maocode-threads/agent-o9-perf-wins` |
| `cutover-1` | yes | `/Users/astahmer/dev/maocode-threads/agent-cutover-1` |
| `loc-gl5` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gl5` |
| `loc-gm1-m12` | yes | `/Users/astahmer/dev/maocode-threads/agent-loc-gm1-m12` |
| `x-thread-diff` | no | `/Users/astahmer/dev/maocode-threads/agent-x-thread-diff` |

Also kept: `agent-ci-throttle` (files modified in the last 2 hours), and `thread-410c9f`, `thread-a86b46` whose roots no longer exist (protected `thread-*`).


## Result (2026-12-05 05:52 CET)

1. Deleted 1446 origin branches (213 LANDED, 1233 EQUIVALENT) in 15 batches of up to 100 with `git push --porcelain origin --force-with-lease=refs/heads/<name>:<sha> :refs/heads/<name>`; the lease refuses a branch that moved after the scan. 1446 deletions reported, 0 rejected.
2. Verified: `git ls-remote --heads origin` → 287 heads (1733 − 1446); none of the deleted names remain. Kept 192, ASK 95.
3. Local jj bookmarks were not touched; some still show `@origin (not created yet)` until deleted locally.
4. Forgot 42 workspaces (`jj workspace forget`, which also removed the git worktree, then `rm -rf` of the root, every root checked under /Users/astahmer/dev/maocode-threads/). `jj workspace list`: 100 → 58.

### Forgotten workspaces

1. `agent-dogfood-mao-fleet` — `/Users/astahmer/dev/maocode-threads/agent-dogfood-mao-fleet`
2. `agent-loc-gc28-stale-docs` — `/Users/astahmer/dev/maocode-threads/agent-loc-gc28-stale-docs`
3. `agent-loc-gc3-drop-peer-outbox` — `/Users/astahmer/dev/maocode-threads/agent-loc-gc3-drop-peer-outbox`
4. `agent-loc-gc9-serve-safe` — `/Users/astahmer/dev/maocode-threads/agent-loc-gc9-serve-safe`
5. `agent-loc-gh1-1-backup-preview-target` — `/Users/astahmer/dev/maocode-threads/agent-loc-gh1-1-backup-preview-target`
6. `agent-loc-gh10-10-skills-history-race` — `/Users/astahmer/dev/maocode-threads/agent-loc-gh10-10-skills-history-race`
7. `agent-loc-gh3-3-checkpoint-diff-race` — `/Users/astahmer/dev/maocode-threads/agent-loc-gh3-3-checkpoint-diff-race`
8. `agent-loc-gh5-5-checkpoint-diff-hints` — `/Users/astahmer/dev/maocode-threads/agent-loc-gh5-5-checkpoint-diff-hints`
9. `agent-loc-gh6-6-panel-link-precedence` — `/Users/astahmer/dev/maocode-threads/agent-loc-gh6-6-panel-link-precedence`
10. `agent-loc-gk15-git` — `/Users/astahmer/dev/maocode-threads/agent-loc-gk15-git`
11. `agent-loc-gq10-catalog-fallback` — `/Users/astahmer/dev/maocode-threads/agent-loc-gq10-catalog-fallback`
12. `agent-loc-gq13-25-fleet-disk-reading-order` — `/Users/astahmer/dev/maocode-threads/agent-loc-gq13-25-fleet-disk-reading-order`
13. `agent-loc-gq21-webmcp-strip-commands` — `/Users/astahmer/dev/maocode-threads/agent-loc-gq21-webmcp-strip-commands`
14. `agent-loc-gq22-cli-output-claims` — `/Users/astahmer/dev/maocode-threads/agent-loc-gq22-cli-output-claims`
15. `agent-loc-gq23-adopt-logins` — `/Users/astahmer/dev/maocode-threads/agent-loc-gq23-adopt-logins`
16. `agent-loc-gq25-doctor-bundle` — `/Users/astahmer/dev/maocode-threads/agent-loc-gq25-doctor-bundle`
17. `agent-loc-gq26-team-federation` — `/Users/astahmer/dev/maocode-threads/agent-loc-gq26-team-federation`
18. `agent-loc-gq45-13-pinned-plan-retry` — `/Users/astahmer/dev/maocode-threads/agent-loc-gq45-13-pinned-plan-retry`
19. `agent-loc-gq9-check-jq` — `/Users/astahmer/dev/maocode-threads/agent-loc-gq9-check-jq`
20. `agent-loc-gr3-servers` — `/Users/astahmer/dev/maocode-threads/agent-loc-gr3-servers`
21. `agent-loc-gv47-shell-guards` — `/Users/astahmer/dev/maocode-threads/agent-loc-gv47-shell-guards`
22. `agent-tui-keys-mouse` — `/Users/astahmer/dev/maocode-threads/agent-tui-keys-mouse`
23. `ci-green` — `/Users/astahmer/dev/maocode-threads/agent-ci-green`
24. `docs-golden` — `/Users/astahmer/dev/maocode-threads/agent-docs-golden`
25. `dogfood-fleet-2` — `/Users/astahmer/dev/maocode-threads/agent-dogfood-fleet-2`
26. `dogfood-fleet-3` — `/Users/astahmer/dev/maocode-threads/agent-dogfood-fleet-3`
27. `loc-gf38-git` — `/Users/astahmer/dev/maocode-threads/agent-loc-gf38-git`
28. `loc-gm13-m12` — `/Users/astahmer/dev/maocode-threads/agent-loc-gm13-m12`
29. `loc-gm17-m12` — `/Users/astahmer/dev/maocode-threads/agent-loc-gm17-m12`
30. `loc-gm18-m12` — `/Users/astahmer/dev/maocode-threads/agent-loc-gm18-m12`
31. `loc-gm19-m12` — `/Users/astahmer/dev/maocode-threads/agent-loc-gm19-m12`
32. `loc-gm20-m12` — `/Users/astahmer/dev/maocode-threads/agent-loc-gm20-m12`
33. `loc-gm3-m12` — `/Users/astahmer/dev/maocode-threads/agent-loc-gm3-m12`
34. `loc-gm8-m12` — `/Users/astahmer/dev/maocode-threads/agent-loc-gm8-m12`
35. `loc-gr22-git` — `/Users/astahmer/dev/maocode-threads/agent-loc-gr22-git`
36. `main-red-contract` — `/Users/astahmer/dev/maocode-threads/agent-main-red-contract`
37. `main-red-tui` — `/Users/astahmer/dev/maocode-threads/agent-main-red-tui`
38. `opus-night-review` — `/Users/astahmer/dev/maocode-threads/agent-opus-night-review`
39. `opus-startup` — `/Users/astahmer/dev/maocode-threads/agent-opus-startup`
40. `opus-vdebt` — `/Users/astahmer/dev/maocode-threads/agent-opus-vdebt`
41. `stuck-2` — `/Users/astahmer/dev/maocode-threads/agent-stuck-2`
42. `stuck-3` — `/Users/astahmer/dev/maocode-threads/agent-stuck-3`
