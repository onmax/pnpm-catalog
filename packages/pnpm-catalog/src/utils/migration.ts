import type { Document, Scalar, YAMLMap } from 'yaml'
import { posix } from 'node:path'
import { isMap, isScalar, parseAllDocuments, visit } from 'yaml'
import { overridePackageName } from '../../analysis.mjs'

export const MIGRATION_FIELDS = ['devDependencies', 'dependencies', 'optionalDependencies'] as const

export interface WorkspaceManifest {
  packageManager?: string
  devEngines?: { packageManager?: { name?: string, version?: string } }
  engines?: { pnpm?: string }
  pnpm?: { overrides?: Record<string, unknown> }
}

export function supportsCatalogs(root: WorkspaceManifest): boolean {
  const manager = root.devEngines?.packageManager
  const pin = root.packageManager?.match(/^pnpm@(.+)/)?.[1]
    ?? (manager?.name === 'pnpm' ? manager.version : undefined)
    ?? root.engines?.pnpm
  const match = /^(\d+)\.(\d+)\.\d+/.exec(pin ?? '')
  if (!match)
    return true
  const major = Number(match[1])
  return major > 9 || (major === 9 && Number(match[2]) >= 5)
}

export function overrideReferences(root: WorkspaceManifest, workspaceOverrides?: Record<string, unknown>): Set<string> {
  return new Set([
    ...Object.values(root.pnpm?.overrides ?? {}),
    ...Object.values(workspaceOverrides ?? {}),
  ].flatMap(value => typeof value === 'string' && value.startsWith('$') ? [value.slice(1)] : []))
}

interface MigrationLock {
  document: Document
  compact: boolean
  importers: YAMLMap
  catalogPath: string[]
  selectors: { selector: string, name: string, parent: string, specifier: unknown }[]
  filePackages: Set<string>
  hostedGitReferences: Map<string, number>
}

export function lockfileDocument(source: string): Document | undefined {
  const documents = parseAllDocuments(source, { uniqueKeys: false })
  for (const document of documents) {
    if (document.errors.length)
      throw document.errors[0]
    // YAML compares each key to all previous keys by default. pnpm uses scalar keys.
    visit(document, {
      Map(_, map) {
        const keys = new Set()
        for (const { key } of map.items) {
          if (key !== null && !isScalar(key))
            throw new Error('Expected scalar mapping keys in pnpm-lock.yaml.')
          const value = key?.value ?? null
          if (keys.has(value))
            throw new Error(`Duplicate key "${value}" in pnpm-lock.yaml.`)
          keys.add(value)
        }
      },
    })
  }
  return documents.at(-1)
}

export function migrationLock(lock: Document | undefined): MigrationLock | undefined {
  if (!lock)
    return
  const version = String(lock.get('lockfileVersion'))
  const compact = version === '13.0'
  const importers = lock.get(compact ? 'projects' : 'importers', true)
  if ((!compact && version !== '9.0') || !isMap(importers))
    return
  const overrides = lock.getIn(compact ? ['settings', 'overrides'] : ['overrides'], true)
  const selectors = Object.entries(isMap(overrides) ? overrides.toJSON() : {}).map(([selector, specifier]) => ({
    selector,
    name: overridePackageName(selector),
    parent: selector.slice(0, selector.search(/[^ |@]>/) + 1),
    specifier,
  }))
  const filePackages = new Set<string>()
  const hostedGitReferences = new Map<string, number>()
  const packages = lock.get('packages', true)
  if (isMap(packages)) {
    for (const { key, value } of packages.items) {
      if (!isScalar(key) || typeof key.value !== 'string')
        continue
      const metadata = isMap(value) ? value : undefined
      if (!compact && metadata?.getIn(['resolution', 'gitHosted']) === true) {
        const name = key.value.slice(0, key.value.indexOf('@', 1))
        const identity = `${name}@${registryVersion(metadata.get('version'))}`
        hostedGitReferences.set(identity, (hostedGitReferences.get(identity) ?? 0) + 1)
      }
      const directory = compact ? /@file:(.+)$/.exec(key.value)?.[1] : metadata?.getIn(['resolution', 'directory'])
      if (typeof directory === 'string')
        filePackages.add(posix.normalize(directory))
    }
  }
  return {
    document: lock,
    compact,
    importers,
    catalogPath: compact ? ['settings', 'catalogs'] : ['catalogs'],
    selectors,
    filePackages,
    hostedGitReferences,
  }
}

