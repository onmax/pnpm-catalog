import { parseForESLint as parseYAML } from 'yaml-eslint-parser'
import jsonEnforceNamedCatalogs from './rules/json-enforce-named-catalogs'
import jsonValidCatalogReference from './rules/json-valid-catalog-reference'
import yamlValidCatalogReference from './rules/yaml-valid-catalog-reference'

export {
  jsonEnforceNamedCatalogs,
  jsonValidCatalogReference,
  parseYAML,
  yamlValidCatalogReference,
}
