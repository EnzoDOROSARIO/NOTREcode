import type { BranchState } from '../contracts.ts'

/** One colour per state, from the design tokens, so both themes and the minimap read the same palette. */
export const stateColors = {
  question: 'var(--notre-color-warning)',
  conflict: 'var(--notre-color-danger)',
  landing: 'var(--notre-color-graph-2)',
  working: 'var(--notre-color-success)',
  idle: 'var(--notre-color-fg-subtle)',
  landed: 'var(--notre-color-info)',
} as const satisfies Record<BranchState, string>

export const trunkColor = 'var(--notre-color-accent)'
