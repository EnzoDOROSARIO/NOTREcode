import type { BuildRelation } from './shared-server/build-id.ts'

/**
 * What a `notre serve` on this home already means for the command the person just ran: open the one that runs (this very
 * build), or replace it through the zero-downtime takeover. Any other build is replaced, older or newer alike: the build
 * this command runs is the one asked for. `--restart` replaces this build too, the one case nothing else triggers.
 */
export const servingDecision = (options: { readonly relation: BuildRelation; readonly restart: boolean }): 'open' | 'replace' =>
  options.relation === 'same' && !options.restart ? 'open' : 'replace'
