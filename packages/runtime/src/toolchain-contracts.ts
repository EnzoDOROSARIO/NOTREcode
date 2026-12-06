import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/** One tool this installation drives on its host, held to the floor that applies here. */
const ToolchainRequirement = Schema.Struct({
  tool: Schema.String,
  minimum: Schema.String,
  required: Schema.Boolean,
  why: Schema.String,
  upgrade: Schema.String,
  /** The `package.json` field that raised `minimum` above this build's own floor; null when the floor is the build's. */
  raisedBy: Schema.NullOr(Schema.Literals(['engines.node', 'packageManager'])),
})

/** A `package.json` field written as a range this table cannot order, with the shape that would read. */
const UnreadableFloor = Schema.Struct({
  field: Schema.String,
  value: Schema.String,
  hint: Schema.String,
})

export const ToolchainRequirements = Schema.Struct({
  /** The project `package.json` that raised a floor or wrote an unreadable one; null when the build's floors apply alone. */
  projectFile: Schema.NullOr(Schema.String),
  requirements: Schema.Array(ToolchainRequirement),
  unreadable: Schema.Array(UnreadableFloor),
})
export type ToolchainRequirements = typeof ToolchainRequirements.Type

export const toolchainRequirements = defineOperation({
  id: 'toolchain.requirements',
  kind: 'query',
  description:
    "The developer tools this installation drives on its host (node, pnpm, git, jj): for each, the oldest version it works with, whether it is required, why, and how to upgrade it, after the floors the project's package.json raises (`engines.node` as `>=x.y.z`, `packageManager` as `pnpm@x.y.z`). The table `mao doctor`'s tools check holds this machine to. Spawns nothing. Reads only.",
  input: Schema.Struct({}),
  output: ToolchainRequirements,
})
