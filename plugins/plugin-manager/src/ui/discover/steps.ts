import { css } from '@notrecode/design/css'
import type { Html } from '@effect/ui/html'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { CommandLines } from '@notrecode/web-plugin/command-line'
import { stepTrail } from '@notrecode/web-plugin/step-trail'
import { Option, Schema } from 'effect'
import type { OnboardingStepStatus } from '../../contracts.ts'

const styles = {
  setup: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, maxWidth: '72ch' }),
  progress: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  step: css.class({
    display: 'flex',
    gap: 1,
    alignItems: 'flex-start',
    padding: 1,
    borderRadius: 'sm',
    color: 'fg-muted',
    // Where the reader is stands on a quiet surface, so the eye lands there first.
    '&[aria-current="step"]': { backgroundColor: 'bg-muted', color: 'fg', paddingBlock: 1.5 },
  }),
  mark: css.class({
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    height: '1.5em',
    fontSize: 'sm',
  }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 1, flex: '1 1 auto', minWidth: 0 }),
  title: css.class({ margin: 0, fontSize: 'sm', lineHeight: 'tight' }),
  current: css.class({ margin: 0, fontSize: 'sm', lineHeight: 'tight', fontWeight: 'semibold' }),
  note: css.class({ color: 'fg-muted', fontSize: 'sm', margin: 0, maxWidth: '65ch' }),
  command: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1,
    minWidth: 0,
    maxWidth: '65ch',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderRadius: 'sm',
    backgroundColor: 'bg',
    phone: { '& button': { minWidth: '44px', minHeight: '44px' } },
  }),
  code: css.class({ fontFamily: 'mono', fontSize: 'xs', color: 'fg', minWidth: 0, overflowWrap: 'anywhere', fontVariantLigatures: 'none' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  /** The setting of a step whose turn has not come: a plain link, so the current step keeps the only button. */
  later: css.class({
    alignSelf: 'flex-start',
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textDecoration: 'underline',
    cursor: 'pointer',
    hoverable: { '&:hover': { color: 'fg' } },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { minHeight: '44px' },
  }),
}

const SettingWrite = Schema.Struct({ key: Schema.NonEmptyString })

/** The setting a step's action writes (`config.set`), which its button opens Settings on; null for any other action. */
const settingOf = (step: OnboardingStepStatus): string | null =>
  step.action?.operation === 'config.set' ? Option.getOrNull(Option.map(Schema.decodeUnknownOption(SettingWrite)(step.action.input), write => write.key)) : null

/**
 * The plugin's own setup steps as an ordered list, and how far the reader is. The first step left to do is where they are
 * (a screen reader hears it): it alone says what to do and shows its command, so the page never asks for everything at
 * once, and it has the button that looks again after the reader did it elsewhere. A step this machine cannot check says it too, because the reader can still do it by hand. A done or skipped step
 * and a later one keep their title. A step that writes a setting has a button that opens it, also before its turn, until
 * it is done (the report leaves a done step no action).
 */
const listOf = <M>(
  h: Html.H<M>,
  steps: ReadonlyArray<OnboardingStepStatus>,
  on: { readonly openSetting: (key: string) => M; readonly check: M; readonly checking: boolean },
) => {
  const open = steps.find(step => step.status === 'todo')
  return h.div.class(styles.setup).children(
    steps.length > 1 &&
      h.p
        .class(styles.progress)
        .attr('data-part', 'setup-progress')
        .children(open === undefined ? 'Nothing left to do' : `Step ${steps.indexOf(open) + 1} of ${steps.length}`),
    h.ol
      .class(styles.list)
      .attr('aria-label', 'setup steps')
      .children(
        ...steps.map(step => {
          const done = step.status === 'done' || step.status === 'skipped'
          const told = step === open || step.status === 'unavailable'
          const setting = settingOf(step)
          return h.li
            .key(step.id)
            .class(styles.step)
            .attr('data-step', step.id)
            .attr('data-state', done ? 'done' : step === open ? 'current' : 'todo')
            .attr('aria-current', step === open ? 'step' : undefined)
            .children(
              h.span.class(styles.mark).children(
                h.span
                  .class(done ? stepTrail.glyph.checked : step === open ? stepTrail.glyph.in_progress : stepTrail.glyph.pending)
                  .attr('role', 'img')
                  .attr('aria-label', done ? 'done' : step === open ? 'to do now' : 'to do'),
              ),
              h.div.class(styles.body).children(
                h.p.class(step === open ? styles.current : styles.title).children(step.title),
                told && h.p.class(styles.note).children(step.hint),
                told &&
                  step.command !== null &&
                  h.div.class(styles.command).children(h.code.class(styles.code).children(step.command), CommandLines.copyButton(h, step.command, true)),
                step === open
                  ? h.div.class(styles.actions).children(
                      setting !== null &&
                        h.button
                          .attr('type', 'button')
                          .attr('data-setting', setting)
                          .class(buttonClasses.primarySm)
                          .on('click', on.openSetting(setting))
                          .children('Open this setting'),
                      h.button
                        .attr('type', 'button')
                        .attr('data-part', 'setup-check')
                        .disabled(on.checking)
                        .class(buttonClasses.secondarySm)
                        .on('click', on.check)
                        .children(on.checking ? 'Checking…' : 'Check again'),
                    )
                  : setting !== null &&
                      h.button
                        .attr('type', 'button')
                        .attr('data-setting', setting)
                        .class(styles.later)
                        .on('click', on.openSetting(setting))
                        .children('Open this setting'),
              ),
            )
        }),
      ),
  )
}

/** The steps one plugin declares, from the report `onboarding.status` answers for the whole installation. */
const stepsOf = (steps: ReadonlyArray<OnboardingStepStatus>, plugin: string): ReadonlyArray<OnboardingStepStatus> =>
  steps.filter(step => step.plugin === plugin)

/** Discover's setup section: the steps of one plugin, and the list that draws them. */
export class DiscoverSteps {
  static readonly list = listOf
  static readonly of = stepsOf
}
