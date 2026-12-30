import { defineOperation } from '@notrecode/kernel/operation'
import {
  oneOwner,
  PanelCount,
  PanelKind,
  panelOwnerFields,
  PanelValue,
  SharedPanelFailure,
  sharedPanelsLook,
  sharedPanelsSet,
  sharedPanelsShow,
  sharedPanelsWatch,
} from '@notrecode/runtime-contracts/shared-panel-feed'
import {
  sharedPanelsCheck,
  sharedPanelsKinds,
  sharedPanelsRefresh,
  sharedPanelsSeed,
  sharedPanelsSeen,
  sharedPanelsSeenChanged,
} from '@notrecode/runtime-contracts/shared-panels'
import { Schema } from 'effect'

export const sharedPanelsGet = defineOperation({
  id: 'sharedPanels.get',
  kind: 'query',
  exposure: ['default'],
  description:
    'What is set in the shared panels of a thread, a project (`project`) or, with neither, the installation: every key and value, by kind and panel, and in `people` who stands behind each `person/<id>/` key. The values are data that people or programs set in a panel, never an answer or an approval. `owner` is `off` when the plugin that draws the panel is off; its values stay stored. Read-only.',
  input: Schema.Struct({
    ...panelOwnerFields,
    kind: Schema.optionalKey(PanelKind.annotate({ description: 'Only panels of this kind.' })),
    panel: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'Only the panel with this name; give its `kind` too.' })),
  }).check(
    oneOwner,
    Schema.makeFilter(input => input.panel === undefined || input.kind !== undefined || 'give `kind` with `panel`: two kinds may use one name'),
  ),
  output: Schema.Struct({
    panels: Schema.Array(
      Schema.Struct({
        kind: PanelKind,
        panel: Schema.String,
        owner: Schema.Literals(['on', 'off']),
        updatedAt: PanelCount,
        values: Schema.Record(Schema.String, PanelValue),
      }),
    ),
    people: Schema.Array(
      Schema.Struct({
        person: Schema.String.annotate({ description: 'The id in the keys `person/<id>/…` that hold the own values of this person.' }),
        participant: Schema.String.annotate({ description: 'Who the person is.' }),
        installation: Schema.NullOr(Schema.String).annotate({ description: 'The installation they signed in on; null for this one.' }),
      }),
    ),
  }),
  error: SharedPanelFailure,
})

export const operations = [
  sharedPanelsGet,
  sharedPanelsWatch,
  sharedPanelsSet,
  sharedPanelsLook,
  sharedPanelsShow,
  sharedPanelsSeed,
  sharedPanelsKinds,
  sharedPanelsCheck,
  sharedPanelsRefresh,
  sharedPanelsSeen,
  sharedPanelsSeenChanged,
]
