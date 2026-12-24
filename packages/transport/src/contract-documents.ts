import { type SchemaAST, SchemaRepresentation } from 'effect'
import { ProtocolError } from './errors.ts'
import { Sha256 } from './sha256.ts'

/** No `$id`: the language host rebuilds these documents, and Effect's importer resolves `$defs` only at the root. */
export const standaloneDocument = (canonical: SchemaAST.AST) => {
  const document = SchemaRepresentation.toJsonSchemaDocument(SchemaRepresentation.toRepresentation(canonical))
  const definitions = Object.keys(document.definitions).length > 0 ? { $defs: document.definitions } : {}
  return { $schema: 'https://json-schema.org/draft/2020-12/schema', ...document.schema, ...definitions }
}

const encoder = new TextEncoder()

/** SHA-256 of `text` as lowercase hex, in the caller's own task. */
export const textHash = (text: string): string => {
  const hasher = Sha256.hasher()
  hasher.update(encoder.encode(text))
  return hasher.digestHex()
}

/**
 * A contract the client and the server hold in two versions: `local` and `remote` are their fingerprints. It is kept here,
 * not in the client, because no difference shows before this code has loaded.
 */
export class ContractDrift {
  readonly remote: string
  /** What refuses the call, with why the difference is not a safe one. */
  readonly refusal: (reason?: string) => ProtocolError

  constructor(options: { readonly operation: string; readonly local: string; readonly remote: string }) {
    const { operation, local, remote } = options
    this.remote = remote
    this.refusal = reason =>
      new ProtocolError({
        kind: 'contract',
        message: `${operation}: this client's contract (fingerprint ${local}) differs from the server's (${remote})${reason === undefined ? '' : `: ${reason}`}; the call was not sent`,
        hint: `Run the same version of the plugin that defines ${operation} on both sides (compare with operations.contracts { ids: ["${operation}"] } on each), or upgrade the older side.`,
      })
  }
}
