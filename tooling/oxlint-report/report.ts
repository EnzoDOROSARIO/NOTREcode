import { Schema } from 'effect'

/**
 * oxlint's `--format=json` report, decoded once for every tool that reads it: `lint:changed`, the rule tests under
 * `tooling/antislop/test`, and the knip gate, whose findings take the same diagnostic shape.
 */
const Diagnostic = Schema.Struct({
  code: Schema.String,
  severity: Schema.String,
  message: Schema.String,
  filename: Schema.String,
  labels: Schema.Array(Schema.Struct({ span: Schema.Struct({ line: Schema.Number }) })),
})
export type OxlintDiagnostic = typeof Diagnostic.Type

export class OxlintReport {
  static readonly fromJson = Schema.fromJsonString(Schema.Struct({ diagnostics: Schema.Array(Diagnostic) }))

  /** `file:line message` of every finding of one rule. */
  static findingsOf(input: { readonly diagnostics: ReadonlyArray<OxlintDiagnostic>; readonly rule: string }): ReadonlyArray<string> {
    return input.diagnostics
      .filter(diagnostic => diagnostic.code === input.rule)
      .map(diagnostic => `${diagnostic.filename}:${diagnostic.labels[0]?.span.line ?? 0} ${diagnostic.message}`)
  }
}
