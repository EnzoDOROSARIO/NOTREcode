# Run a registry

A registry is a static `notrecode.catalog.json` file. Discover reads the NOTREcode repository's own file by default, and
anyone can host one: a file at any https URL, or a git repository read as `github:owner/repo[#ref][:path]`. A registry is
untrusted data: adding one only adds a source, installing from it still asks for the permissions the plugin declares, and
its signatures are shown, never enforced.

## The document

```json
{
  "version": 2,
  "plugins": [
    {
      "id": "greeter",
      "name": "Greeter",
      "description": "Greets people.",
      "source": "github:ada/monorepo#v2.0.0",
      "version": "2.0.0",
      "integrity": "sha256-…",
      "path": "plugins/greeter",
      "manifest": "https://raw.githubusercontent.com/ada/monorepo/v2.0.0/plugins/greeter/notrecode.plugin.json"
    }
  ],
  "packs": [
    { "id": "team-pack", "name": "Team pack", "description": "Our review setup.", "source": "github:ada/packs#v1", "version": "1.0.0" }
  ]
}
```

Version 1 (`{ "version": 1, "plugins": [...] }`) stays readable. Version 2 adds `packs` and a release's `path`: `source`
is what `plugins.install` fetches (npm, a git tag, a tarball URL), `path` is the subdirectory that holds the plugin when
the repository is a monorepo, and `integrity` is the `sha256-…` content hash the install checks — a release that publishes
one is refused if the fetched tree hashes differently. A release may also carry `signature` (`did` and `sig`, an Ed25519
did:key over `id`, `version`, `source` and `integrity`), `pitch`, `area`, `tags`, `icon`, `recommended`, `useCases`,
`features`, `screenshots` and `manifest`; an entry that does not decode costs that entry, never the page.

## Publish one

`notre plugins publish --index notrecode.catalog.json --write` writes the release you are about to tag into the file: the
source, the version, the content hash, the manifest URL and the subdirectory. Without `--write` it prints the entry and
changes nothing. Commit the file, host it wherever it is reachable over https (a GitHub `raw.githubusercontent.com` URL
works with no hosting at all: `github:ada/registry`), then any installation can add it.

## Use one

```text
$ notre plugins catalog check-source https://ada.dev/notrecode.catalog.json
● fresh 2 plugins  https://ada.dev/notrecode.catalog.json
  + Greeter (greeter)
  = Team pack (team-pack) already here or listed earlier
notre plugins catalog add-source <url> adds it
```

In the app, Discover's Catalogs group takes the address, shows the same preview, and adds the registry only once you
press it; a registry that did not answer can still be added on purpose. Each row refreshes on its own and says how many
releases arrived (`+N`) since the copy it replaced. The grid can be filtered to one registry and grouped by registry, and
the catalog sources are `notre plugins catalog sources [source] --refresh`.

The default registry is this repository's own file: it seeds the plugin-author guide's Scratchpad, pinned to a commit with its `path`, `integrity` and manifest URL.

The plugin manager's README has the operation table and the settings (`catalog.sources`, `catalog.maxAgeHours`,
`catalog.enabled`): [plugin-manager](../../plugins/plugin-manager/README.md#catalog-sources).
