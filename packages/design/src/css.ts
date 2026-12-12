import { createCss } from 'yumcss/css'
import { notrecodePreset } from './preset.ts'

/**
 * The one css instance of the web UI: the Vite plugin extracts every call on it into one atomic stylesheet. Authored
 * token names make the stylesheet publish the `--notre-*` plugin contract instead of hashed custom properties; the
 * extractor reads the same option from this instance, so build-time CSS and the runtime cannot disagree.
 */
export const css = createCss(notrecodePreset, { tokenVariableNames: 'authored' })
