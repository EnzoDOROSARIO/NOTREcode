import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { KitAction, type KitEntry } from '../kit.ts'
import { shapeControl } from './controls.ts'
import { SettingShape, type Shape } from './shape.ts'

const field = (name: string, title: string, shape: Shape) => ({ name, title, shape, required: true, description: '' })

const shape: Shape = {
  kind: 'object',
  fields: [
    field('enabled', 'Enabled', { kind: 'boolean' }),
    field('density', 'Density', { kind: 'enum', options: ['compact', 'comfortable'] }),
    field('retries', 'Retries', { kind: 'number', integer: true, minimum: 0, maximum: 5 }),
    field('command', 'Command', { kind: 'string', secret: false }),
    field('hosts', 'Hosts', { kind: 'list', item: { kind: 'string', secret: false } }),
  ],
}

const Message = UiSchema.TaggedEnum({
  Edited: { path: Schema.Array(Schema.String), text: Schema.String },
  Set: { path: Schema.Array(Schema.String), value: Schema.Json },
  Unset: { path: Schema.Array(Schema.String) },
})

const ControlsDemo = Html.component({
  name: 'KitSettingControlsDemo',
  props: Schema.Struct({}),
  model: Schema.Struct({ value: Schema.Json }),
  message: Message,
  events: KitAction,
}).make({
  init: () => ({ value: { enabled: true, density: 'compact', retries: 2, command: 'pnpm test', hosts: ['build-box'] } }),
  update: {
    Edited: ($, { path }) => $.emit(KitAction.Acted({ label: `Edited ${path.join('.')}` })),
    Set: ($, { path, value }) => $.evolve({ value: SettingShape.setIn($.model.value, path, value) }).emit(KitAction.Acted({ label: `Set ${path.join('.')}` })),
    Unset: ($, { path }) => $.emit(KitAction.Acted({ label: `Unset ${path.join('.')}` })),
  },
  view: (h, model) =>
    shapeControl({
      h,
      shape,
      root: model.value,
      key: 'kit-settings',
      label: 'Example settings',
      invalid: false,
      idOf: path => `kit-settings-${path.join('-')}`,
      draftOf: () => undefined,
      events: {
        edited: (path, text) => Message.Edited({ path, text }),
        committed: (path, text) => Message.Edited({ path, text }),
        set: (path, value) => Message.Set({ path, value }),
        unset: path => Message.Unset({ path }),
      },
    }),
})

export const settingControlsKit: KitEntry = {
  id: 'setting-controls',
  title: 'Setting controls',
  group: 'Forms',
  source: "import { shapeControl } from '@notrecode/web-plugin/settings-form/controls'",
  covers: ['@notrecode/web-plugin/settings-form/controls'],
  description:
    "One control per value, chosen by its Schema's shape: a switch, a select, a bounded number, a text, a list. Settings and operation forms draw it.",
  keywords: ['settings', 'form', 'schema', 'field'],
  usage: 'shapeControl({ h, shape, root, key, label, invalid, idOf, draftOf, events })',
  examples: [
    {
      id: 'object',
      label: 'An object: switch, choice, number, text and list',
      states: ['default'],
      code: "shapeControl({ h, shape: { kind: 'object', fields }, root: model.value, key, label, invalid: false, idOf, draftOf, events })",
      render: (h, act) => ControlsDemo(h, { key: 'kit-setting-controls-demo', props: {}, onEmit: event => act(event.label) }),
    },
  ],
}
