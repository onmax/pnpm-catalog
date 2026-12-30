import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import legacy, { configs, plugin } from 'eslint-plugin-pnpm-catalog'
import catalog from 'pnpm-catalog'

test('both package names expose the same ESLint plugin', () => {
  assert.equal(legacy, catalog)
  assert.equal(plugin, catalog)
  assert.equal(configs, catalog.configs)
  assert.equal(plugin.meta.name, 'eslint-plugin-pnpm-catalog')
  assert.equal(configs.recommended[0].plugins['pnpm-catalog'], plugin)
})

const cli = fileURLToPath(import.meta.resolve('pnpm-catalog/check'))
const legacyCli = fileURLToPath(new URL('../check.mjs', import.meta.url))

test('checks only workspace manifests and never applies fixes', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const run = (bin = cli) => spawnSync(process.execPath, [bin], { cwd, encoding: 'utf8' })
  const workspace = join(cwd, 'pnpm-workspace.yaml')
  const root = join(cwd, 'package.json')
  const app = join(cwd, 'packages/app/package.json')
  const yaml = 'packages: [\'packages/*\', \'!packages/ignored\']\ncatalogs:\n  prod:\n    vue: ^3.5.0\n'
  mkdirSync(join(cwd, 'packages/app'), { recursive: true })
  mkdirSync(join(cwd, 'packages/ignored'))
  writeFileSync(workspace, yaml)
  writeFileSync(root, '{"devDependencies":{"vitest":"^3.0.0"}}')
  writeFileSync(app, '{"dependencies":{"vue":"catalog:missing"}}')
  writeFileSync(join(cwd, 'packages/ignored/package.json'), '{"dependencies":{"ignored":"1"}}')
  writeFileSync(join(cwd, 'eslint.config.mjs'), 'throw new Error("unexpected config load")')

  const invalid = run()
  assert.equal(invalid.status, 1, invalid.stderr)
  const legacyResult = run(legacyCli)
  assert.equal(legacyResult.status, 1, legacyResult.stderr)
  assert.equal(legacyResult.stdout, invalid.stdout)
  assert.match(invalid.stdout, /vitest/)
  assert.match(invalid.stdout, /catalog:missing/)
  assert.doesNotMatch(invalid.stdout, /ignored/)
  assert.equal(readFileSync(workspace, 'utf8'), yaml)
  assert.equal(readFileSync(root, 'utf8'), '{"devDependencies":{"vitest":"^3.0.0"}}')
  assert.equal(readFileSync(app, 'utf8'), '{"dependencies":{"vue":"catalog:missing"}}')

  writeFileSync(root, '{}')
  writeFileSync(app, '{"dependencies":{"vue":"catalog:prod","local":"workspace:*","dist":"../../dist"}}')
  const valid = run()
  assert.equal(valid.status, 0, valid.stderr || valid.stdout)

  writeFileSync(workspace, 'packages: [')
  assert.equal(run().status, 2)
})

test('a workspace file without packages covers only the root manifest, as in pnpm', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const run = () => spawnSync(process.execPath, [cli], { cwd, encoding: 'utf8' })
  mkdirSync(join(cwd, 'packages/app/test/fixture'), { recursive: true })
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'catalogs:\n  prod:\n    vue: ^3.5.0\n')
  writeFileSync(join(cwd, 'package.json'), '{"dependencies":{"vue":"catalog:prod"}}')
  writeFileSync(join(cwd, 'packages/app/test/fixture/package.json'), '{"dependencies":{"nested":"^1.0.0"}}')

  const rootOnly = run()
  assert.equal(rootOnly.status, 0, rootOnly.stderr || rootOnly.stdout)

  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages: [\'packages/**\']\ncatalogs:\n  prod:\n    vue: ^3.5.0\n')
  const listed = run()
  assert.equal(listed.status, 1, listed.stderr)
  assert.match(listed.stdout, /nested/)
})

