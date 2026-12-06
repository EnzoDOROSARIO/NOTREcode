// What the Operations frame lists, decided apart from how it draws (`operations.js`), so a test reads the same file the
// frame loads. A classic script: the sandboxed frame has an opaque origin, which a module script's CORS fetch would need
// the server to allow.
;(() => {
  const namespaceOf = id => {
    const cut = id.indexOf('.')
    return cut < 0 ? id : id.slice(0, cut)
  }
  const nameOf = id => {
    const cut = id.indexOf('.')
    return cut < 0 ? id : id.slice(cut + 1)
  }
  /** `extended`: a plugin decorates, guards or observes it (its plan is more than its implementation). */
  const extended = row => !row.direct && row.contributions > 1
  /**
   * `unprovided`: a seam — an operation one plugin provides for another, never for a person — whose provider is not
   * enabled. Nothing a caller can call fails because of it: the caller's plugin-facing operation answers instead, and
   * this half has no plan yet.
   */
  const unprovided = row => row.seam === true && row.implementedBy === null
  /** Only an operation a caller can actually hit and fail is unresolved; an unprovided seam is not an error. */
  const unresolved = row => row.unresolved !== null && !unprovided(row)
  const keeps = (row, filters) => {
    if (filters.kind !== '' && row.kind !== filters.kind) return false
    if (filters.only === 'extended' && !extended(row)) return false
    if (filters.only === 'unresolved' && !unresolved(row)) return false
    const query = filters.query.trim().toLowerCase()
    return query === '' || row.id.toLowerCase().includes(query) || row.description.toLowerCase().includes(query)
  }
  /** Swagger UI's tag sections: one group per namespace, alphabetical, its operations alphabetical by name. */
  const group = (rows, filters) => {
    const groups = new Map()
    for (const row of rows) {
      if (!keeps(row, filters)) continue
      const namespace = namespaceOf(row.id)
      const list = groups.get(namespace) ?? []
      list.push({ ...row, name: nameOf(row.id) })
      groups.set(namespace, list)
    }
    return [...groups.keys()]
      .sort((a, b) => a.localeCompare(b))
      .map(namespace => ({ namespace, rows: groups.get(namespace).sort((a, b) => a.name.localeCompare(b.name)) }))
  }
  const counts = rows => ({
    all: rows.length,
    query: rows.filter(row => row.kind === 'query').length,
    mutation: rows.filter(row => row.kind === 'mutation').length,
    stream: rows.filter(row => row.kind === 'stream').length,
    subscription: rows.filter(row => row.kind === 'subscription').length,
    extended: rows.filter(extended).length,
    unresolved: rows.filter(unresolved).length,
  })
  globalThis.operationsView = { group, counts, extended, unprovided }
})()
