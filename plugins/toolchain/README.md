# @maocode/toolchain

The developer tools a host is held to (node, pnpm, git, jj), and how to raise one that is missing or too old.

| Operation                | What it answers                                                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `toolchain.requirements` | the floors this host is held to, after the ones the project's `package.json` raises (`engines.node`, `packageManager`)     |
| `toolchain.plan`         | each tool's version here, the package managers this host has, and the argv each would run for a tool that is old or absent |
| `toolchain.upgrade`      | one tool raised through one manager: a preview without `--apply`, a person only, never a shell or sudo                     |

`Toolchain.requirements` (`src/toolchain.ts`) is the one manifest: `mao doctor`'s `tools` check reads it, and
`tooling/toolchain-pin` holds CI's jj pin to its floor. `src/fix.ts` holds the recipes per manager.

The `doctor` built-in loads this plugin beside the doctor and hands it the project directory and the
`doctor.toolchainUpgrade` setting (off by default: `toolchain.upgrade` only previews until a person turns it on).
