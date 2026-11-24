import { createCss } from 'yumcss/css'
import { maocodePreset } from './preset.ts'

/** The one css instance of the web UI: the Vite plugin extracts every call on it into one atomic stylesheet. */
export const css = createCss(maocodePreset)
