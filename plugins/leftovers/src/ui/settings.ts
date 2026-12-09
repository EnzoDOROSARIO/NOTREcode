import { Component, UiSchema } from '@effect/ui'
import { Schema } from 'effect'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { classes, settingsNote } from '@maocode/web-plugin/design'
import { panelIcons } from '@maocode/web-plugin/panel'

/**
 * Settings › Leftovers, now only the settings: the plugin's own config form is drawn under this island (the Settings
 * shell adds it for a plugin's first section), and this section adds the one way out — the panel, where the list,
 * the grouping and the actions live (owner round 84: "the leftover settings should be dedicated to settings").
 */

export const LeftoversSettingsMessage = UiSchema.TaggedEnum({ Opened: {}, Pressed: {} })

const styles = {
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }),
  text: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', flex: '1 1 220px', minWidth: 0 }),
}

const LeftoversSettingsDef = Html.component({
  name: 'LeftoversSettings',
  model: Schema.Struct({ opened: Schema.Boolean }),
  message: LeftoversSettingsMessage,
  events: IslandEvents,
})

export const LeftoversSettings = LeftoversSettingsDef.make({
  init: $ => $.set({ opened: false }),
  update: {
    Opened: $ => $.evolve({ opened: true }).emit(IslandEvents.OpenPanel({ kind: 'leftovers', params: {} })),
    Pressed: $ => $.evolve({}),
  },
  view: (h, model) =>
    h.section
      .attr('data-leftovers-settings', 'section')
      .attr('aria-label', 'Leftovers')
      .class(styles.section)
      .children(
        h.div.class(styles.row).children(
          h.p.class(styles.text).children('The list, the grouping and the actions live in the Leftovers panel.'),
          Button(h, { props: { type: 'button' }, onPress: LeftoversSettingsMessage.Opened() })
            .attr('data-leftovers-action', 'open-panel')
            .attr('aria-label', 'Open the Leftovers panel')
            .class(classes(buttonClasses.secondarySm))
            .children('Open Leftovers ↗'),
        ),
        model.opened ? h.p.class(settingsNote).attr('data-leftovers-opened', '').children('Opened in a tab: switch to it, or find it in the launcher.') : [],
      ),
})

export default { component: LeftoversSettings, events: IslandEvents } satisfies IslandModule
