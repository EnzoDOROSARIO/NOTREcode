import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { type Profile, Profile as ProfileOf, participantsGet, participantsList, participantsNickname, type ProfileKind } from '../contracts.ts'

/**
 * The People screen (the TUI half of the participants plugin, beside `notre participants` and the web roster): every
 * identity this installation knows, as `participants.list` answers it — the name it resolves to, its kind, the nickname
 * the caller keeps for it and where that name came from — Enter reads the picked one (`participants.get`) and `n`
 * nicknames it through the operation's own one-line input form (`participants.nickname`).
 *
 * Participants only: a team's members and rosters are the team screen's, and this one reads nothing about a team.
 *
 * A row carries what `participants.list` answers and nothing else: no host name, no address, no avatar bytes.
 */

const Listed = Schema.Struct({ profiles: Schema.Array(ProfileOf) })

/** The id a row names: the participant, which `participants.get` and `participants.nickname` read. */
const RowKey = Schema.Struct({ participant: Schema.String })

/** What a profile is, in one character: a person, an agent, a paired device, another installation, a service. */
const badge = { human: '●', agent: '▸', device: '▫', peer: '◇', service: '◦' } satisfies Readonly<Record<ProfileKind, string>>

/** Where the name came from, in the words a person reads: a nickname, a call that stored it, or the default. */
const source = (profile: Profile): string => {
  switch (profile.source) {
    case 'nickname':
      return 'your nickname'
    case 'custom':
      return 'set here'
    case 'peer':
      return 'announced by it'
    default:
      return 'default name'
  }
}

/** Where this identity was seen: here, or at the installation whose did announced it (its tail, as a row can afford). */
const seen = (profile: Profile): string => (profile.installation === null ? 'seen here' : `seen from …${profile.installation.slice(-6)}`)

const nameOf = (profile: Profile): string => profile.name

/** The caller's order: the name it reads, and the participant id for two identities sharing one name. */
const byName = (left: Profile, right: Profile): number => {
  if (nameOf(left) !== nameOf(right)) return nameOf(left) < nameOf(right) ? -1 : 1
  return left.participant < right.participant ? -1 : 1
}

/** One row per identity, sorted by the name the caller reads so the list does not depend on a stored row's order. */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const profiles = ScreenSpecs.decode(Listed, output).profiles
  // Nobody has a profile: one row names the command that stores the first one, instead of a list whose keys do nothing.
  if (profiles.length === 0) return [{ key: 'empty', label: 'no profile yet', detail: '`notre participants set --name <you>` stores the first one', data: {} }]
  return profiles.toSorted(byName).map(profile => ({
    key: `participant:${profile.participant}`,
    label: `${badge[profile.kind]} ${nameOf(profile)}`,
    detail: `${profile.kind} · ${seen(profile)} · ${profile.nickname === null ? 'no nickname' : `nicknamed ${profile.nickname}`} · ${source(profile)}`,
    data: { participant: profile.participant },
  }))
}

/** The participant a row names, or the reason this row names none: the empty row is not a participant. */
const participantOf = (row: ScreenRow): string => {
  if (row.key === 'empty') throw new Error('no participant to act on yet: `notre participants set --name <you>` stores the first profile')
  return ScreenSpecs.decode(RowKey, row.data).participant
}

/** What Enter answered: one profile, spelled out — where its name came from, its initials and the color it falls back to. */
const readText = (output: Schema.Json): string => {
  const profile = ScreenSpecs.decode(ProfileOf, output)
  return [
    `${profile.name} · ${profile.kind}`,
    `${profile.participant}${profile.installation === null ? ' · this installation' : ` · from ${profile.installation}`}`,
    profile.nickname === null ? `no nickname · its name is ${source(profile)}` : `you call it ${profile.nickname} · its own name is ${profile.defaultName}`,
    `initials ${profile.initials} · color ${profile.color} · ${profile.avatar === null ? 'no avatar' : `avatar ${profile.avatar.mediaType}`}`,
  ].join('\n')
}

/** Everyone this installation knows: `/people` lists them, Enter reads one, `n` nicknames one. */
const peopleScreen: ScreenSpec = {
  id: 'people',
  title: 'People',
  slash: 'people',
  load: { operation: participantsList.id, input: () => ({}) },
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === participantsList.id),
  rows,
  actions: [
    {
      key: 'return',
      label: 'Read',
      operation: participantsGet.id,
      input: row => ({ participant: participantOf(row) }),
      confirm: false,
      after: 'result',
      format: readText,
    },
    {
      key: 'n',
      label: 'Nickname',
      operation: participantsNickname.id,
      // The name starts empty: the form carries the participant, and the person types what they will call it.
      input: row => ({ participant: participantOf(row), name: '' }),
      confirm: false,
      after: 'form',
    },
  ],
}

export default peopleScreen