test('recommended fixes preserve versions in named catalogs on the first run and a report writes nothing', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const eslint = fileURLToPath(new URL('./bin/eslint.js', import.meta.resolve('eslint/package.json')))
  const workspace = join(cwd, 'pnpm-workspace.yaml')
  const app = join(cwd, 'apps/web/package.json')
  mkdirSync(join(cwd, 'apps/web'), { recursive: true })
  writeFileSync(workspace, 'packages:\n  - apps/*\n')
  writeFileSync(app, '{"dependencies":{"vue":"^3.5.0"},"devDependencies":{"vitest":"^3.0.0"}}')
  writeFileSync(join(cwd, 'eslint.config.mjs'), `import { configs } from '${import.meta.resolve('eslint-plugin-pnpm-catalog')}'
export default configs.recommended`)

  const before = { manifest: readFileSync(app, 'utf8'), yaml: readFileSync(workspace, 'utf8') }
  const report = spawnSync(process.execPath, [eslint, 'apps/web/package.json'], { cwd, encoding: 'utf8' })
  assert.equal(report.status, 1, report.stderr + report.stdout)
  assert.match(report.stdout, /2 errors and 0 warnings potentially fixable/)
  assert.deepEqual({ manifest: readFileSync(app, 'utf8'), yaml: readFileSync(workspace, 'utf8') }, before)

  function fix() {
    const result = spawnSync(process.execPath, [eslint, '--fix', 'apps/web/package.json'], { cwd, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr + result.stdout)
    assert.doesNotMatch(result.stderr, /ESLintCircularFixesWarning/)
    return { manifest: readFileSync(app, 'utf8'), yaml: readFileSync(workspace, 'utf8') }
  }

  const first = fix()
  assert.deepEqual(JSON.parse(first.manifest), {
    dependencies: { vue: 'catalog:frontend' },
    devDependencies: { vitest: 'catalog:test' },
  })
  assert.match(first.yaml, /frontend:\s+vue: \^3\.5\.0/)
  assert.match(first.yaml, /test:\s+vitest: \^3\.0\.0/)
  assert.doesNotMatch(first.yaml, /^catalog:/m)
  assert.deepEqual(fix(), first)
})

test('the CLI checks override targets without editing either file', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const run = () => spawnSync(process.execPath, [cli], { cwd, encoding: 'utf8' })
  const workspace = join(cwd, 'pnpm-workspace.yaml')
  const root = join(cwd, 'package.json')
  const yaml = `catalog: {a: ^1}
catalogs: {tools: {"@org/cli": ^2}}
overrides:
  a: "catalog:"
  "parent>@org/cli@>=2": catalog:tools
  other: ^1
`
  const manifest = '{"pnpm":{"overrides":{"parent>@org/cli@^2":"catalog:tools"}}}'
  writeFileSync(workspace, yaml)
  writeFileSync(root, manifest)
  const valid = run()
  assert.equal(valid.status, 0, valid.stderr || valid.stdout)

  const invalidYaml = `${yaml}  "parent>@org/missing@^2": catalog:tools\n`
  const invalidManifest = manifest.replace('catalog:tools', 'catalog:missing')
  writeFileSync(workspace, invalidYaml)
  writeFileSync(root, invalidManifest)
  const invalid = run()
  assert.equal(invalid.status, 1, invalid.stderr)
  assert.match(invalid.stdout, /7:29\s+error.*@org\/missing/)
  assert.match(invalid.stdout, /catalog:missing.*@org\/cli/)
  assert.match(invalid.stdout, /2 problems/)
  assert.equal(readFileSync(workspace, 'utf8'), invalidYaml)
  assert.equal(readFileSync(root, 'utf8'), invalidManifest)
})

