import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getPnpmWorkspace } from './workspace'

it('shares catalogs across manifests until a proposed or accepted fix changes them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-catalog-'))
  vi.useFakeTimers()
  try {
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'catalogs:\n  ui:\n    vue: ^3\n')
    const first = getPnpmWorkspace(join(dir, 'package.json'))!
    const catalogs = first.getCatalogs()
    const second = getPnpmWorkspace(join(dir, 'app/package.json'))!
    expect(second.getCatalogs()).toBe(catalogs)
    first.setPackageNoConflicts('ui', 'pinia', '^3')
    expect(second.getCatalogs().get('ui')).toEqual({ vue: '^3', pinia: '^3' })
    second.queueWrite('ui', 'vite', '^7')
    expect(first.getCatalogs().get('ui')?.vite).toBe('^7')
  }
  finally {
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  }
})
