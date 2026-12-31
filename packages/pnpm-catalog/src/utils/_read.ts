import type { PnpmWorkspaceYaml } from 'pnpm-workspace-yaml'
import type { WorkspaceManifest } from './migration'
import fs from 'node:fs'
import { findUpSync } from 'find-up-simple'
import { dirname } from 'pathe'
import { parsePnpmWorkspaceYaml } from 'pnpm-workspace-yaml'
import { readCatalogs } from '../../analysis.mjs'
import { lockfileDocument, migrationLock, overrideReferences, supportsCatalogs } from './migration'

type Lock = ReturnType<typeof migrationLock> | null
const locks = new Map<string, { mtime: number, size: number, lock: Lock }>()

function readLock(path: string): Lock {
  const stat = fs.statSync(path, { throwIfNoEntry: false })
  if (!stat) {
    locks.delete(path)
    return undefined
  }
  const { mtimeMs: mtime, size } = stat
  const cached = locks.get(path)
  if (cached?.mtime === mtime && cached.size === size)
    return cached.lock

  let lock: Lock = null
  try {
    lock = migrationLock(lockfileDocument(fs.readFileSync(path, 'utf8'))) ?? null
  }
  catch {}
  locks.set(path, { mtime, size, lock })
  return lock
}

export interface PnpmWorkspaceYamlExtended extends PnpmWorkspaceYaml {
  filepath: string
  lastRead: number
  hasQueue: () => boolean
  queueWrite: (catalog: string, packageName: string, specifier: string) => void
  hasLockfile: () => boolean
  getLock: () => Lock
  getCatalogs: () => ReturnType<typeof readCatalogs>
  getMigrationSettings: () => { supported: boolean, overrideReferences: Set<string> }
}

export function findPnpmWorkspace(sourceFile: string): string | undefined {
  return findUpSync('pnpm-workspace.yaml', {
    cwd: dirname(sourceFile),
  })
}

export function readPnpmWorkspace(
  filepath: string,
): PnpmWorkspaceYamlExtended | undefined {
  const content = fs.readFileSync(filepath, 'utf-8')
  const workspace = parsePnpmWorkspaceYaml(content)
  // `workspace` also holds entries ESLint only proposed. This copy holds the ones a manifest uses.
  const applied = parsePnpmWorkspaceYaml(content)
  const lockPath = `${dirname(filepath)}/pnpm-lock.yaml`
  let migrationSettings: ReturnType<PnpmWorkspaceYamlExtended['getMigrationSettings']> | undefined
  function getMigrationSettings(): ReturnType<PnpmWorkspaceYamlExtended['getMigrationSettings']> {
    if (!migrationSettings) {
      const path = `${dirname(filepath)}/package.json`
      let root: WorkspaceManifest = {}
      if (fs.existsSync(path)) {
        try {
          root = JSON.parse(fs.readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) ?? {}
        }
        catch (error) {
          if (!(error instanceof SyntaxError))
            throw error
        }
      }
      migrationSettings = {
        supported: supportsCatalogs(root),
        overrideReferences: overrideReferences(root, workspace.toJSON()?.overrides),
      }
    }
    return migrationSettings
  }

  let catalogs: ReturnType<typeof readCatalogs> | undefined
  const setPackageNoConflicts: PnpmWorkspaceYaml['setPackageNoConflicts'] = (...entry) => {
    workspace.setPackageNoConflicts(...entry)
    catalogs = undefined
  }

  let queueTimer: ReturnType<typeof setTimeout> | undefined
  const hasQueue = (): boolean => queueTimer != null
  const queueWrite: PnpmWorkspaceYamlExtended['queueWrite'] = (...entry) => {
    setPackageNoConflicts(...entry)
    applied.setPackageNoConflicts(...entry)
    if (queueTimer != null)
      clearTimeout(queueTimer)
    queueTimer = setTimeout(() => {
      queueTimer = undefined
      if (applied.hasChanged())
        fs.writeFileSync(filepath, applied.toString())
    }, 1000)
  }

  return {
    filepath,
    lastRead: Date.now(),
    ...workspace,
    setPackageNoConflicts,
    getCatalogs: () => catalogs ??= readCatalogs(workspace.toJSON()),
    hasQueue,
    queueWrite,
    hasLockfile: () => fs.existsSync(lockPath),
    getLock: () => readLock(lockPath),
    getMigrationSettings,
  }
}