test('recommended checks distinguish pnx scripts, overrides and unused catalog entries', async (t) => {
  const { ESLint } = await import('eslint')
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, 'packages/app'), { recursive: true })
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({
    scripts: { clean: 'pnx shx@catalog: rm -rf dist', info: 'echo pnx stale@catalog:' },
    pnpm: { overrides: { 'parent>b@^2': 'catalog:tools' } },
  }))
  writeFileSync(join(cwd, 'packages/app/package.json'), JSON.stringify({
    scripts: { build: 'pnpm build:app && pnpm dlx "@org/cli@catalog:tools" build' },
  }))
  const yaml = `packages: ["packages/*"]
catalog: {entries: {shx: ^0.4.0, stale: ^1}, unused: prune}
catalogs:
  tools: {"@org/cli": ^2, a: ^1, b: ^2}
overrides:
  "parent>a@>=1": catalog:tools
  c: catalog:missing
`
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), yaml)
  const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: configs.recommended })
  const [result] = await eslint.lintFiles(['pnpm-workspace.yaml'])
  assert.deepEqual(result.messages.map(({ messageId, line }) => [messageId, line]), [
    ['unusedCatalogItem', 2],
    ['invalidCatalog', 7],
  ])
  assert.match(result.messages[0].message, /stale/)
  assert.equal(result.messages[0].ruleId, 'pnpm-catalog/yaml-no-unused-catalog-item')

  writeFileSync(join(cwd, 'packages/app/package.json'), '{')
  const [partial] = await eslint.lintFiles(['pnpm-workspace.yaml'])
  assert.deepEqual(partial.messages.map(({ messageId }) => messageId), ['invalidCatalog'])
})

test('only the root manifest contributes pnpm.overrides', async (t) => {
  const { ESLint } = await import('eslint')
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, 'packages/app'), { recursive: true })
  writeFileSync(join(cwd, 'package.json'), '{}')
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), `packages: ["packages/*"]
catalogs: {tools: {ignored: ^1, pinned: ^2, resolved: ^3}}
`)
  writeFileSync(join(cwd, 'packages/app/package.json'), JSON.stringify({
    pnpm: { overrides: { ignored: 'catalog:tools', missing: 'catalog:unknown' } },
    overrides: { pinned: 'catalog:tools' },
    resolutions: { resolved: 'catalog:tools' },
  }))

  const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: configs.recommended })
  const [yaml] = await eslint.lintFiles(['pnpm-workspace.yaml'])
  assert.deepEqual(yaml.messages.map(message => message.messageId), ['unusedCatalogItem'])
  assert.match(yaml.messages[0].message, /ignored/)

  const result = spawnSync(process.execPath, [cli], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)

  rmSync(join(cwd, 'package.json'))
  const [withoutRoot] = await eslint.lintFiles(['pnpm-workspace.yaml'])
  assert.deepEqual(withoutRoot.messages, yaml.messages)
})

test('CLI --help prints usage without requiring a workspace file', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, [cli, '--help'], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Usage: pnpm-catalog-check/)
})

