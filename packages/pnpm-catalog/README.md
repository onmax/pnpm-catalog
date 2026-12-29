# pnpm-catalog

Move dependencies into named pnpm catalogs and check their use. Run these commands from the workspace root.

```sh
pnpm dlx --package pnpm-catalog pnpm-catalog-migrate
```

Migration uses the workspace's existing shared lockfile to retain resolved versions. It keeps separate catalog entries for different ranges or resolutions and reports dependencies it kept in the manifests. Use pnpm 9.5 or later with lockfile format 9 or 13.

To check a workspace:

```sh
pnpm add -Dw pnpm-catalog
pnpm exec pnpm-catalog-check
```

With Vite+, run `vp exec pnpm-catalog-check`. Both commands leave your files unchanged.

See the [ESLint configuration and rules](https://github.com/onmax/pnpm-catalog#eslint) for automatic fixes.

## Analyze a workspace

Import `pnpm-catalog/analysis` to check parsed data without loading ESLint or touching the filesystem. Pass the parsed workspace YAML and the root and member manifests.

```js
import { catalogOverrides, catalogSpecifier, readCatalogs, usedCatalogEntries } from 'pnpm-catalog/analysis'

const catalogs = readCatalogs(workspace)
const used = usedCatalogEntries([root, ...members], workspace.overrides, root.pnpm?.overrides)

for (const { name, catalog, selector } of catalogOverrides(workspace.overrides)) {
  if (catalogSpecifier(catalogs, catalog, name) === undefined)
    console.error(`Missing catalog entry for ${selector}`)
}
```

`used.get('default')` contains package names referenced in the default catalog. Usage includes dependency fields, the override maps you pass, and literal package references in `pnx`, `pnpx` and `pnpm dlx` commands. Scripts are never executed.

`matchingCatalogs` returns the named catalogs with an exact package and version match. `duplicateCatalogEntries` accepts entries with `catalog`, `name` and `version` and yields each repeated entry with the first catalog name in `previous`. Entries retain any source locations you supply.
