/* oxlint-disable no-restricted-imports -- measurement tool: it loads a package by path and times a child process */
/**
 * Measures the YumCSS source scan (what the text gate saves in parsing) and the pure cores next to the native ones.
 *
 *   node bench.mjs corpus <repository> <corpus.bin>          every script under apps, packages and plugins `src`
 *   node bench.mjs run <yumcss package> <corpus.bin> [rounds] [native binary...]
 *
 * Every line is `<core> <count> <hash> <best ns>`; a native binary whose counts or hashes differ fails the run.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [mode, ...args] = process.argv.slice(2)

const writeCorpus = (repository, output) => {
  const listed = execFileSync('git', ['-C', repository, 'ls-files', '--', 'apps', 'packages', 'plugins'], { encoding: 'utf8', maxBuffer: 1 << 28 })
  const files = listed.split('\n').filter(file => /\/src\/.*\.tsx?$/u.test(file) && !file.endsWith('.d.ts'))
  const records = files.flatMap(file => {
    const bytes = readFileSync(join(repository, file))
    return [Buffer.from(`${bytes.length}\n`), bytes]
  })
  writeFileSync(output, Buffer.concat(records))
  console.log(`${files.length} files`)
}

const readCorpus = path => {
  const corpus = readFileSync(path)
  const files = []
  for (let at = 0; at < corpus.length;) {
    const newline = corpus.indexOf(10, at)
    const end = newline + 1 + Number(corpus.toString('latin1', at, newline))
    files.push(corpus.subarray(newline + 1, end))
    at = end
  }
  return files
}

const encoder = new TextEncoder()

const mix = (hash, value) => (Math.imul(hash, 31) + value) >>> 0

const gateCore = accepts => files => {
  let count = 0
  let hash = 0
  files.forEach((code, index) => {
    if (!accepts(code)) return
    count += 1
    hash = mix(hash, index)
  })
  return { count, hash }
}

const positionsCore = positionOf => files => {
  let count = 0
  let hash = 0
  for (const code of files)
    for (let at = code.indexOf('css'); at !== -1; at = code.indexOf('css', at + 1)) {
      const { line, column } = positionOf(code, at)
      count += 1
      hash = mix(mix(hash, line), column)
    }
  return { count, hash }
}

const looseGate = code => code.includes('\\') || code.includes('css') || code.includes('Css') || code.includes('design')

const positionBySplitting = (code, offset) => {
  const before = code.slice(0, offset)
  return { line: before.split('\n').length, column: offset - (before.lastIndexOf('\n') + 1) + 1 }
}

const sizeCore = sizeOf => files => {
  let hash = 0
  for (const text of files) hash = mix(hash, sizeOf(text))
  return { count: files.length, hash }
}

/** The version before the table: up to nine comparisons per character. */
const sizeByComparing = text => {
  let bytes = 2
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) bytes += 2
    else if (code < 0x20) bytes += 6
    else if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index += 1
      } else bytes += 6
    } else if (code >= 0xdc00 && code <= 0xdfff) bytes += 6
    else bytes += 3
  }
  return bytes
}

const plainText = /^[ !#-[\]-~]*$/u

const measure = (name, rounds, files, core) => {
  let best = Infinity
  let result
  for (let round = 0; round < rounds; round++) {
    const started = process.hrtime.bigint()
    result = core(files)
    best = Math.min(best, Number(process.hrtime.bigint() - started))
  }
  console.log(`${name} ${result.count} ${result.hash} ${best}`)
  return result
}

const run = async (yumcss, corpusPath, rounds = '20', ...binaries) => {
  const load = file => import(pathToFileURL(join(resolve(yumcss), 'src/vite', file)).href)
  const { createCssImportGate } = await load('css-import-gate.ts')
  const { sourcePosition } = await load('source-position.ts')
  const { parseSync } = createRequire(join(resolve(yumcss), 'package.json'))('oxc-parser')
  const mayImportCss = createCssImportGate(['css', 'design'])
  const bytes = readCorpus(corpusPath)
  // One character per byte, so columns are byte columns like the native ones.
  const latin1 = bytes.map(file => file.toString('latin1'))

  measure('gate-before', Number(rounds), latin1, gateCore(looseGate))
  const gate = measure('gate', Number(rounds), latin1, gateCore(mayImportCss))
  measure('positions-before', 2, latin1, positionsCore(positionBySplitting))
  const positions = measure('positions', Number(rounds), latin1, positionsCore(sourcePosition))

  const parse = (name, files) => {
    let native = 0
    let decode = 0
    for (const code of files) {
      const started = performance.now()
      const result = parseSync('file.tsx', code, { lang: 'tsx', sourceType: 'module' })
      const parsed = performance.now()
      // The parser hands the tree over as JSON; reading `program` turns it into objects.
      void result.program
      native += parsed - started
      decode += performance.now() - parsed
    }
    console.log(`parse-${name} files=${files.length} native_ms=${native.toFixed(0)} decode_ms=${decode.toFixed(0)}`)
  }
  const sources = bytes.map(file => file.toString('utf8'))
  parse('warm-up', sources.slice(0, 200))
  parse('loose-gate', sources.filter(looseGate))
  parse('import-gate', sources.filter(mayImportCss))

  const { jsonByteSize } = await import(new URL('../../plugins/tracing/src/json-size.ts', import.meta.url).href)
  const size = measure('json-size', Number(rounds), sources, sizeCore(jsonByteSize))
  // Messages are short texts: the same files, cut into lines.
  const lines = sources.flatMap(text => text.split('\n'))
  // `gate`: a text with nothing to escape is its length, everything else goes through the shipped function.
  const candidates = {
    before: sizeByComparing,
    gate: text => (plainText.test(text) ? text.length + 2 : jsonByteSize(text)),
    stringify: text => encoder.encode(JSON.stringify(text)).length,
  }
  const lineSize = measure('json-size-lines', Number(rounds), lines, sizeCore(jsonByteSize))
  for (const [name, sizeOf] of Object.entries(candidates)) {
    const whole = measure(`json-size/${name}`, Number(rounds), sources, sizeCore(sizeOf))
    const short = measure(`json-size-lines/${name}`, Number(rounds), lines, sizeCore(sizeOf))
    if (whole.hash !== size.hash || short.hash !== lineSize.hash) {
      console.log(`${name} DIFFERENT`)
      process.exitCode = 1
    }
  }

  const expected = { gate, positions, 'json-size': size }
  for (const binary of binaries) {
    const output = execFileSync(resolve(binary), [rounds], { input: readFileSync(corpusPath), encoding: 'utf8' })
    for (const line of output.trim().split('\n')) {
      const [core, count, hash, best] = line.split(' ')
      const same = Number(count) === expected[core].count && Number(hash) === expected[core].hash
      console.log(`${binary} ${core} ${count} ${hash} ${best}${same ? '' : ' DIFFERENT'}`)
      if (!same) process.exitCode = 1
    }
  }
}

if (mode === 'corpus') writeCorpus(...args)
else if (mode === 'run') await run(...args)
else {
  console.error('Usage: node bench.mjs corpus <repository> <corpus.bin> | run <yumcss package> <corpus.bin> [rounds] [native binary...]')
  process.exitCode = 1
}