test('CLI catches broken references in non-enforced fields and malformed package.json files', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const run = () => spawnSync(process.execPath, [cli], { cwd, encoding: 'utf8' })
  mkdirSync(join(cwd, 'packages/app'), { recursive: true })
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages: ["packages/*"]\ncatalogs:\n  prod:\n    vue: ^3.5.0\n')
  writeFileSync(join(cwd, 'package.json'), '{}')

  for (const [label, manifest, expected] of [
    ['peerDependencies', { peerDependencies: { vue: 'catalog:missing' } }, /catalog:missing/],
    ['optionalDependencies', { optionalDependencies: { vue: 'catalog:missing' } }, /catalog:missing/],
    ['resolutions', { resolutions: { vue: 'catalog:missing' } }, /catalog:missing/],
    ['overrides', { overrides: { 'parent>@org/dep@>=2': 'catalog:missing' } }, /@org\/dep/],
  ]) {
    writeFileSync(join(cwd, 'packages/app/package.json'), JSON.stringify(manifest))
    const result = run()
    assert.equal(result.status, 1, `${label}: ${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, expected, label)
  }

  writeFileSync(join(cwd, 'packages/app/package.json'), '{invalid')
  const malformed = run()
  assert.equal(malformed.status, 1, malformed.stderr)
  assert.ok(malformed.stdout.includes(join('packages', 'app', 'package.json')), malformed.stdout)
})

test('migration and ESLint use the same catalog names', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-names-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const migrate = fileURLToPath(new URL('../../pnpm-catalog/bin/migrate.mjs', import.meta.url))
  const eslint = fileURLToPath(new URL('./bin/eslint.js', import.meta.resolve('eslint/package.json')))
  const manifest = JSON.stringify({
    dependencies: { 'zod': '^3.0.0', 'unmatched-package': '^1.0.0', 'dayjs': '^1.0.0' },
    devDependencies: { vitest: '^3.0.0' },
  })
  const lock = `lockfileVersion: '9.0'
settings: {}
catalogs:
  shared:
    dayjs: { specifier: ^1.0.0, version: 1.11.0 }
importers:
  .:
    dependencies:
      zod: { specifier: ^3.0.0, version: 3.25.0 }
      unmatched-package: { specifier: ^1.0.0, version: 1.0.0 }
      dayjs: { specifier: ^1.0.0, version: 1.11.0 }
    devDependencies:
      vitest: { specifier: ^3.0.0, version: 3.2.0 }
`
  function run(name, args) {
    const workspace = join(cwd, name)
    mkdirSync(workspace)
    writeFileSync(join(workspace, 'package.json'), manifest)
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), 'packages: []\ncatalogs: {shared: {dayjs: ^1.0.0}}\n')
    writeFileSync(join(workspace, 'pnpm-lock.yaml'), lock)
    writeFileSync(join(workspace, 'eslint.config.mjs'), `import { configs } from '${import.meta.resolve('eslint-plugin-pnpm-catalog')}'
export default configs.recommended`)
    const result = spawnSync(process.execPath, args, { cwd: workspace, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr + result.stdout)
    return JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'))
  }

  const fixed = run('eslint', [eslint, '--fix', 'package.json'])
  assert.deepEqual(fixed, {
    dependencies: { 'zod': 'catalog:utils', 'unmatched-package': 'catalog:prod', 'dayjs': 'catalog:shared' },
    devDependencies: { vitest: 'catalog:test' },
  })
  assert.deepEqual(run('migration', [migrate]), fixed)
})

test('migration preserves divergent resolutions, source text and published peer ranges', (t) => {
  const bin = fileURLToPath(new URL('../../pnpm-catalog/bin/migrate.mjs', import.meta.url))
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-migrate-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const workspace = 'packages: [packages/*]\n\n# Keep this setting as written\nautoInstallPeers: false\ncatalog: { kleur: "4.1.5" } # keep the default\n'
  const a = '{"name":"a", "dependencies":{"kleur":"catalog:", "@example/colors":"^1.0.0"}, "peerDependencies":{"@example/colors":">=1 <2"}}\n'
  const b = '{\n  "dependencies": { "@example/colors": "~1.1.0" },\n  "name": "b"\n}\n'
  const lock = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: false
  excludeLinksFromLockfile: false

catalogs:
  default:
    kleur:
      specifier: 4.1.5
      version: 4.1.5

importers:

  .: {}

  packages/a:
    dependencies:
      kleur:
        specifier: 'catalog:'
        version: 4.1.5
      '@example/colors':
        specifier: ^1.0.0 # keep this comment
        version: 1.0.1

  packages/b:
    dependencies:
      '@example/colors':
        specifier: ~1.1.0
        version: 1.1.1

packages:
  kleur@4.1.5: { resolution: {} }
  '@example/colors@1.0.1': { resolution: {} }
  '@example/colors@1.1.1': { resolution: {} }

snapshots:
  kleur@4.1.5: {}
  '@example/colors@1.0.1': {}
  '@example/colors@1.1.1': {}
`
  const files = {
    'package.json': '{"private":true}\n',
    'pnpm-workspace.yaml': workspace,
    'pnpm-lock.yaml': lock,
    'packages/a/package.json': a,
    'packages/b/package.json': b,
  }
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), text)
  }
  const run = (runtime, args) => {
    const result = spawnSync(runtime, args, { cwd, encoding: 'utf8' })
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
  }
  const read = name => readFileSync(join(cwd, name), 'utf8')
  run(process.execPath, [bin])
  assert.match(read('packages/a/package.json'), /^\{"name":"a", "dependencies":\{"kleur":"catalog:.+", "@example\/colors":"catalog:.+"\}, "peerDependencies":\{"@example\/colors":">=1 <2"\}\}\n$/)
  assert.match(read('packages/b/package.json'), /^\{\n {2}"dependencies": \{ "@example\/colors": "catalog:.+" \},\n {2}"name": "b"\n\}\n$/)
  assert.ok(read('pnpm-workspace.yaml').includes('# Keep this setting as written\nautoInstallPeers: false\n'))
  assert.ok(read('pnpm-workspace.yaml').includes('catalog: { kleur: "4.1.5" } # keep the default\n'))
  assert.ok(read('pnpm-workspace.yaml').includes('^1.0.0'))
  assert.ok(read('pnpm-workspace.yaml').includes('~1.1.0'))
  for (const suffix of [' # keep this comment\n        version: 1.0.1\n', '\n        version: 1.1.1\n', lock.slice(lock.indexOf('packages:\n  kleur@'))])
    assert.ok(read('pnpm-lock.yaml').includes(suffix))
  assert.match(read('pnpm-lock.yaml'), /'@example\/colors':\n {6}specifier: \^1\.0\.0/)
  assert.match(read('pnpm-lock.yaml'), /specifier: catalog:prod # keep this comment/)
  const first = Object.keys(files).map(read)
  run(process.execPath, [bin])
  assert.deepEqual(Object.keys(files).map(read), first)
  run(process.execPath, [cli])
})

