import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: [
    'src/index',
    { input: 'src/utils/rules', name: 'catalog-rules' },
  ],
  declaration: 'node16',
  clean: true,
  rollup: {
    inlineDependencies: ['yaml-eslint-parser', 'yaml', 'eslint-visitor-keys'],
  },
})
