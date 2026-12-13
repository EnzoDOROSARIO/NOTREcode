import { Command, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Schema, Stream } from 'effect'
import { classes } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { SettingsFix as Fixes, SettingsFixTarget } from './settings-fix.ts'

/**
 * The button beside an error whose tag a plugin's Settings section says it fixes (`SettingsSection.fixes`): `Open
 * Accounts` under a turn that found no model. It draws nothing when no section on the page fixes the tag, so the error's
 * own words stay the whole notice. Loaded with the first such error, never with the page.
 */
/** Set off from the error's words it follows on their line. */
const beside = css.class({ marginLeft: 1 })

const SettingsFixProps = Schema.Struct({ need: Schema.String })

const SettingsFixMessage = UiSchema.TaggedEnum({ Pressed: {}, Opened: {}, Changed: { fix: Schema.NullOr(SettingsFixTarget) } })

export const OpenFix = Command.make('settings-fix/Open', { args: { section: Schema.String } }, ({ section }) =>
  Effect.sync(() => {
    Fixes.open(section)
    return SettingsFixMessage.Opened()
  }),
)

const SettingsFixDef = Html.component({
  name: 'SettingsFix',
  props: SettingsFixProps,
  model: Schema.NullOr(SettingsFixTarget),
  message: SettingsFixMessage,
  events: UiSchema.TaggedEnum({}),
})

export const SettingsFix = SettingsFixDef.make({
  init: $ => $.set(Fixes.for($.props.need)),
  subscriptions: $ => [Subscription.make('fix', $.props.need, need => Fixes.changes(need).pipe(Stream.map(fix => SettingsFixMessage.Changed({ fix }))))],
  update: {
    Pressed: $ => ($.model === null ? $ : $.run(OpenFix.make({ section: $.model.section }))),
    Opened: $ => $,
    Changed: ($, { fix }) => $.set(fix),
  },
  view: (h, fix) =>
    fix === null
      ? h.span
      : h.button
          .attr('type', 'button')
          .attr('data-part', 'settings-fix')
          .class(classes(buttonClasses.secondarySm, beside))
          .on('click', SettingsFixMessage.Pressed())
          .children(`Open ${fix.title}`),
})
