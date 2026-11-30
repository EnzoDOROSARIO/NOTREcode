import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'

const ProfileRow = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  /** `builtin`, `home` or `project`: where this profile's document lives. */
  source: Schema.String,
  active: Schema.Boolean,
  shadowed: Schema.Boolean,
})

const ProfileList = Schema.Struct({
  active: Schema.NullOr(Schema.Struct({ name: Schema.String, selectedBy: Schema.String, source: Schema.String })),
  chosen: Schema.Boolean,
  profiles: Schema.Array(ProfileRow),
})

const UseOutput = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  previous: Schema.NullOr(Schema.String),
  key: Schema.String,
  hint: Schema.String,
})

/** `profiles.diff`: what one profile changes against the defaults, or against another profile (`against`). */
const Diff = Schema.Struct({
  name: Schema.String,
  against: Schema.NullOr(Schema.String),
  rows: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      value: Schema.Json,
      /** The value it replaces: the setting's default, or what `against` gives. */
      base: Schema.Json,
      baseSource: Schema.Literals(['default', 'installation', 'profile', 'project', 'thread', 'env']),
    }),
  ),
  count: Schema.Int,
})

const RowKey = Schema.Struct({ profile: Schema.String })

const profileOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).profile

/**
 * Every profile this installation can run, the active one marked, with where its document lives: `profiles.list` is
 * the same read `mao profile list` prints, so the two channels never disagree.
 */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(ProfileList, output)
    .profiles.map(profile => ({
      key: profile.name,
      label: `${profile.active ? '●' : '○'} ${profile.name}`,
      detail: [profile.source, ...(profile.shadowed ? ['base under the home profile'] : []), profile.description].filter(part => part !== '').join(' · '),
      data: { profile: profile.name },
    }))
    .toSorted((left, right) => left.key.localeCompare(right.key))

/** What the switch did, in the operation's own words: the profile, the key it wrote and where the choice applies. */
const useText = (output: Schema.Json): string => {
  const result = ScreenSpecs.decode(UseOutput, output)
  const changed = `${result.key} = ${result.name ?? '(defaults)'}${result.previous === null ? '' : ` (was ${result.previous})`}`
  return [changed, result.hint].join('\n')
}

/** A setting's value in one line: a scalar reads as itself, a list or an object as its JSON. */
const valueText = (value: Schema.Json): string => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text === undefined ? 'null' : text
}

/**
 * What the preview answered, one line per setting the profile changes: the key, its new value, and the value and source
 * it replaces. A profile that changes nothing says so, in as many words.
 */
const diffText = (output: Schema.Json): string => {
  const diff = ScreenSpecs.decode(Diff, output)
  const base = diff.against === null ? 'the defaults' : diff.against
  const head =
    diff.count === 0 ? `${diff.name} against ${base}: no changes` : `${diff.name} against ${base}: ${diff.count} setting${diff.count === 1 ? '' : 's'}`
  return [head, ...diff.rows.map(row => `  ${row.key} = ${valueText(row.value)}  [was ${valueText(row.base)} · ${row.baseSource}]`)].join('\n')
}

/**
 * Settings › Profile for a terminal: the profile in effect here and where it came from, Enter to see what the highlighted
 * one changes before switching to it (`profiles.diff`, read-only), one key to switch to another (`u`, applied live — an
 * enabled or disabled plugin appears without restarting the TUI) and one to go back to the defaults (`d`). The screen is
 * the palette's "Open Profiles" row and `/profiles`.
 */
const profilesScreen: ScreenSpec = {
  id: 'profiles',
  title: 'Profiles',
  slash: 'profiles',
  load: { operation: 'profiles.list', input: () => ({}) },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Preview',
      operation: 'profiles.diff',
      input: row => ({ name: profileOf(row) }),
      confirm: false,
      after: 'result',
      format: diffText,
    },
    {
      key: 'u',
      label: 'Use',
      operation: 'profiles.use',
      input: row => ({ name: profileOf(row) }),
      confirm: false,
      after: 'result',
      format: useText,
    },
    {
      key: 'd',
      label: 'Defaults',
      operation: 'profiles.use',
      input: () => ({ clear: true }),
      confirm: false,
      after: 'result',
      format: useText,
    },
  ],
}

export default profilesScreen
