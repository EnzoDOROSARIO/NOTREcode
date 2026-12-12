import { slugify, titleCase } from './strings.js'

export const headingOf = title => ({ id: slugify(title), text: titleCase(title) })
