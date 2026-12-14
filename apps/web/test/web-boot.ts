import * as WebTesting from '@notrecode/web-testing'
import { checkout } from '@notrecode/web-testing/checkout'
import { registerWebBoot } from '@notrecode/web-plugin/testing-registry'

/**
 * The browser harness this checkout hands `@notrecode/web-plugin/testing`: a plugin's `test/` imports the contract, and
 * the first import of it loads this module by path. It is not imported statically by anything, which is the point
 * (knip.jsonc lists it as an entry): the app keeps its own assembly, and no package depends on it.
 */
registerWebBoot({ ...WebTesting, checkout })
