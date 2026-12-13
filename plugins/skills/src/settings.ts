import { Schema } from 'effect'

/** What `plugins.builtin.skills.config` holds. */
export const SkillsSettings = Schema.Struct({
  /** Project folders holding `<name>/SKILL.md`, relative to the project; earlier ones win. Default `.agents/skills`, `.claude/skills`. */
  projectRoots: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
    description: 'Project folders holding `<name>/SKILL.md`, relative to the project; earlier ones win. Default `.agents/skills`, `.claude/skills`.',
  }),
})
export type SkillsSettings = typeof SkillsSettings.Type
