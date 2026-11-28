/**
 * The globs whose content decides which operations a boot compiles, shared by every gate that reads the registry: the
 * SDK snapshot, the reference docs, the CLI's exposed-command snapshot, and the feature map's `map --check`.
 *
 * They are coarse on purpose. A registry read boots the real CLI, so a change anywhere in a plugin, a package or the
 * CLI can add or remove an operation; the alternative is a per-gate import graph, which under-invalidates the day a
 * seam moves where the registry comes from. A glob that matches too much only reruns the gate.
 */
export const registryInputs: ReadonlyArray<string> = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'apps/cli/src/**/*.ts',
  'plugins/*/package.json',
  'plugins/*/src/**/*.ts',
  'packages/*/package.json',
  'packages/*/src/**/*.ts',
]