test('preserves dependencies of a directory installed through file:', (t) => {
  const bin = fileURLToPath(new URL('../../pnpm-catalog/bin/migrate.mjs', import.meta.url))
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-migrate-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const snapshot = `packages:
  local@file:packages/local:
    dependencies:
      picocolors: { specifier: ^1.0.0, version: 1.0.1 }
`
  const lock = `lockfileVersion: '13.0'
settings: {}
projects:
  .:
    dependencies:
      local: { specifier: 'file:packages/local', version: 'file:packages/local' }
  packages/local:
    dependencies:
      picocolors: { specifier: ^1.0.0, version: 1.0.1 }
    devDependencies:
      kleur: { specifier: ^4.1.0, version: 4.1.5 }
  packages/other:
    dependencies:
      picocolors: { specifier: ^1.0.0, version: 1.0.1 }
${snapshot}`
  const files = {
    'package.json': '{"dependencies":{"local":"file:packages/local"}}\n',
    'packages/local/package.json': '{"name":"local","dependencies":{"picocolors":"^1.0.0"},"devDependencies":{"kleur":"^4.1.0"}}\n',
    'packages/other/package.json': '{"name":"other","dependencies":{"picocolors":"^1.0.0"}}\n',
    'pnpm-workspace.yaml': 'packages: [packages/*]\n',
    'pnpm-lock.yaml': lock,
  }
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), text)
  }
  const run = spawnSync(process.execPath, [bin], { cwd, encoding: 'utf8' })
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`)
  const read = name => readFileSync(join(cwd, name), 'utf8')
  assert.match(read('packages/local/package.json'), /"picocolors":"\^1\.0\.0"/)
  assert.match(read('packages/local/package.json'), /"kleur":"catalog:dev"/)
  assert.match(read('packages/other/package.json'), /"picocolors":"catalog:prod"/)
  assert.ok(read('pnpm-lock.yaml').includes(snapshot))
  assert.match(run.stdout, /local file package/)
})

test('moves hosted Git dependencies with recorded versions and preserves direct archives', (t) => {
  const bin = fileURLToPath(new URL('../../pnpm-catalog/bin/migrate.mjs', import.meta.url))
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-migrate-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const hosted = 'github:example/hosted#v1.0.0'
  const hostedArchive = 'https://codeload.github.com/example/hosted/tar.gz/1234567'
  const archive = 'https://example.com/plain.tgz'
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ dependencies: { hosted, plain: archive } }))
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages: []\n')
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      hosted: { specifier: '${hosted}', version: '${hostedArchive}' }
      plain: { specifier: '${archive}', version: '${archive}' }
packages:
  'hosted@${hostedArchive}':
    resolution: { gitHosted: true, tarball: '${hostedArchive}' }
    version: 1.0.0
  'plain@${archive}':
    resolution: { tarball: '${archive}' }
    version: 1.0.0
`)
  const run = spawnSync(process.execPath, [bin], { cwd, encoding: 'utf8' })
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`)
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).dependencies, {
    hosted: 'catalog:prod',
    plain: archive,
  })
  const lock = readFileSync(join(cwd, 'pnpm-lock.yaml'), 'utf8')
  assert.ok(lock.includes(`hosted: { specifier: "catalog:prod", version: '${hostedArchive}' }`))
  assert.ok(lock.includes(`plain: { specifier: '${archive}', version: '${archive}' }`))
  assert.match(lock, /catalogs:\s+prod:\s+hosted:\s+specifier: github:example\/hosted#v1\.0\.0\s+version: 1\.0\.0/)
})

test('migration reuses an exact compact npm alias snapshot', (t) => {
  const bin = fileURLToPath(new URL('../../pnpm-catalog/bin/migrate.mjs', import.meta.url))
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-migrate-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const alias = 'npm:typescript@7.1.2'
  const workspace = `packages: []
