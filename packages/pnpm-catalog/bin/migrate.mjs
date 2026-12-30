#!/usr/bin/env node
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, sep } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { parseJSON } from 'jsonc-eslint-parser'
import { isMap } from 'yaml'
import { catalogName, catalogSpecifier, readCatalogs } from '../analysis.mjs'
import { getDepCatalogName } from '../dist/catalog-rules.mjs'
import { lockfileDocument, MIGRATION_FIELDS, migrationDecision, migrationLock, overrideReferences, registryVersion, supportsCatalogs } from '../dist/migration.mjs'
import { workspaceManifests } from './manifests.mjs'
import { addMappings, applyEdits, documents } from './source-edits.mjs'

const WORKSPACE = 'pnpm-workspace.yaml'
const LOCKFILE = 'pnpm-lock.yaml'

function declarations(source) {
  const properties = parseJSON(source).body[0]?.expression?.properties ?? []
  return MIGRATION_FIELDS.flatMap((field) => {
    const section = properties.find(({ key }) => (key.value ?? key.name) === field)?.value
    return (section?.properties ?? []).flatMap(({ key, value }) =>
      typeof value.value === 'string'
        ? [{ field, name: key.value ?? key.name, specifier: value.value, range: value.range }]
        : [],
    )
  })
}

function pendingEntry(additions, catalog, name, value) {
  const entries = additions[catalog] ??= Object.create(null)
  entries[name] = value
}

function addCatalog(catalogs, additions, lockAdditions, lock, catalogPath, { name, specifier, field }, version) {
  const snapshot = catalog => lockAdditions[catalog]?.[name] ?? lock.getIn([...catalogPath, catalog, name], true)?.toJSON()
  let catalog
  for (const candidate of catalogs.keys()) {
    if (catalogSpecifier(catalogs, candidate, name) !== specifier)
      continue
    const entry = snapshot(candidate)
    const matches = typeof entry === 'string'
      ? entry === specifier && registryVersion(entry) === version
      : entry?.specifier === specifier && entry.version === version
    if (!version || entry === undefined || matches) {
      catalog = candidate
      break
    }
  }

  if (!catalog) {
    const group = getDepCatalogName(name, field)
    catalog = group
    for (let index = 2; Object.hasOwn(catalogs.get(catalog) ?? {}, name) || snapshot(catalog) !== undefined; index++)
      catalog = `${group}-${index}`

    if (!catalogs.has(catalog))
      catalogs.set(catalog, Object.create(null))
    Object.defineProperty(catalogs.get(catalog), name, { value: specifier, enumerable: true })
    pendingEntry(additions, catalog, name, specifier)
  }

  if (version && snapshot(catalog) === undefined)
    pendingEntry(lockAdditions, catalog, name, { specifier, version })
  return `catalog:${catalog}`
}

function writeChanges(originals, changes) {
  for (const [file] of changes) {
    if (readFileSync(file, 'utf8') !== originals.get(file))
      throw new Error(`${file} changed while preparing the migration. Run the command again.`)
  }

  const written = []
  try {
    for (const [file, contents] of changes) {
      written.push(file)
      writeFileSync(file, contents)
    }
  }
  catch (error) {
    const failed = written.reverse().filter((file) => {
      try {
        writeFileSync(file, originals.get(file))
        return false
      }
      catch {
        return true
      }
    })
    if (failed.length)
      throw new Error(`${error.message}. Could not restore ${failed.join(', ')}.`)
    throw error
  }
}

