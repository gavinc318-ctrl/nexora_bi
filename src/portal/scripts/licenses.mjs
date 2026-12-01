// Licence scan of the portal's whole npm dependency tree, and the third-party notices (DD-102 note 2026-11-25).
//
//   node scripts/licenses.mjs --check   (npm run licenses; part of npm run build): fail on any finding, and fail if
//                                        the committed list differs from what this build found
//   node scripts/licenses.mjs --write   (npm run licenses:write): the same, then rewrite the committed list
//
// Run after the bundle: it reads build/bundle-modules.json (vite.config.mjs), the modules the bundler actually put
// into dist. A package is "distributed" when at least one of its modules is in that list -- not by dependencies
// versus devDependencies (DD-102 note).
//
// What it checks, over every package in package-lock.json (installed or not, all platforms):
//   * a distributed package's licence is on DISTRIBUTED; any other package's on BUILD_ONLY. A licence on neither
//     list, or a package without a licence, stops the build: it is a decision for the licence register (LD-09),
//     not for this script
//   * React, React DOM, Ant Design and its style engine exist once: a second copy would bundle two contexts, and the
//     style sink of src/antd-root.tsx would silently stop applying to the other copy
// What it writes:
//   * dist/third-party-notices.txt: for each distributed package its name, version, licence, and the text of its
//     licence and NOTICE files (MIT and Apache-2.0 require them to travel with the code). A distributed package
//     whose npm package carries no licence file takes it from licenses-supplement/<name, / as __>.txt (the text
//     from the package's upstream repository, with its source); without either, the build stops
//   * ../../compliance/portal-npm-licenses.csv (with --write): package, version, licence, distributed, scope
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const CSV = join(root, '../../compliance/portal-npm-licenses.csv')
const NOTICES = join(root, 'dist/third-party-notices.txt')

// Distributed with the product: permissive licences only, and the font licence (DD-102 note, item 5)
const DISTRIBUTED = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'CC0-1.0', 'OFL-1.1'])
// Used only while building, never shipped: the same, plus what was actually found and is not GPL-class.
// MPL-2.0: lightningcss, Vite's CSS processor (file-level copyleft on its own source; its output is not covered).
// Approved for build-time use by the Mac side, 2026-12-01 (DD-102 note); never on the distributed list.
const BUILD_ONLY = new Set([...DISTRIBUTED, 'MPL-2.0'])
const SINGLE_COPY = ['react', 'react-dom', 'antd', '@ant-design/cssinjs']
const SUPPLEMENT = join(root, 'licenses-supplement')

const mode = process.argv[2]
if (mode !== '--check' && mode !== '--write') {
  console.error('usage: licenses.mjs --check | --write')
  process.exit(2)
}

// ---- SPDX expressions: id, (expr), a AND b, a OR b, id WITH exception -------------------------------------------
function permitted(expression, allowed) {
  const tokens = expression.replace(/[()]/g, (p) => ` ${p} `).trim().split(/\s+/)
  let i = 0
  const factor = () => {
    if (tokens[i] === '(') {
      i += 1
      const v = or()
      if (tokens[i++] !== ')') throw new Error(`unbalanced licence expression: ${expression}`)
      return v
    }
    let id = tokens[i++]
    if (tokens[i] === 'WITH') {
      id = `${id} WITH ${tokens[i + 1]}`
      i += 2
    }
    if (!id || ['AND', 'OR', ')'].includes(id)) throw new Error(`malformed licence expression: ${expression}`)
    return allowed.has(id)
  }
  const and = () => {
    let v = factor()
    while (tokens[i] === 'AND') {
      i += 1
      v = factor() && v
    }
    return v
  }
  const or = () => {
    let v = and()
    while (tokens[i] === 'OR') {
      i += 1
      v = and() || v
    }
    return v
  }
  const result = or()
  if (i !== tokens.length) throw new Error(`malformed licence expression: ${expression}`)
  return result
}

// ---- The tree, and what the bundle contains ---------------------------------------------------------------------
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
if (lock.lockfileVersion !== 3) {
  console.error(`licenses: package-lock.json is version ${lock.lockfileVersion}, expected 3 (licence per package)`)
  process.exit(1)
}
const packages = Object.entries(lock.packages)
  .filter(([key]) => key !== '')
  .map(([key, entry]) => ({
    key,
    name: entry.name ?? key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length),
    version: entry.version,
    license: entry.license,
    scope: [entry.dev ? 'dev' : 'prod', entry.optional ? 'optional' : null].filter(Boolean).join(' '),
  }))
const byKey = new Map(packages.map((p) => [p.key, p]))

