#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { parseArgs } from 'node:util'

const ENFORCE_FIELDS = ['dependencies', 'devDependencies']
const ALLOWED_PROTOCOLS = ['workspace', 'link', 'file']
const REFERENCE_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
  'packageManager',
  'pnpm.overrides',
  'resolutions',
  'overrides',
  'pnpm-workspace',
]

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function getFieldObject(root, fieldName) {
  let node = root
  for (const segment of fieldName.split('.')) {
    if (!isObject(node) || !Object.hasOwn(node, segment))
      return undefined
    node = node[segment]
  }
  return isObject(node) ? node : undefined
}

function hasManifestIssues(manifest, isRoot, catalogs, analysis) {
  if (!isObject(manifest))
    return false

  for (const fieldName of ENFORCE_FIELDS) {
    const section = getFieldObject(manifest, fieldName)
    if (!section)
      continue
    for (const specifier of Object.values(section)) {
      if (typeof specifier !== 'string')
        continue
      if (/^catalog:.+/.test(specifier))
        continue
      if (analysis.bareLocalPathProtocol(specifier) || ALLOWED_PROTOCOLS.some(protocol => specifier.startsWith(protocol)))
        continue
      return true
    }
  }

  for (const fieldName of REFERENCE_FIELDS) {
    if (fieldName === 'pnpm.overrides' && !isRoot)
      continue
    const section = getFieldObject(manifest, fieldName)
    if (!section)
      continue
    for (const [key, specifier] of Object.entries(section)) {
      if (typeof specifier !== 'string')
        continue
      const catalog = analysis.catalogName(specifier)
      if (!catalog)
        continue
      const packageName = fieldName === 'pnpm.overrides' || fieldName === 'overrides'
        ? analysis.overridePackageName(key)
        : key
      if (analysis.catalogSpecifier(catalogs, catalog, packageName) === undefined)
        return true
    }
  }

  return false
}

async function check() {
  const { values } = parseArgs({ options: { help: { type: 'boolean', short: 'h' } } })
  if (values.help) {
    process.stdout.write('Usage: pnpm-catalog-check\nCheck named catalogs from the pnpm workspace root without writing files.\n')
    return
  }

  const [{ parsePnpmWorkspaceYaml }, { workspaceManifests }, analysis] = await Promise.all([
    import('pnpm-workspace-yaml'),
    import('./manifests.mjs'),
    import('../analysis.mjs'),
  ])

  const yaml = await readFile('pnpm-workspace.yaml', 'utf8')
  const workspace = parsePnpmWorkspaceYaml(yaml)
  const [error] = workspace.getDocument().errors
  if (error)
    throw error
  const config = workspace.toJSON()
  const manifests = workspaceManifests(process.cwd(), config?.packages)
  const catalogs = analysis.readCatalogs(config)

  const dirty = []
  for (const reference of analysis.catalogOverrides(config?.overrides)) {
    if (analysis.catalogSpecifier(catalogs, reference.catalog, reference.name) === undefined) {
      dirty.push({ filePath: 'pnpm-workspace.yaml', text: yaml })
      break
    }
  }

  const manifestIssues = await Promise.all(manifests.map(async (filePath) => {
    const text = await readFile(filePath, 'utf8')
    try {
      if (!hasManifestIssues(JSON.parse(text), filePath === 'package.json', catalogs, analysis))
        return
    }
    catch {
      // Let ESLint report malformed JSON with its original location.
    }
    return { filePath, text }
  }))
  for (const issue of manifestIssues) {
    if (issue)
      dirty.push(issue)
  }

  if (!dirty.length)
    return

  const [{ ESLint }, { configs }] = await Promise.all([
    import('eslint'),
    import('pnpm-catalog'),
  ])

  // ESLint evaluates fixers even during a check. Disable the rules' queued YAML writes too.
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [
      {
        ...configs.recommended[0],
        rules: {
          'pnpm-catalog/json-enforce-named-catalogs': ['error', { autofix: false }],
          'pnpm-catalog/json-valid-catalog-reference': 'error',
        },
      },
      {
        ...configs.recommended[1],
        rules: { 'pnpm-catalog/yaml-valid-catalog-reference': 'error' },
      },
    ],
  })
  const results = []
  for (const { filePath, text } of dirty)
    results.push(...await eslint.lintText(text, { filePath }))
  results.sort((a, b) => a.filePath.localeCompare(b.filePath))
  const formatter = await eslint.loadFormatter('stylish')
  const output = await formatter.format(results)
  if (output)
    process.stdout.write(output)
  if (results.some(result => result.errorCount))
    process.exitCode = 1
}

check().catch((error) => {
  console.error(error.message)
  process.exitCode = 2
})
