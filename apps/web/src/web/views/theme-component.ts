import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Schema, Stream } from 'effect'
import { classes, srOnly } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { modeLabels, PageTheme, themeModes } from '@notrecode/web-plugin/theme'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { ThemeFacts, themeFacts } from './theme-facts.ts'

/**
 * The theme switch as an Effect UI island: system → light → dark, its icon the scheme painted now. The Theme Bundle
 * keeps the choice and its save (`theme-facts.ts`); this asks for the next scheme.
 */

const ThemeSwitchProps = Schema.Struct({
  /** The left rail's foot: the icon alone. The phone's menu draws a full-width row with its label. */
  compact: Schema.Boolean,
})

export const ThemeSwitchMessage = UiSchema.TaggedEnum({ Received: { facts: ThemeFacts }, Pressed: {} })

export const ThemeSwitchEvents = UiSchema.TaggedEnum({ Chose: { mode: Schema.Literals(themeModes) } })

const styles = {
  row: css.class({ flex: 1, minWidth: 0, justifyContent: 'flex-start', gap: 1 }),
  rail: css.class({ justifyContent: 'center' }),
}

const icons = { system: iconMasks.monitor, light: iconMasks.sun, dark: iconMasks.moon }

const ThemeSwitchDef = Html.component({
  name: 'ThemeSwitch',
  props: ThemeSwitchProps,
  model: Schema.Struct({ facts: ThemeFacts, compact: Schema.Boolean }),
  message: ThemeSwitchMessage,
  events: ThemeSwitchEvents,
})

export const ThemeSwitch = ThemeSwitchDef.make({
  init: $ => $.set({ facts: themeFacts.current(), compact: $.props.compact }),
  subscriptions: () => [Subscription.make('facts', themeFacts.changes.pipe(Stream.map(facts => ThemeSwitchMessage.Received({ facts }))))],
  update: {
    Received: ($, { facts }) => $.evolve({ facts }),
    Pressed: $ => $.emit(ThemeSwitchEvents.Chose({ mode: PageTheme.nextMode($.model.facts.mode) })),
  },
  view: (h, model) => {
    const facts = model.facts
    const label = `Theme: ${modeLabels[facts.mode]}`
    const next = modeLabels[PageTheme.nextMode(facts.mode)].toLowerCase()
    return (
      Button(h, { props: { type: 'button' }, onPress: ThemeSwitchMessage.Pressed() })
        .attr('id', 'theme-switch')
        .class(model.compact ? classes(buttonClasses.iconHeader, styles.rail) : classes(buttonClasses.ghost, styles.row))
        .attr('data-theme-mode', facts.mode)
        .attr('data-theme-saved', String(!facts.saving))
        .attr('data-theme-notice', facts.notice === '' ? undefined : facts.notice)
        // The rail's icon names itself in DSH's tip (`shell/tips.ts`); the menu row says it in words.
        .attr('data-tip', facts.notice === '' ? `${label} (switch to ${next})` : facts.notice)
        .attr('data-tip-side', model.compact ? 'right' : undefined)
        .children(h.span.class(icons[facts.mode]).attr('aria-hidden', 'true'), model.compact ? h.span.class(srOnly).children(label) : label)
    )
  },
})
