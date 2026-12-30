import type { PnpmWorkspaceYamlExtended } from './_read'
import { statSync } from 'node:fs'
import { dirname, relative, resolve } from 'pathe'
import { findPnpmWorkspace, readPnpmWorkspace } from './_read'

const WORKSPACE_CACHE_TIME = 10_000
const workspaces = new Map<string, { workspace: PnpmWorkspaceYamlExtended, revision: string }>()
const workspacePaths = new Map<string, { path: string, foundAt: number }>()

function workspacePath(dir: string): string | undefined {
  const now = Date.now()
  const cachedPath = workspacePaths.get(dir)
  if (cachedPath && now - cachedPath.foundAt <= WORKSPACE_CACHE_TIME)
    return cachedPath.path
  const path = findPnpmWorkspace(resolve(dir, 'package.json'))
  if (path)
    workspacePaths.set(dir, { path, foundAt: now })
  return path
}

function revisionOf(path: string): string {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat ? `${stat.mtimeMs}:${stat.size}` : ''
}

function workspaceAt(path: string): PnpmWorkspaceYamlExtended | undefined {
  const cached = workspaces.get(path)
  if (cached?.workspace.hasQueue())
    return cached.workspace
  const revision = `${revisionOf(path)}:${revisionOf(resolve(dirname(path), 'package.json'))}`
  if (cached?.revision === revision && Date.now() - cached.workspace.lastRead <= WORKSPACE_CACHE_TIME)
    return cached.workspace
  const refreshed = readPnpmWorkspace(path)
  if (refreshed)
    workspaces.set(path, { workspace: refreshed, revision })
  else
    workspaces.delete(path)
  return refreshed
}

export function getPnpmWorkspace(sourcePath: string): PnpmWorkspaceYamlExtended | undefined {
  const dir = dirname(sourcePath)
  const path = workspacePath(dir)
  if (!path)
    throw new Error('pnpm-workspace.yaml not found')
  const workspace = workspaceAt(path)
  if (workspace?.hasLockfile())
    return workspace

  // A nested config without its own lockfile can describe a subset of a parent workspace.
  for (let folder = dirname(path); dirname(folder) !== folder;) {
    const parentPath = workspacePath(dirname(folder))
    if (!parentPath)
      break
    folder = dirname(parentPath)
    const ancestor = workspaceAt(parentPath)
    const importer = relative(folder, dir) || '.'
    if (ancestor?.getLock()?.importers.has(importer))
      return ancestor
  }
  return workspace
}