const modulesFile = join(root, 'build/bundle-modules.json')
if (!existsSync(modulesFile)) {
  console.error('licenses: build/bundle-modules.json is missing; run the bundle first (npm run bundle)')
  process.exit(1)
}
const distributed = new Set()
for (const id of JSON.parse(readFileSync(modulesFile, 'utf8'))) {
  const path = relative(root, id.replace(/^\0/, '').replace(/\?.*$/, '')).split(sep).join('/')
  if (!path.includes('node_modules/')) continue
  // The innermost package directory that contains the module: the longest lock key that is a prefix of its path
  let key = null
  for (let at = path.indexOf('node_modules/'); at !== -1; at = path.indexOf('node_modules/', at + 1)) {
    const rest = path.slice(at + 'node_modules/'.length).split('/')
    const candidate = path.slice(0, at) + 'node_modules/' + rest.slice(0, rest[0].startsWith('@') ? 2 : 1).join('/')
    if (byKey.has(candidate)) key = candidate
  }
  if (key === null) {
    console.error(`licenses: bundled module ${path} belongs to no package of package-lock.json`)
    process.exit(1)
  }
  distributed.add(key)
}

// ---- Checks -----------------------------------------------------------------------------------------------------
const findings = []
for (const p of packages) {
  const shipped = distributed.has(p.key)
  if (!p.license) {
    findings.push(`${p.name}@${p.version}: no licence in package-lock.json`)
    continue
  }
  const allowed = shipped ? DISTRIBUTED : BUILD_ONLY
  let ok
  try {
    ok = permitted(p.license, allowed)
  } catch (err) {
    findings.push(`${p.name}@${p.version}: ${err.message}`)
    continue
  }
  if (!ok) {
    findings.push(`${p.name}@${p.version}: ${p.license} is not on the ${shipped ? 'distributed' : 'build-only'} list`)
  }
}
for (const name of SINGLE_COPY) {
  const copies = packages.filter((p) => p.name === name)
  if (copies.length !== 1) findings.push(`${name}: ${copies.length} copies in package-lock.json, expected exactly one`)
}

// ---- Notices ----------------------------------------------------------------------------------------------------
const LICENCE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/i
const shippedPackages = packages
  .filter((p) => distributed.has(p.key))
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
const sections = []
for (const p of shippedPackages) {
  const dir = join(root, p.key)
  const files = readdirSync(dir).filter((f) => LICENCE_FILE.test(f)).sort()
  const texts = files.map((f) => `--- ${f} ---\n${readFileSync(join(dir, f), 'utf8').trim()}\n`)
  if (!files.some((f) => !/^notice/i.test(f))) {
    const supplement = join(SUPPLEMENT, `${p.name.replace('/', '__')}.txt`)
    if (!existsSync(supplement)) {
      findings.push(
        `${p.name}@${p.version}: distributed, but carries no licence file; add its text from upstream as ` +
          `licenses-supplement/${p.name.replace('/', '__')}.txt`,
      )
      continue
    }
    texts.unshift(`--- licenses-supplement/${p.name.replace('/', '__')}.txt ---\n${readFileSync(supplement, 'utf8').trim()}\n`)
  }
  sections.push(`${'='.repeat(78)}\n${p.name} ${p.version}\nLicence: ${p.license}\n\n${texts.join('\n')}`)
}

if (findings.length) {
  for (const f of findings) console.error(`licenses: ${f}`)
  console.error(`licenses: ${findings.length} finding(s); nothing written. A new licence is a decision for LD-09.`)
  process.exit(1)
}

writeFileSync(
  NOTICES,
  'OSS911 BI portal: third-party software\n\n' +
    'The portal includes the following open-source packages. Each is listed with its version, its licence and the\n' +
    'licence and notice texts it carries. Generated at build time from the packages actually bundled.\n\n' +
    sections.join('\n') +
    '\n',
)

const csvField = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
const csv =
  'package,version,license,distributed,scope\n' +
  [...packages]
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version) || a.key.localeCompare(b.key))
    .map((p) => [p.name, p.version, p.license, distributed.has(p.key) ? 'yes' : 'no', p.scope].map(csvField).join(','))
    .join('\n') +
  '\n'
const committed = existsSync(CSV) ? readFileSync(CSV, 'utf8') : ''
if (mode === '--write') {
  writeFileSync(CSV, csv)
  console.log(`licenses: ${packages.length} packages, ${shippedPackages.length} distributed; list written`)
} else if (committed !== csv) {
  console.error(
    'licenses: compliance/portal-npm-licenses.csv differs from this build (dependencies or the bundle changed).\n' +
      'Regenerate it with npm run licenses:write, review the difference, and commit it with the change.',
  )
  process.exit(1)
} else {
  console.log(`licenses: ${packages.length} packages, ${shippedPackages.length} distributed; list matches`)
}
