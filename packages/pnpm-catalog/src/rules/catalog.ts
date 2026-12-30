import type { PnpmWorkspaceYamlExtended } from '../utils/_read'
import type { RuleModule } from '../utils/create'
import type { CatalogRule } from '../utils/rules'
import { getStaticJSONValue } from 'jsonc-eslint-parser'
import { dirname, relative } from 'pathe'
import { bareLocalPathProtocol, catalogSpecifier, readCatalogs } from '../../analysis.mjs'
import { createEslintRule } from '../utils/create'
import { getPackageJsonRootNode, iterateDependencies } from '../utils/iterate'
import { MIGRATION_FIELDS, migrationDecision, recordsCustomField } from '../utils/migration'
import { getDepCatalogName } from '../utils/rules'
import { getPnpmWorkspace } from '../utils/workspace'

export type ConflictStrategy = 'new-catalog' | 'overrides' | 'error'

export type MessageIds = 'expectNamedCatalog' | 'expectNamedCatalogWithLockfile' | 'outdatedLockfile' | 'lockedPeer' | 'disallowedLocalProtocol'
const EXPECT_NAMED_CATALOG = 'Expect to use named catalog instead of plain specifier or generic catalog, got "{{specifier}}" for package "{{packageName}}". It can be moved to catalog `{{targetCatalog}}`.'
export type Options = [
  {
    allowedProtocols?: string[]
    autofix?: boolean
    conflicts?: ConflictStrategy
    fields?: string[]
    customRules?: CatalogRule[]
  },
]