catalogs: {shared: {ts: '${alias}'}}
`
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ dependencies: { ts: alias } }))
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), workspace)
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), `lockfileVersion: '13.0'
settings: {catalogs: {shared: {ts: '${alias}'}}}
projects:
  .:
    dependencies: {ts: '${alias}'}
`)
  const run = spawnSync(process.execPath, [bin], { cwd, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(readFileSync(join(cwd, 'pnpm-workspace.yaml'), 'utf8'), workspace)
  assert.equal(JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).dependencies.ts, 'catalog:shared')
})

test('migration keeps distinct hosted Git commits with the same package version', (t) => {
  const bin = fileURLToPath(new URL('../../pnpm-catalog/bin/migrate.mjs', import.meta.url))
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-migrate-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const hosted = 'github:example/hosted#main'
  const archive = 'https://codeload.github.com/example/hosted/tar.gz'
  const manifest = JSON.stringify({ dependencies: { hosted } })
  writeFileSync(join(cwd, 'package.json'), manifest)
  mkdirSync(join(cwd, 'app'))
  writeFileSync(join(cwd, 'app/package.json'), manifest)
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages: [app]\n')
  const lock = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      hosted: { specifier: '${hosted}', version: '${archive}/1234567' }
  app:
    dependencies:
      hosted: { specifier: '${hosted}', version: '${archive}/7654321' }
packages:
  'hosted@${archive}/1234567': { resolution: { gitHosted: true }, version: 1.0.0 }
  'hosted@${archive}/7654321': { resolution: { gitHosted: true }, version: 1.0.0 }
`
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), lock)
  const run = spawnSync(process.execPath, [bin], { cwd, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(readFileSync(join(cwd, 'pnpm-lock.yaml'), 'utf8'), lock)
  for (const file of ['package.json', 'app/package.json'])
    assert.equal(readFileSync(join(cwd, file), 'utf8'), manifest)

  // Different recorded versions can be represented in separate catalogs.
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), lock.replace(/1\.0\.0 \}\n$/, '2.0.0 }\n'))
  const rerun = spawnSync(process.execPath, [bin], { cwd, encoding: 'utf8' })
  assert.equal(rerun.status, 0, rerun.stderr)
  const references = ['package.json', 'app/package.json'].map(file =>
    JSON.parse(readFileSync(join(cwd, file), 'utf8')).dependencies.hosted,
  )
  assert.deepEqual(references.sort(), ['catalog:prod', 'catalog:prod-2'])
})

test('checks invalid catalog references from the first read of each manifest', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pnpm-catalog-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, 'app'))
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages: [app]\ncatalogs: {ui: {vue: ^3}, tools: {vitest: ^3}}\n')
  writeFileSync(join(cwd, 'package.json'), '{}')
  writeFileSync(join(cwd, 'app/package.json'), '{"dependencies":{"vue":"catalog:ui","vitest":"catalog:ui"}}')
  writeFileSync(join(cwd, 'once.mjs'), `import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { resolve } from 'node:path'
const read = fs.readFile
let seen = false
fs.readFile = (file, ...args) => {
  if (resolve(String(file)) === resolve('app/package.json')) {
    if (seen) throw new Error('manifest read twice')
    seen = true
  }
  return read(file, ...args)
}
syncBuiltinESMExports()`)
  const result = spawnSync(process.execPath, ['--import', './once.mjs', cli], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stdout, /catalog:ui.*vitest/)
  assert.match(result.stdout, /1 problem/)
})
