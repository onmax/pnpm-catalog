import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: [
    'src/index',
    { input: 'src/utils/rules', name: 'catalog-rules' },
    { input: 'src/utils/migration', name: 'migration' },
  ],
  declaration: 'node16',
  clean: true,
  rollup: {
    inlineDependencies: ['yaml-eslint-parser', 'yaml', 'eslint-visitor-keys'],
  },
})
