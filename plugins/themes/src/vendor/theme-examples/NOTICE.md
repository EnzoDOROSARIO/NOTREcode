# Vendored: Claude Code `theme-examples` scenes

- Source: https://github.com/anthropics/claude-plugins-official/tree/893173fb82a7184fcf3f08ae55930016d84fd588/plugins/theme-examples/hooks/scenes
- Revision: `893173fb82a7184fcf3f08ae55930016d84fd588`
- License: Apache License 2.0 (`LICENSE` in this folder), Copyright Anthropic, PBC.
- Taken from: dshfiles `plugins/@dshfiles/ui-styles/src/vendor/theme-examples` @ `637e0b47` (the owner's DSH plugins),
  which vendors the same revision.
- Changes: none. Each file builds one self-contained animated SVG (no script, no external reference) that
  `../../ui/scene.ts` paints as an image behind the conversation.
- Update policy: re-copy the `scenes/` folder from a newer revision, update the revision here, and rerun
  `pnpm exec vitest run plugins/themes/test` (the scene test checks every SVG stays self-contained).
