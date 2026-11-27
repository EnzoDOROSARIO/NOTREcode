import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/** Internal composition seam; argv can contain private configuration and is never exposed as a tool. */
export const harnessVersionTargets = defineOperation({
  id: 'harness.versionTargets',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Struct({ agent: Schema.String, protocol: Schema.String, binary: Schema.String, args: Schema.Array(Schema.String) })),
})
