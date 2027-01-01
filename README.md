<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/banner-dark.svg">
    <img src="./.github/assets/banner-light.svg" alt="pnpm-catalog" width="100%">
  </picture>
</h1>

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![JSDocs][jsdocs-src]][jsdocs-href]
[![License][license-src]][license-href]

Move dependencies into named catalogs with `pnpm-catalog-migrate`. Run `pnpm-catalog-check` alongside Oxlint or use the ESLint rules to enforce catalogs as dependencies change.

## Installation

Install the package at the workspace root.

```sh
pnpm add -Dw pnpm-catalog
```

If you already use `eslint-plugin-pnpm-catalog`, keep your existing imports and scripts. Both packages provide the same ESLint plugin and the `pnpm-catalog-check` command.

## Migrate a workspace

From a workspace with an up-to-date shared `pnpm-lock.yaml`, run:

```sh
pnpm dlx --package pnpm-catalog pnpm-catalog-migrate
```

The command updates your workspace catalogs, package manifests, and lockfile together. It reuses matching catalog entries and creates separate entries when a package has different ranges or locked versions. It reports dependencies it kept in the manifests and keeps published peer ranges as written.

Migration supports shared lockfile formats 9 and 13. It exits with an error when the workspace pins pnpm earlier than 9.5. The named catalog lint rule skips workspaces pinned to those versions.

## Vite+ and Oxlint

`vp lint` uses Oxlint, which skips `package.json` and `pnpm-workspace.yaml`. Run the catalog check from the workspace root with no ESLint configuration.

```sh
vp exec pnpm-catalog-check
```

The command reads the package patterns in `pnpm-workspace.yaml` and checks the root and workspace manifests. It reports plain versions and unnamed catalogs in `dependencies` and `devDependencies`, and flags missing catalog entries in dependency fields, root `pnpm.overrides` and workspace YAML `overrides`. An override like `parent>@org/cli@^2` looks up `@org/cli` in the requested catalog. It leaves files unchanged. Run the migration to update locked dependencies.

To run both checks with `vp run lint:all`, add this script to the root `package.json`.

```json
{
  "scripts": {
    "lint:all": "vp lint && pnpm-catalog-check"
  }
}
```

## ESLint

Install `eslint` and `eslint-plugin-pnpm` alongside `pnpm-catalog` (or install `eslint-plugin-pnpm-catalog` directly):

```sh
pnpm add -Dw eslint@9 eslint-plugin-pnpm@^0.3.1
```

The recommended flat config checks package manifests and the workspace YAML.

```js
import { configs } from 'pnpm-catalog'

export default configs.recommended
```

To enable only the named catalog rule, install `jsonc-eslint-parser` as a dev dependency and configure it for package manifests.

```js
import * as parser from 'jsonc-eslint-parser'
import plugin from 'pnpm-catalog'

export default [
  {
    files: ['**/package.json'],
    languageOptions: { parser },
    plugins: { 'pnpm-catalog': plugin },
    rules: {
      'pnpm-catalog/json-enforce-named-catalogs': 'warn',
    },
  },
]
```

## Rules

### Rules enabled by default

1. `pnpm-catalog/json-enforce-named-catalogs`
2. `pnpm-catalog/json-valid-catalog-reference`
3. `pnpm/json-prefer-workspace-settings` (autofix disabled)
4. `pnpm-catalog/yaml-valid-catalog-reference`
5. `pnpm-catalog/yaml-no-unused-catalog-item`

Projects that require each package to appear in only one catalog can enable `pnpm/yaml-no-duplicate-catalog-item`. Migration can put a package in several catalogs to preserve its different ranges or locked versions.

The unused entry check counts catalog references in overrides and in literal `pnx`, `pnpx` and `pnpm dlx` commands in workspace scripts. For example, `pnx shx@catalog: rm -rf dist` uses `shx` from the default catalog. Scripts are never executed. If a member manifest cannot be read, the check skips unused entry reports until it can inspect the whole workspace.

