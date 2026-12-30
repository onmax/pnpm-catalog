import type { RuleModule } from '../utils/create'
import type { CatalogRule } from '../utils/rules'
import { getStaticJSONValue } from 'jsonc-eslint-parser'
import { bareLocalPathProtocol } from '../../analysis.mjs'
import { createEslintRule } from '../utils/create'
import { getPackageJsonRootNode, iterateDependencies } from '../utils/iterate'
import { getDepCatalogName } from '../utils/rules'
import { getPnpmWorkspace } from '../utils/workspace'

export type ConflictStrategy = 'new-catalog' | 'overrides' | 'error'

export type MessageIds = 'expectNamedCatalog' | 'disallowedLocalProtocol'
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
        expectNamedCatalog: 'Expect to use named catalog instead of plain specifier or generic catalog, got "{{specifier}}" for package "{{packageName}}". It can be moved to catalog `{{targetCatalog}}`.',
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

      const meta = getPackageJsonRootNode(context)?.properties.find(({ key }) => key.type === 'JSONLiteral' && key.value === 'dependenciesMeta')
      const dependenciesMeta = meta && getStaticJSONValue(meta.value)
      let cachedWorkspace: ReturnType<typeof getPnpmWorkspace>
      for (const { packageName, specifier, property, fieldName } of iterateDependencies(context, fields)) {
        if (/^catalog:.+/.test(specifier)) {
          const key = `${context.filename}\0${packageName}\0${specifier}`
          const version = proposed.get(key)
          if (version && proposed.delete(key))
            getPnpmWorkspace(context.filename)?.queueWrite(specifier.slice('catalog:'.length), packageName, version)
          continue
        }
        const pathProtocol = bareLocalPathProtocol(specifier)
        const entry = isRecord(dependenciesMeta) ? dependenciesMeta[packageName] : undefined
        const localProtocol = pathProtocol === 'link:' && isRecord(entry) && entry.injected === true ? 'file:' : pathProtocol
        if (allowedProtocols?.some(p => specifier.startsWith(p) || localProtocol?.startsWith(p)))
          continue

        const workspace = (cachedWorkspace ??= getPnpmWorkspace(context.filename))
        if (!workspace)
          return {}

        const { loc, range } = property.value
        if (localProtocol) {
          context.report({ loc, messageId: 'disallowedLocalProtocol', data: { packageName, protocol: localProtocol } })
          continue
        }

        const categorizedCatalogName = getDepCatalogName(packageName, fieldName, customRules)
        let targetCatalog = (workspace.getPackageCatalogs(packageName)[0] || categorizedCatalogName)
        const resolvedConflicts = workspace.hasSpecifierConflicts(targetCatalog, packageName, specifier)

        let shouldFix = autofix && specifier !== 'catalog:'
        if (conflicts === 'error' && resolvedConflicts.conflicts)
          shouldFix = false

        if (conflicts === 'new-catalog' && resolvedConflicts.conflicts)
          targetCatalog = resolvedConflicts.newCatalogName

        context.report({
          loc,
          messageId: 'expectNamedCatalog',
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
