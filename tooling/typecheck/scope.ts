import type { PackageScope } from './affected.ts'

const isInside = (file: string, directory: string): boolean => file === directory || file.startsWith(`${directory}/`)

/** The package a file belongs to: the deepest package directory above it, so a test package owns its own files. */
export const ownerOf = (file: string, packages: ReadonlyArray<PackageScope>): PackageScope | undefined =>
  packages.reduce<PackageScope | undefined>(
    (best, candidate) => (isInside(file, candidate.directory) && (best === undefined || candidate.directory.length > best.directory.length) ? candidate : best),
    undefined,
  )