function migrate() {
  const { values } = parseArgs({ options: { help: { type: 'boolean', short: 'h' } } })
  if (values.help) {
    process.stdout.write('Usage: pnpm-catalog-migrate\nMove dependency ranges into catalogs using the existing pnpm lockfile.\n')
    return
  }

  const cwd = process.cwd()
  const originals = new Map()
  function read(file) {
    if (!originals.has(file)) {
      if (!realpathSync(file).startsWith(cwd + sep))
        throw new Error(`${file} points outside the workspace`)
      originals.set(file, readFileSync(file, 'utf8'))
    }
    return originals.get(file)
  }

  const root = JSON.parse(read('package.json').replace(/^\uFEFF/, ''))
  if (!supportsCatalogs(root))
    throw new Error('Catalog migration requires pnpm 9.5 or later. This workspace pins an earlier version.')

  const workspace = documents(read(WORKSPACE))[0]
  const config = workspace?.toJSON() ?? {}
  const lock = lockfileDocument(read(LOCKFILE))
  const layout = migrationLock(lock)
  if (!layout)
    throw new Error('Catalog migration requires a shared pnpm lockfile in format 9 or 13.')
  const { compact, catalogPath } = layout

  const hasV9Catalogs = !compact && isMap(lock.get('catalogs', true))
  const catalogs = readCatalogs(config)
  const rootReferences = overrideReferences(root, config.overrides)
  const additions = Object.create(null)
  const lockAdditions = Object.create(null)
  const lockEdits = []
  const changes = new Map()
  const skipped = new Map()
  const moved = new Set()
  let count = 0

  function skip(reason, name) {
    if (!skipped.has(reason))
      skipped.set(reason, new Set())
    skipped.get(reason).add(name)
  }

  for (const file of workspaceManifests(cwd, config.packages).sort()) {
    const directory = dirname(file)
    const source = read(file)
    const entries = declarations(source)
    const manifest = JSON.parse(source.replace(/^\uFEFF/, ''))
    const edits = []
    for (const entry of entries) {
      const { name, specifier, range } = entry
      if (catalogName(specifier) && specifier !== 'catalog:')
        continue
      if (file === 'package.json' && rootReferences.has(name)) {
        skip('referenced by an override', name)
        continue
      }
      const decision = migrationDecision(layout, directory, manifest, entry)
      if ('reason' in decision) {
        skip(decision.reason, name)
        continue
      }
      const { lockedSpecifier, version } = decision
      if (specifier === 'catalog:' && catalogSpecifier(catalogs, 'default', name) === undefined) {
        skip('missing default catalog entry', name)
        continue
      }

      const target = specifier === 'catalog:'
        ? 'catalog:default'
        : addCatalog(catalogs, additions, lockAdditions, lock, catalogPath, entry, version)
      if (lockedSpecifier) {
        const rendered = hasV9Catalogs && /^catalog:[\w.-]+$/.test(target) ? target : JSON.stringify(target)
        lockEdits.push([lockedSpecifier.range[0], lockedSpecifier.range[1], rendered])
      }
      edits.push([...range, JSON.stringify(target)])
      moved.add(name)
      count++
    }
    if (edits.length)
      changes.set(file, applyEdits(source, edits))
  }

  if (Object.keys(additions).length) {
    const edits = []
    addMappings(read(WORKSPACE), workspace?.contents, { catalogs: additions }, edits)
    const updated = applyEdits(read(WORKSPACE), edits)
    documents(updated)
    changes.set(WORKSPACE, updated)
  }
  if (Object.keys(lockAdditions).length) {
    const catalogEntries = catalogPath.reduceRight((entries, key) => ({ [key]: entries }), lockAdditions)
    addMappings(read(LOCKFILE), lock.contents, catalogEntries, lockEdits, hasV9Catalogs ? true : null)
  }
  if (lockEdits.length) {
    const updated = applyEdits(read(LOCKFILE), lockEdits)
    lockfileDocument(updated)
    changes.set(LOCKFILE, updated)
  }

  writeChanges(originals, changes)
  process.stdout.write(`Migrated ${count} dependency declarations.\n`)
  for (const [reason, names] of skipped)
    process.stdout.write(`Kept ${names.size} package names in manifests (${reason}): ${[...names].sort().join(', ')}\n`)
  for (const name of moved) {
    const variants = new Set()
    for (const catalog of catalogs.keys()) {
      const specifier = catalogSpecifier(catalogs, catalog, name)
      if (specifier === undefined)
        continue
      const snapshot = lockAdditions[catalog]?.[name] ?? lock.getIn([...catalogPath, catalog, name], true)?.toJSON()
      const version = typeof snapshot === 'string' ? snapshot : snapshot?.version
      variants.add(version ? `${specifier} (resolved ${version})` : specifier)
    }
    if (variants.size > 1)
      process.stdout.write(`Kept separate ranges or resolutions for ${name}: ${[...variants].join(', ')}\n`)
  }
}

try {
  migrate()
}
catch (error) {
  console.error(error.message)
  process.exitCode = 2
}
