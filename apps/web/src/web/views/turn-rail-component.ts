import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { css } from '../design/css.ts'

/**
 * DSH's turn rail as an Effect UI component, loaded with the first thread that has two turns: a mark per message a
 * person sent, its first words as its name. A press reports the message's element id; the thread panel scrolls to it.
 */

const Turn = Schema.Struct({ elementId: Schema.String, name: Schema.String })

const TurnRailProps = Schema.Struct({ turns: Schema.Array(Turn) })

const TurnRailMessage = UiSchema.TaggedEnum({ Pressed: { elementId: Schema.String } })

const TurnRailEvents = UiSchema.TaggedEnum({ Pressed: { elementId: Schema.String } })

const styles = {
  rail: css.class({ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 0.25, height: '100%' }),
  mark: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    width: '20px',
    height: '10px',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    cursor: 'pointer',
    '&::after': { content: '""', width: '10px', height: '2px', borderRadius: 'full', backgroundColor: 'border-strong' },
    _hover: { '&::after': { width: '16px', backgroundColor: 'fg-muted' } },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
}

const TurnRailDef = Html.component({
  name: 'TurnRail',
  props: TurnRailProps,
  model: Schema.Struct({}),
  message: TurnRailMessage,
  events: TurnRailEvents,
})

export const TurnRail = TurnRailDef.make({
  init: $ => $.set({}),
  update: { Pressed: ($, { elementId }) => $.emit(TurnRailEvents.Pressed({ elementId })) },
  view: h =>
    h.nav
      .class(styles.rail)
      .attr('aria-label', 'Turns')
      .attr('data-part', 'turn-rail')
      .children(
        ...h.props.turns.map(turn =>
          h.button
            .key(turn.elementId)
            .attr('type', 'button')
            .class(styles.mark)
            .attr('title', turn.name)
            .attr('aria-label', turn.name)
            .on('click', TurnRailMessage.Pressed({ elementId: turn.elementId })),
        ),
      ),
})