For programmatic checks, see [the standalone analysis API](./packages/pnpm-catalog/README.md#analyze-a-workspace).

The settings rule reports legacy `pnpm` settings in `package.json`. Move those settings to `pnpm-workspace.yaml` manually.

> This plugin is built on top of the [eslint-plugin-pnpm](https://github.com/antfu/pnpm-workspace-utils/tree/main/packages/eslint-plugin-pnpm)

### `json-enforce-named-catalogs`

Enforces the use of named catalogs instead of plain version specifiers in `package.json` files. This rule helps maintain consistency across your workspace by organizing dependencies into logical catalogs.

#### Options

```
{
  allowedProtocols?: string[]          // Default: ['workspace', 'link', 'file']
  autofix?: boolean                    // Default: true
  conflicts?: 'new-catalog' | 'overrides' | 'error'  // Default: 'new-catalog'
  fields?: string[]                    // Default: ['dependencies', 'devDependencies']
  customRules?: CatalogRule[]          // Default: []
}
```

##### `allowedProtocols`

Array of protocol prefixes that should not be converted to catalogs (e.g., `workspace:`, `link:`, `file:`).

##### `autofix`

Whether to automatically fix violations by updating `package.json` and `pnpm-workspace.yaml`. With a shared lockfile, autofix can move new dependencies and reuse an existing catalog when the effective lockfile specifier stays the same. Run `pnpm install` after adding dependencies. For changes to an existing lockfile specifier, run `pnpm-catalog-migrate` to move the dependency together with its lockfile entry.

##### `conflicts`

Strategy for handling version conflicts when adding packages to existing catalogs:

- `new-catalog`: Create a new catalog for conflicting versions
- `overrides`: Override the existing catalog entry
- `error`: Report an error without fixing

##### `fields`

Array of package.json fields to check for dependencies.

##### `customRules`

Array of custom categorization rules:

```ts
interface CatalogRule {
  name: string // Catalog name
  match: string | string[] // One string: an exact package name or a regular expression. An array: exact package names
  depFields?: string[] // Dependency fields this rule applies to
  priority?: number // Rule priority (higher = more important)
}
```

#### Examples

**Basic usage:**

```json
// package.json (before)
{
  "dependencies": {
    "react": "^18.0.0",
    "vue": "^3.5.0"
  },
  "devDependencies": {
    "@types/node": "^20.0.0"
  }
}
```

```json
// package.json (after)
{
  "dependencies": {
    "react": "catalog:prod",
    "vue": "catalog:frontend"
  },
  "devDependencies": {
    "@types/node": "catalog:types"
  }
}
```

```yaml
# pnpm-workspace.yaml (updated)
catalogs:
  prod:
    react: ^18.0.0
  frontend:
    vue: ^3.5.0
  types:
    '@types/node': ^20.0.0
```

A package that no built-in group matches goes to the catalog named after its field: `prod` for `dependencies` and `dev` for `devDependencies`. A package that is already in a catalog stays in that catalog.

**With custom rules:**

```json
{
  "rules": {
    "pnpm-catalog/json-enforce-named-catalogs": ["warn", {
      "customRules": [
        {
          "name": "ui-components",
          "match": "^(@mui/|@chakra-ui/|antd$)",
          "priority": 100
        },
        {
          "name": "testing",
          "match": "^(vitest|jest|@testing-library/)",
          "depFields": ["devDependencies"],
          "priority": 90
        }
      ]
    }]
  }
}
```

**Conflict handling:**

```json
{
  "rules": {
    "pnpm-catalog/json-enforce-named-catalogs": ["warn", {
      "conflicts": "new-catalog" // Creates new catalogs for conflicts
    }]
  }
}
```

## Acknowledgments

This work has been inspired by the work of [pncat](https://github.com/jinghaihan/pncat).

Also special thanks to [Anthony Fu](https://github.com/antfu) for:

- His work on [pnpm-workspace-utils](https://github.com/antfu/pnpm-workspace-utils) which provided the foundation for this plugin.
- His article [Categorizing Dependencies](https://antfu.me/posts/categorize-deps) which provided great inspiration.

## License

[MIT](./LICENSE.md) License © [onmax](https://github.com/onmax)

<!-- Badges -->

[npm-version-src]: https://comark-ui.onmax.me/badge.svg?source=npm-version&package=pnpm-catalog&icon=npm
[npm-version-href]: https://npmjs.com/package/pnpm-catalog
[npm-downloads-src]: https://comark-ui.onmax.me/badge.svg?source=npm-downloads&package=pnpm-catalog&icon=npm
[npm-downloads-href]: https://npmjs.com/package/pnpm-catalog
[license-src]: https://comark-ui.onmax.me/badge.svg?label=license&value=MIT
[license-href]: https://github.com/onmax/pnpm-catalog/blob/main/LICENSE.md
[jsdocs-src]: https://comark-ui.onmax.me/badge.svg?label=jsdocs&value=reference
[jsdocs-href]: https://www.jsdocs.io/package/pnpm-catalog
