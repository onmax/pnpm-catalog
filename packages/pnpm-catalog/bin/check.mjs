#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import * as util from 'node:util'
import { parseDocument } from 'yaml'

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

function runRule(rule, ruleId, filename, ast, options = []) {
  const messages = []
  const templates = rule.meta?.messages ?? {}
  let warning = false
  let ruleOptions = options
  const lines = new Set()
  const blocks = []
  for (const { type, value, loc } of ast.comments ?? []) {
    const [directive] = value.trim().split(/\s-{2,}\s/u)
    if (type === 'Block' && /^eslint\s/u.test(directive)) {
      // ESLint accepts a comma-separated rule map without surrounding braces.
      const config = parseDocument(`{${directive.slice(6)}}`, { schema: 'failsafe' })
      if (!config.errors.length) {
        const setting = config.get(ruleId)
        const severity = setting?.items?.[0]?.value ?? setting
        if (severity === '0' || /^off$/i.test(severity))
          return []
        if (setting !== undefined) {
          warning = severity === '1' || /^warn$/i.test(severity)
          const inlineOptions = setting?.items?.[1]?.toJSON()
          if (options.length && isObject(inlineOptions))
            ruleOptions = [{ ...inlineOptions, ...options[0] }]
        }
      }
    }
    const match = /^eslint-(disable-next-line|disable-line|disable|enable)(?:\s(.+))?$/su.exec(directive.trim())
    if (!match)
      continue
    const [, action, names] = match
    if (names && !names.split(',').some(name => name.trim().replace(/^(['"])(.*)\1$/su, '$2') === ruleId))
      continue
    if (action === 'disable-next-line')
      lines.add(loc.end.line + 1)
    else if (action === 'disable-line' && loc.start.line === loc.end.line)
      lines.add(loc.start.line)
    else if (type === 'Block' && (action === 'disable' || action === 'enable'))
      blocks.push({ ...loc.start, disabled: action === 'disable' })
  }

  rule.create({
    filename,
    options: ruleOptions,
    sourceCode: { ast },
    report({ loc, messageId, message, data }) {
      const raw = messageId && templates[messageId]
        ? templates[messageId].replace(/\{\{\s*([^{}\s]+)\s*\}\}/gu, (m, k) => (data && Object.hasOwn(data, k) ? String(data[k]) : m))
        : String(message ?? '')
      const start = loc?.start ?? loc
      messages.push({ line: start?.line ?? 0, column: start?.column !== undefined ? start.column + 1 : 0, message: raw, ruleId, warning })
    },
  })
  return messages.filter(({ line, column }) => {
    const block = blocks.findLast(pos => pos.line < line || (pos.line === line && pos.column < column))
    return !lines.has(line) && !block?.disabled
  })
}

function formatStylish(results) {
  const color = process.env.FORCE_COLOR !== undefined
    ? !/^(?:0|false)$/i.test(process.env.FORCE_COLOR)
    : Boolean(process.stdout.isTTY) && !process.env.NO_COLOR
  const paint = (fmt, text) => (color && util.styleText ? util.styleText(fmt, text) : text)
  let output = '\n'
  let count = 0
  let warnings = 0

  for (const { filePath, messages } of results) {
    if (!messages.length)
      continue
    count += messages.length
    output += `${paint('underline', filePath)}\n`
    const rows = messages.map(m => [String(m.line || 0), String(m.column || 0), m.message.replace(/([^ ])\.$/u, '$1'), m.ruleId || '', m.warning])
    const lineW = Math.max(...rows.map(r => r[0].length))
    const colW = Math.max(...rows.map(r => r[1].length))
    const msgW = Math.max(...rows.map(r => r[2].length))
    for (const [line, col, msg, ruleId, warning] of rows) {
      if (warning)
        warnings++
      const label = warning ? paint('yellow', 'warning') : paint('red', 'error')
      const pos = `${' '.repeat(lineW - line.length)}${paint('dim', `${line}:${col}`)}${' '.repeat(colW - col.length)}`
      const tail = ruleId ? `  ${' '.repeat(msgW - msg.length)}${paint('dim', ruleId)}` : ''
      output += `  ${pos}  ${label}  ${msg}${tail}\n`
    }
    output += '\n'
  }

  if (!count)
    return ''
  const errors = count - warnings
  const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`
  const summary = `${plural(count, 'problem')} (${plural(errors, 'error')}, ${plural(warnings, 'warning')})`
  return `${output}${paint(errors ? 'red' : 'yellow', paint('bold', `\u2716 ${summary}`))}\n`
}

async function check() {
  const { values } = util.parseArgs({ options: { help: { type: 'boolean', short: 'h' } } })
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
      // Let jsonc-eslint-parser report malformed JSON with its original location.
    }
    return { filePath, text }
  }))
  for (const issue of manifestIssues) {
    if (issue)
      dirty.push(issue)
  }

  if (!dirty.length)
    return

  const [
    { parseForESLint: parseJSON },
    { jsonEnforceNamedCatalogs, jsonValidCatalogReference, parseYAML, yamlValidCatalogReference },
  ] = await Promise.all([
    import('jsonc-eslint-parser'),
    import('../dist/check-rules.mjs'),
  ])

  const results = []
  for (const { filePath, text } of dirty) {
    const fullPath = resolve(filePath)
    const messages = []
    const isWorkspace = filePath === 'pnpm-workspace.yaml'
    const parse = isWorkspace ? parseYAML : parseJSON
    let ast
    try {
      ast = parse(text, { filePath: fullPath }).ast
    }
    catch (parseError) {
      messages.push({
        line: parseError.lineNumber ?? 0,
        column: parseError.column ?? 0,
        message: `Parsing error: ${parseError.message}`,
        ruleId: '',
      })
      results.push({ filePath: fullPath, messages })
      continue
    }

    if (isWorkspace) {
      messages.push(...runRule(yamlValidCatalogReference, 'pnpm-catalog/yaml-valid-catalog-reference', fullPath, ast))
    }
    else {
      messages.push(
        ...runRule(jsonEnforceNamedCatalogs, 'pnpm-catalog/json-enforce-named-catalogs', fullPath, ast, [{ autofix: false }]),
        ...runRule(jsonValidCatalogReference, 'pnpm-catalog/json-valid-catalog-reference', fullPath, ast),
      )
    }
    messages.sort((a, b) => (a.line - b.line) || (a.column - b.column))
    results.push({ filePath: fullPath, messages })
  }

  results.sort((a, b) => a.filePath.localeCompare(b.filePath))
  const output = formatStylish(results)
  if (output)
    process.stdout.write(output)
  if (results.some(result => result.messages.some(message => !message.warning)))
    process.exitCode = 1
}

check().catch((error) => {
  console.error(error.message)
  process.exitCode = 2
})
