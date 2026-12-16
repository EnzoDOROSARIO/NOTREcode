import { css } from '@notrecode/design/css'

/**
 * A running thing's words (owner 2026-12-16: no spinner anywhere): a quiet sweep of light across the text, which keeps its
 * shape while its colour moves. Under reduced motion the words hold a static muted tint instead.
 */
export const textShimmer = css.class({
  color: 'fg-muted',
  '@media (prefers-reduced-motion: no-preference)': {
    color: 'transparent',
    animationName: 'shimmer',
    animationDuration: 'shimmer',
    animationTimingFunction: 'in-out',
    animationIterationCount: 'infinite',
    $raw: {
      backgroundImage: 'linear-gradient(90deg, var(--notre-color-fg-muted) 40%, var(--notre-color-fg) 50%, var(--notre-color-fg-muted) 60%)',
      backgroundSize: '300% 100%',
      backgroundClip: 'text',
      WebkitBackgroundClip: 'text',
    },
  },
})
