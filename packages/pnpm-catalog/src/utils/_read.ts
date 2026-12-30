import type { PnpmWorkspaceYaml } from 'pnpm-workspace-yaml'
import fs from 'node:fs'
import { findUpSync } from 'find-up-simple'
import { dirname } from 'pathe'
import { parsePnpmWorkspaceYaml } from 'pnpm-workspace-yaml'

export interface PnpmWorkspaceYamlExtended extends PnpmWorkspaceYaml {
  filepath: string
  lastRead: number
  hasQueue: () => boolean
  queueWrite: (catalog: string, packageName: string, specifier: string) => void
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

  let queueTimer: ReturnType<typeof setTimeout> | undefined
  const hasQueue = (): boolean => queueTimer != null
  const queueWrite: PnpmWorkspaceYamlExtended['queueWrite'] = (...entry) => {
    workspace.setPackageNoConflicts(...entry)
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
    hasQueue,
    queueWrite,
  }
}
