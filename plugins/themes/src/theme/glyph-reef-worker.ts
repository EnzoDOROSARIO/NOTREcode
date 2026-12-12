/// <reference lib="webworker" />
import { serveThemeScene } from '@notrecode/web-plugin/theme-scene-worker'
import { glyphReef } from './glyph-reef-scene.ts'

/** Glyph Reef's worker: the scene on the canvas the page hands over, at the theme's frame budget. */
serveThemeScene({ renderer: '2d', contextOptions: { alpha: false }, start: context => glyphReef(context) })