export function registryVersion(reference: unknown): string | undefined {
  // Catalog snapshots store registry versions. Importers keep their peer and patch suffixes.
  return typeof reference === 'string'
    ? /^(?:(?:npm:)?(?:@[\w.-]+\/)?[\w.-]+@)?(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)(?:\(|$)/.exec(reference)?.[1]
    : undefined
}

function isRegistrySpecifier(specifier: string): boolean {
  return /^(?:npm:(?:@[\w.-]+\/)?[\w.-]+(?:@[\w*~^<>=. |+-]*)?|[\w*~^<>=. |+-]*)$/.test(specifier)
    && specifier !== '.' && specifier !== '..'
}

interface ProjectManifest {
  name?: string
  devDependencies?: Record<string, unknown>
  dependencies?: Record<string, unknown>
  optionalDependencies?: Record<string, unknown>
}

interface MigrationEntry {
  name: string
  field: typeof MIGRATION_FIELDS[number]
  specifier: string
}

type MigrationDecision = { reason: string, unlocked?: true, mismatch?: true } | { lockedSpecifier?: Scalar, version?: string }

export function migrationDecision(
  lock: MigrationLock,
  directory: string,
  manifest: ProjectManifest,
  { name, field, specifier }: MigrationEntry,
): MigrationDecision {
  const fieldIndex = MIGRATION_FIELDS.indexOf(field)
  const importer = lock.importers.get(directory, true)
  const published = field !== 'devDependencies' && lock.filePackages.has(directory)
  if (published && !isMap(importer))
    return { reason: 'published dependencies of a local file package' }
  if (!isMap(importer))
    return { reason: 'missing importer', unlocked: true }

  const shadowed = MIGRATION_FIELDS.slice(fieldIndex + 1).some(laterField =>
    typeof manifest[laterField]?.[name] === 'string',
  )
  const overridden = lock.selectors.some(item => item.selector === name)
  const updateLock = !shadowed && !overridden
  const dependency = importer.getIn([field, name], true)
  const hasDependency = dependency !== undefined || MIGRATION_FIELDS.some(candidate => importer.hasIn([candidate, name]))
  const lockedSpecifier = isMap(dependency) ? dependency.get('specifier', true) : dependency
  const lockedValue = isScalar(lockedSpecifier) ? lockedSpecifier.value : undefined
  const scoped = lock.selectors.filter(item => item.name === name && item.selector !== name
    && (!item.parent || item.parent === manifest.name || item.parent.startsWith(`${manifest.name}@`)))
  const matchesOverride = typeof lockedValue === 'string' && scoped.some(item => item.specifier === lockedValue)
  const mismatch = updateLock && hasDependency && lockedValue !== specifier && !matchesOverride ? true : undefined
  if (published)
    return { reason: 'published dependencies of a local file package', mismatch }
  if (scoped.length)
    return { reason: 'scoped override', mismatch }
  if (!hasDependency && !shadowed)
    return { reason: 'missing dependency in the lockfile', unlocked: true }
  const reference = isMap(dependency) ? dependency.get('version') ?? lockedValue : lockedValue
  if (updateLock && typeof reference === 'string' && /^(?:link:|file:|workspace:)/.test(reference))
    return { reason: 'local path or non-registry specifier', mismatch }

  let version = registryVersion(reference)
  if (specifier !== 'catalog:' && !isRegistrySpecifier(specifier)) {
    const snapshot = !lock.compact && updateLock && typeof reference === 'string'
      ? lock.document.getIn(['packages', `${name}@${reference}`], true)
      : undefined
    if (!isMap(snapshot))
      return { reason: 'local path or non-registry specifier', mismatch }
    if (snapshot.getIn(['resolution', 'gitHosted']) === true) {
      version = registryVersion(snapshot.get('version'))
      if ((lock.hostedGitReferences.get(`${name}@${version}`) ?? 0) > 1)
        return { reason: 'different locked Git references', mismatch }
    }
    else if (reference === specifier && /^https?:/.test(specifier) && snapshot.getIn(['resolution', 'tarball']) === reference) {
      version = reference
    }
    else {
      return { reason: 'local path or non-registry specifier', mismatch }
    }
  }
  if (!updateLock)
    return {}
  if (!isScalar(lockedSpecifier) || lockedSpecifier.value !== specifier || (specifier !== 'catalog:' && !version))
    return { reason: 'no matching registry resolution in the lockfile', mismatch }
  return { lockedSpecifier, version }
}

export function recordsCustomField(lock: MigrationLock, directory: string, manifest: ProjectManifest, field: string, name: string): boolean {
  const importer = lock.importers.get(directory, true)
  if (!isMap(importer))
    return false
  return importer.hasIn([field, name]) || (field === 'peerDependencies' && MIGRATION_FIELDS.some(candidate =>
    importer.hasIn([candidate, name]) && typeof manifest[candidate]?.[name] !== 'string',
  ))
}
