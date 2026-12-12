import type { Schema } from 'effect'
import type { UserProfileFile } from './config.ts'

/**
 * What one shared profile may not carry. A profile committed at `<project>/.notrecode/profiles/<name>.json` is shared
 * with every collaborator, so it holds plugins and general settings: never a person's accounts, the alias of one of
 * their secrets, a model choice, or the path of a file that exists on one machine. The home profile of the same name
 * layers those over it.
 */
export type SharedProfileProblem = {
  readonly kind: 'accounts' | 'secret' | 'model' | 'machine-path'
  /** The dotted path inside the document (`config.plugins.builtin.models.config.accounts.0.key`), or `accounts`. */
  readonly path: string
  /** The offending string for a machine path; nothing the other three kinds name is safe to print. */
  readonly value: string | null
}

/** The `config` subtree that is wholly a model choice: accounts, the default model, routes and prices. */
const MODELS_CONFIG = 'plugins.builtin.models.config'

/** The `config` subtree where a key named `model` or `defaultModel` chooses a model. */
const AGENT_LOOP_CONFIG = 'plugins.builtin.agent-loop.config'

/** The object keys that choose a model, anywhere under `AGENT_LOOP_CONFIG`. */
const MODEL_KEYS: ReadonlySet<string> = new Set(['model', 'defaultModel'])

/** One value of the walk, with the dotted path it sits at, so a problem can name the setting it found. */
type Walked = { readonly value: Schema.Json; readonly at: string }

/** One step down: the key (an index for an array item) and the value it reaches. */
type Child = { readonly key: string; readonly node: Walked }

/** A value's children in document order: array items by index, object keys in insertion order, a scalar none. */
const childrenOf = (node: Walked): ReadonlyArray<Child> =>
  Array.isArray(node.value)
    ? node.value.map((each, index) => ({ key: String(index), node: { value: each, at: `${node.at}.${index}` } }))
    : typeof node.value === 'object' && node.value !== null
      ? Object.entries(node.value).map(([key, each]) => ({ key, node: { value: each, at: `${node.at}.${key}` } }))
      : []

/**
 * The dotted paths of every `secret:ALIAS` reference a JSON value holds
 * (`config.plugins.builtin.models.config.accounts.0.key`). A profile committed in a project may hold none: the value
 * never appears in config, but the alias names a person's secret, and the file is shared.
 */
const secretReferencesIn = (node: Walked): ReadonlyArray<string> =>
  typeof node.value === 'string' ? (node.value.startsWith('secret:') ? [node.at] : []) : childrenOf(node).flatMap(child => secretReferencesIn(child.node))

/** The path of the first scalar under `node`: what a model subtree reports, the subtree itself when it holds none. */
const firstLeafPath = (node: Walked): string => {
  const first = childrenOf(node)[0]
  return first === undefined ? node.at : firstLeafPath(first.node)
}

const modelChoiceIn = (node: Walked, prefix: string): string | undefined => {
  // The whole models config chooses a model, whichever of its settings comes first.
  if (node.at === `${prefix}.${MODELS_CONFIG}`) return firstLeafPath(node)
  const agentLoop = `${prefix}.${AGENT_LOOP_CONFIG}`
  const inAgentLoop = node.at === agentLoop || node.at.startsWith(`${agentLoop}.`)
  for (const child of childrenOf(node)) {
    if (inAgentLoop && MODEL_KEYS.has(child.key)) return child.node.at
    const found = modelChoiceIn(child.node, prefix)
    if (found !== undefined) return found
  }
  return undefined
}

/** A path one machine owns: absolute, home-relative, or a Windows drive, outside the project everyone shares. */
const isMachinePath = (value: string, root: string | null): boolean => {
  if (!(value.startsWith('/') || value.startsWith('~/') || /^[A-Za-z]:[\\/]/.test(value))) return false
  return root === null || !(value === root || value.startsWith(`${root}/`))
}

const machinePathIn = (node: Walked, root: string | null): { readonly path: string; readonly value: string } | undefined => {
  if (typeof node.value === 'string') return isMachinePath(node.value, root) ? { path: node.at, value: node.value } : undefined
  for (const child of childrenOf(node)) {
    const found = machinePathIn(child.node, root)
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * The first personal value under one `config` object: a `secret:ALIAS` reference, then a model choice, then a machine
 * path, each depth-first in document order. `at` is the path the object sits at (`config`, `imports.team/team-default.config`),
 * so a problem names the setting a collaborator would see.
 */
const personalValueIn = (options: { readonly at: string; readonly config: Schema.Json | undefined; readonly project: string | null }) => {
  const root: Walked = { value: options.config ?? {}, at: options.at }
  const secret = secretReferencesIn(root)[0]
  if (secret !== undefined) return { kind: 'secret', path: secret, value: null } as const
  const model = modelChoiceIn(root, options.at)
  if (model !== undefined) return { kind: 'model', path: model, value: null } as const
  const machine = machinePathIn(root, options.project)
  if (machine !== undefined) return { kind: 'machine-path', path: machine.path, value: machine.value } as const
  return undefined
}

/**
 * The first reason this profile may not be committed in a project: accounts, then a secret reference, then a model
 * choice, then a machine path, each depth-first in document order, the document's own settings before the snapshots it
 * embeds (an inherited account or approval is as personal as a written one). `project` is the project root a machine
 * path is allowed to name (a path inside the repository is shared by everyone who has it), or `null` when there is
 * none. `undefined` means the document is shippable as a shared profile.
 */
export const sharedProfileProblem = (input: { readonly document: UserProfileFile; readonly project: string | null }): SharedProfileProblem | undefined => {
  const document = input.document
  if ((document.accounts?.length ?? 0) > 0) return { kind: 'accounts', path: 'accounts', value: null }
  const project = input.project === null ? null : input.project.replace(/\/+$/, '')
  const own = personalValueIn({ at: 'config', config: document.config, project })
  if (own !== undefined) return own
  for (const [key, snapshot] of Object.entries(document.imports ?? {})) {
    if ((snapshot.accounts?.length ?? 0) > 0) return { kind: 'accounts', path: `imports.${key}.accounts`, value: null }
    const embedded = personalValueIn({ at: `imports.${key}.config`, config: snapshot.config, project })
    if (embedded !== undefined) return embedded
  }
  return undefined
}