// ESLint runs a fixer even when it only reports, so the YAML write waits for the fixed manifest.
const proposed = new Map<string, string>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function createCatalogRule(name: string): RuleModule<Options> {
  const DEFAULT_FIELDS = [
    'dependencies',
    'devDependencies',
  ]

  return createEslintRule<Options, MessageIds>({
    name,
    meta: {
      type: 'layout',
      docs: {
        description: 'Enforce using "catalog:" in `package.json`',
      },
      fixable: 'code',
      schema: [
        {
          type: 'object',
          properties: {
            allowedProtocols: {
              type: 'array',
              description: 'Allowed protocols in specifier to not be converted to catalog',
              items: {
                type: 'string',
              },
            },
            autofix: {
              type: 'boolean',
              description: 'Whether to autofix the linting error',
              default: true,
            },
            conflicts: {
              type: 'string',
              description: 'Strategy to handle conflicts when adding packages to catalogs',
              enum: ['new-catalog', 'overrides', 'error'],
              default: 'new-catalog',
            },
            fields: {
              type: 'array',
              description: 'Fields to check for catalog',
              items: { type: 'string' },
              default: DEFAULT_FIELDS,
            },
            customRules: {
              type: 'array',
              description: 'Custom rules for catalog categorization',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  match: {
                    oneOf: [
                      { type: 'string' },
                      { type: 'array', items: { type: 'string' } },
                    ],
                  },
                  depFields: {
                    type: 'array',
                    items: { type: 'string' },
                  },
                  priority: { type: 'number' },
                },
                required: ['name', 'match'],
                additionalProperties: false,
              },
            },
          },
          additionalProperties: false,
        },
      ],
      messages: {
        expectNamedCatalog: EXPECT_NAMED_CATALOG,
        expectNamedCatalogWithLockfile: `${EXPECT_NAMED_CATALOG} Run \`pnpm-catalog-migrate\` to update the lockfile as well.`,
        outdatedLockfile: `${EXPECT_NAMED_CATALOG} Run \`pnpm install\` first to update the lockfile, then run \`pnpm-catalog-migrate\`.`,
        lockedPeer: `${EXPECT_NAMED_CATALOG} pnpm uses this peer range in the lockfile. Add the peer to devDependencies and run \`pnpm install\` before using a catalog here.`,
        disallowedLocalProtocol: 'The local dependency "{{packageName}}" uses the disallowed protocol "{{protocol}}".',
      },
    },
    defaultOptions: [{}],
    create(context, [options]) {
      const {
        allowedProtocols = ['workspace', 'link', 'file'],
        autofix = true,
        conflicts = 'new-catalog',
        fields = DEFAULT_FIELDS,
        customRules = [],
      } = options || {}

      const root = getPackageJsonRootNode(context)
      if (!root)
        return {}
      let manifest: { name?: string, dependenciesMeta?: unknown } | undefined
      let cachedWorkspace: ReturnType<typeof getPnpmWorkspace>
      let layout: ReturnType<PnpmWorkspaceYamlExtended['getLock']> | false = false
      for (const { packageName, specifier, property, fieldName } of iterateDependencies(context, fields)) {
        if (/^catalog:.+/.test(specifier)) {
          const key = `${context.filename}\0${packageName}\0${specifier}`
          const version = proposed.get(key)
          if (version && proposed.delete(key))
            getPnpmWorkspace(context.filename)?.queueWrite(specifier.slice('catalog:'.length), packageName, version)
          continue
        }
        const pathProtocol = bareLocalPathProtocol(specifier)
        if (allowedProtocols.some(protocol => specifier.startsWith(protocol)))
          continue
        manifest ??= getStaticJSONValue(root)
        const { dependenciesMeta } = manifest
        const entry = pathProtocol && isRecord(dependenciesMeta) ? dependenciesMeta[packageName] : undefined
        const localProtocol = pathProtocol === 'link:' && isRecord(entry) && entry.injected === true ? 'file:' : pathProtocol
        if (localProtocol && allowedProtocols.some(protocol => localProtocol.startsWith(protocol)))
          continue

        const workspace = (cachedWorkspace ??= getPnpmWorkspace(context.filename))
        if (!workspace)
          return {}

        const { loc, range } = property.value
        if (localProtocol) {
          context.report({ loc, messageId: 'disallowedLocalProtocol', data: { packageName, protocol: localProtocol } })
          continue
        }
        const directory = relative(dirname(workspace.filepath), dirname(context.filename)) || '.'
        const settings = workspace.getMigrationSettings()
        if (!settings.supported || (directory === '.' && settings.overrideReferences.has(packageName)))
          continue
        if (layout === false)
          layout = workspace.getLock()
        const field = MIGRATION_FIELDS.find(field => field === fieldName)
        const decision = layout && field ? migrationDecision(layout, directory, manifest, { name: packageName, field, specifier }) : undefined
        const keep = decision && 'reason' in decision ? decision : undefined
        if (keep && !keep.unlocked && !keep.mismatch)
          continue
        if (layout && field && !keep?.unlocked && specifier === 'catalog:'
          && catalogSpecifier(readCatalogs(workspace.toJSON()), 'default', packageName) === undefined) {
          continue
        }
        const lockedCustomField = layout && !field && recordsCustomField(layout, directory, manifest, fieldName, packageName)

        const catalogNames = workspace.getPackageCatalogs(packageName)
        let targetCatalog = catalogNames[0] || getDepCatalogName(packageName, fieldName, customRules)
        const resolvedConflicts = workspace.hasSpecifierConflicts(targetCatalog, packageName, specifier)
        if (conflicts === 'new-catalog' && resolvedConflicts.conflicts) {
          const suggestedName = resolvedConflicts.newCatalogName
          targetCatalog = suggestedName
          for (let suffix = 2; workspace.hasSpecifierConflicts(targetCatalog, packageName, specifier).conflicts; suffix++)
            targetCatalog = `${suggestedName}_${suffix}`
        }

        // Changing an effective importer specifier can re-resolve other dependencies,
        // even when the new catalog points at the same exact version.
        const canReuseCatalog = decision && !('reason' in decision) && !decision.lockedSpecifier
          && resolvedConflicts.existingSpecifier === specifier
        const unrecorded = keep?.unlocked || (layout && !field && !lockedCustomField)
        const safeFix = layout === undefined || canReuseCatalog
          || (unrecorded && (!resolvedConflicts.conflicts || conflicts === 'new-catalog'))
        const shouldFix = autofix && safeFix && specifier !== 'catalog:' && !(conflicts === 'error' && resolvedConflicts.conflicts)
        let messageId: MessageIds = 'expectNamedCatalog'
        if (keep?.mismatch)
          messageId = 'outdatedLockfile'
        else if (lockedCustomField)
          messageId = 'lockedPeer'
        else if (layout === null || (layout && field && !keep?.unlocked && (!safeFix || specifier === 'catalog:')))
          messageId = 'expectNamedCatalogWithLockfile'
        context.report({
          loc,
          messageId,
          data: { specifier, packageName, targetCatalog },
          fix: shouldFix
            ? (fixer) => {
                const reference = `catalog:${targetCatalog}`
                workspace.setPackageNoConflicts(targetCatalog, packageName, specifier)
                proposed.set(`${context.filename}\0${packageName}\0${reference}`, specifier)

                return fixer.replaceTextRange(range, JSON.stringify(reference))
              }
            : undefined,
        })
      }

      return {}
    },
  })
}
