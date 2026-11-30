# Upload catalog fixture

A completed Worker upload that resolves in the real artifact catalog, proved in local workerd. Companion to
[`deploy/test/upload-catalog.system.test.ts`](../../upload-catalog.system.test.ts) and to the presigned-store proof in
[`deploy/test/uploads.system.test.ts`](../../uploads.system.test.ts).

## What it proves

`uploads.system.test.ts` proves the signed PUT: `POST /uploads` answers a SigV4 presigned URL, the bytes land in a real
`R2Bucket` binding, and `POST /uploads/<participant>/<id>/complete` reads the object back. Its `record` callback is
synthetic — it computes a content digest and answers `artifact:sha256:<digest>` — so nothing behind that URI exists to
read. This fixture closes that gap:

- the completion's `artifact:` id is an entry the `artifacts.put` kernel operation wrote, so `artifacts.get` answers
  those exact bytes and the metadata the entry keeps (size, media type, name, caller, pinned, no thread);
- `artifacts.list` holds exactly that one entry and reports its size as `totalBytes`;
- an upload that was started and never `PUT` creates no entry, and neither does an object the recorder refuses over its
  own read-back bound, even though the upload route accepted the body;
- after the isolated instance is restarted on the same persist directory, `artifacts.get` answers the same metadata and
  bytes from the Durable Object's SQLite, so the record is durable, not a per-isolate memo.

## The composition

One Durable Object, built from the same parts a deployment uses:

| Part                | What it is here                                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `makeWorkerApp`     | The production app (`deploy/src/worker-app.ts`), unmodified                                                       |
| `uploads.record`    | Reads the object back from the bucket, bounded, and calls `artifacts.put`                                         |
| `additionalPlugins` | `artifactsPlugin({ store: 'sqlite', cards: false, expose: false })`, over `durableObject(state.storage)`          |
| `expose`            | `workerExposedOperations` plus `artifacts.put`, `artifacts.get`, `artifacts.list` — this fixture's allowlist only |
| `env.UPLOADS`       | A workerd `R2Bucket` binding, persisted under the test's `.wrangler/state`                                        |
| `env.CATALOG`       | The Durable Object namespace: one instance per installation header, one SQLite database each                      |

The recorder is deliberately an in-process transport call to `artifacts.put`: the bytes travel as the operation's
`base64` source and the caller is the fixture's own scoped service participant, so no production route, token or
allowlist is widened. `artifactsPlugin({ expose: false })` marks no MCP tool, and `workerExposedOperations` in
`deploy/src/worker-app.ts` stays threads-only.

## Run it

```sh
pnpm exec vitest run deploy/test/upload-catalog.system.test.ts
```

The test bundles `worker.ts` with rolldown for workerd, writes a `wrangler.json` (Durable Object class
`UploadCatalogObject`, R2 binding `UPLOADS`, the caps as `vars`), starts `unstable_startWorker` on an ephemeral port,
and boots it a second time on the same persist directory for the restart case. Measured on this machine (Linux x86_64,
Node 24, pnpm workspace pinned by `.node-version`): ~6 s for the single test, two workerd boots and one bundle included.

## The red this fixture was written against

Swap the fixture's `record` for the synthetic digest callback (read the object back, `crypto.subtle.digest('SHA-256')`
it, answer `artifact:sha256:<hex>`) and the suite still completes with an `artifact:` id, then fails at the catalog:

```
AssertionError: artifacts.get found the completed upload:
{"_tag":"OperationFailed","operationId":"artifacts.get","error":{"_tag":"ArtifactNotFound",
"id":"sha256:0c80fa83…","hint":"List what is stored with artifacts.list; …"}}: expected 422 to equal 200
```

With the real recorder the same assertions pass, and the restart case reads the entry back. That is the difference this
fixture is for: a digest the route computed is not an artifact.

## What it does not prove, and what is sanitized

- No live Cloudflare and no live R2. The Worker serves the signed PUT itself (`endpoint` unset), so no S3 origin, no
  bucket, no account id exists in this tree.
- The credentials in `worker.ts` are look-alike strings; a signature is verified against them and against nothing else.
- No HTTP multipart: this is the presigned-PUT path only. A multipart route on the Workers runtime is
  `plans/17-verification-debt.md` NF4 and is not this proof.
- No production allowlist change: `artifacts.*` is exposed by this fixture only, and the hosted Worker's
  `workerExposedOperations` remains threads-only.
