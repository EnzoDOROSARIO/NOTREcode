import type { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'

/**
 * A model's maker as DSH marks it beside the name (the composer's model chip, the picker's rows): Anthropic's starburst,
 * OpenAI's knot, Mistral's blocks and Google's spark in their own colours; any other maker its first letter in a quiet
 * square. Read from the agent that runs it, the provider and the model id, whichever names the maker first.
 */

type Maker = 'anthropic' | 'openai' | 'mistral' | 'google' | 'deepseek'

const makers: ReadonlyArray<readonly [Maker, RegExp]> = [
  ['anthropic', /claude|anthropic|opus|sonnet|haiku/u],
  ['openai', /^(gpt|o\d|codex)|openai|codex/u],
  ['mistral', /mistral|devstral|codestral|magistral|vibe/u],
  ['google', /gemini|google/u],
  ['deepseek', /deepseek/u],
]

/** The maker of a model, or `null` when nothing names one the page draws. */
const makerOf = (input: { readonly agent: string; readonly provider: string; readonly model: string }): Maker | null => {
  const named = `${input.model} ${input.provider} ${input.agent}`.toLowerCase()
  return makers.find(([, pattern]) => pattern.test(named))?.[0] ?? null
}

const markBase = {
  display: 'inline-block',
  flex: 'none',
  width: '16px',
  height: '16px',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const

const marks = {
  anthropic: css.class(markBase, {
    backgroundColor: 'maker-anthropic',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cg stroke='black' stroke-width='2.4' stroke-linecap='round'%3E%3Cpath d='M12 2.5v19'/%3E%3Cpath d='M2.5 12h19'/%3E%3Cpath d='m5.3 5.3 13.4 13.4'/%3E%3Cpath d='m18.7 5.3-13.4 13.4'/%3E%3Cpath d='m7.4 3.3 9.2 17.4'/%3E%3Cpath d='m16.6 3.3-9.2 17.4'/%3E%3C/g%3E%3C/svg%3E")`,
  }),
  openai: css.class(markBase, {
    backgroundColor: 'maker-openai',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cg fill='none' stroke='black' stroke-width='1.8'%3E%3Cpath d='M12 3.2a4.4 4.4 0 0 1 4.3 3.4 4.4 4.4 0 0 1 3.2 6.7 4.4 4.4 0 0 1-4.6 5.6 4.4 4.4 0 0 1-7.6.6 4.4 4.4 0 0 1-3.2-6.7A4.4 4.4 0 0 1 8.7 5.3 4.4 4.4 0 0 1 12 3.2z'/%3E%3Cpath d='m9 7.6 6 3.4v6.4'/%3E%3Cpath d='m15 16.4-6-3.4V6.6'/%3E%3Cpath d='M6 13.9 12 10.5l6 3.4'/%3E%3C/g%3E%3C/svg%3E")`,
  }),
  mistral: css.class(markBase, {
    backgroundColor: 'maker-mistral',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M3 4h4v4H3zM17 4h4v4h-4zM3 8h8v4H3zM13 8h8v4h-8zM3 12h18v4H3zM3 16h4v4H3zM17 16h4v4h-4zM9 12h6v4H9z'/%3E%3C/svg%3E")`,
  }),
  google: css.class(markBase, {
    backgroundColor: 'maker-google',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 2c.6 5.3 4.7 9.4 10 10-5.3.6-9.4 4.7-10 10-.6-5.3-4.7-9.4-10-10 5.3-.6 9.4-4.7 10-10z'/%3E%3C/svg%3E")`,
  }),
  deepseek: css.class(markBase, {
    backgroundColor: 'maker-deepseek',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M21.6 6.2c-.2-.1-.3.1-.4.2l-.2.2c-.6.7-1.4 1.1-2.4 1-1.4-.1-2.6.4-3.7 1.5-.2-1.3-1-2.1-2.1-2.6-.6-.3-1.2-.5-1.6-1-.3-.4-.4-.8-.5-1.2-.1-.3-.2-.5-.5-.6-.3 0-.4.3-.5.5-.5 1-.7 2-.6 3.1 0 2.4 1.1 4.4 3.1 5.8.2.2.3.3.2.6l-.4 1.4c-.1.3-.2.4-.5.2-1.1-.5-2.1-1.2-3-2.1-1.5-1.4-2.8-3-4.5-4.2l-1.2-.8c-1.7-1.6.2-3 .7-3.2.5-.2.2-.8-1.3-.8S2.6 4.8 2 5c-.8-.2-1.7-.2-2.6 0 1.7.2 3 .9 4.1 2.1 1.6 1.8 2.6 3.9 3.8 6 1.3 2.2 2.7 4.4 5 5.9 2 1.3 4.2 1.7 6.6 1.2.4-.1.7-.2.6-.7-.3-.7-1-.8-1.6-.6l.3-.5c1.5-2.1 2.3-4.3 2.4-6.9.1-1.3.4-2.5 1.1-3.6.2-.3.1-.6 0-.7z'/%3E%3C/svg%3E")`,
  }),
}

const letter = css.class({
  display: 'inline-grid',
  flex: 'none',
  placeItems: 'center',
  width: '16px',
  height: '16px',
  borderRadius: 'xs',
  backgroundColor: 'bg-active',
  color: 'fg-muted',
  fontSize: '2xs',
  fontWeight: 'semibold',
})

/** The mark drawn before a model's name. */
export const providerIcon = <M>(h: Html.H<M>, input: { readonly agent: string; readonly provider: string; readonly model: string }) => {
  const maker = makerOf(input)
  if (maker !== null) return h.span.class(marks[maker]).attr('data-maker', maker).attr('aria-hidden', 'true')
  const first = (input.model || input.provider || input.agent).trim().charAt(0).toLowerCase()
  return h.span
    .class(letter)
    .attr('data-maker', 'other')
    .attr('aria-hidden', 'true')
    .children(first === '' ? '·' : first)
}
