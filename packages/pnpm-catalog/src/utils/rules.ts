export const DEPS_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
  'packageManager',
  'pnpm.overrides',
  'resolutions',
  'overrides',
  'pnpm-workspace',
] as const

export type DepType = (typeof DEPS_FIELDS)[number]

export interface CatalogRule {
  name: string
  match: string | RegExp | (string | RegExp)[]
  depFields?: DepType[]
  priority?: number
}

const DEP_TYPE_GROUP_NAME_MAP: Partial<Record<DepType, string>> = {
  dependencies: 'prod',
  devDependencies: 'dev',
  peerDependencies: 'peer',
  optionalDependencies: 'optional',
}

// List originally from https://github.com/jinghaihan/pncat
const DEFAULT_CATALOG_RULES = [
  {
    name: 'types',
    match: [/@types/],
  },
  {
    name: 'monorepo',
    match: [/lerna/, /changesets/, /nx/, /turbo/, /shadcn-vue/],
  },
  {
    name: 'test',
    match: [
      /vitest/,
      /jest/,
      /mocha/,
      /cypress/,
      /playwright/,
      /@vue\/test-utils/,
    ],
  },
  {
    name: 'lint',
    match: [
      /eslint/,
      /prettier/,
      /stylelint/,
      /biome/,
      /commitlint/,
      /lint-staged/,
      /husky/,
      /pre-commit/,
      /simple-git-hooks/,
      /cspell/,
    ],
  },
  {
    name: 'cli',
    match: [
      /taze/,
      /bumpp/,
      /commitizen/,
      /cz-git/,
      /czg/,
      /release-it/,
      /standard-version/,
      /pncat/,
    ],
  },
  {
    name: 'i18n',
    match: [/i18n/],
  },
  {
    name: 'node',
    match: [
      /cross-env/,
      /dotenv/,
      /pathe/,
      /enhanced-resolve/,
      /fs-extra/,
      /fast-glob/,
      /globby/,
      /cac/,
      /prompts/,
      /execa/,
      /tinyexec/,
      /rimraf/,
      /find-up/,
      /ora/,
      /chalk/,
      /ansis/,
      /consola/,
      /pkg-types/,
      /local-pkg/,
      /unconfig/,
    ],
  },
  {
    name: 'utils',
    match: [
      /lodash/,
      /radash/,
      /dayjs/,
      /zod/,
      /semver/,
      /qs/,
      /nanoid/,
      /magic-string/,
      /deepmerge/,
      /defu/,
      /@vueuse\//,
      /clsx/,
      /class-variance-authority/,
      /dagre/,
      /graphlib/,
    ],
  },
  {
    name: 'network',
    match: [/axios/, /fetch-event-source/, /fetch-event-stream/],
  },
  {
    name: 'script',
    match: [/tsx/, /jiti/, /esno/],
  },
  {
    name: 'build',
    match: [
      /vite/,
      /webpack/,
      /rollup/,
      /rolldown/,
      /esbuild/,
      /unbuild/,
      /tsup/,
      /tsdown/,
      /rspack/,
      /unplugin/,
    ],
  },
  {
    name: 'icons',
    match: [/iconify/, /icon/, /lucide/],
  },
  {
    name: 'syntax',
    match: [/shiki/, /prismjs/, /highlight\.js/],
  },
  {
    name: 'markdown',
    match: [/markdown-it/, /markdown/],
  },
  {
    name: 'style',
    match: [
      /postcss/,
      /autoprefixer/,
      /less/,
      /sass/,
      /tailwindcss/,
      /unocss/,
      /windicss/,
      /purgecss/,
      /tailwindcss-animate/,
      /tailwind-merge/,
      /tw-animate-css/,
      /typography/,
    ],
  },
  {
    name: 'frontend',
    match: [
      /nprogress/,
      /swiper/,
      /tippy/,
      /monaco-editor/,
      /codemirror/,
      /sortablejs/,
      /draggable/,
      /moveable/,
      /echarts/,
      /d3/,
      /three/,
      /leaflet/,
      /^vue$/,
      /vue-router/,
      /vuex/,
      /pinia/,
      /ant-design/,
      /element-plus/,
      /naive-ui/,
      /vuetify/,
      /radix-vue/,
      /reka-ui/,
      /logicflow/,
      /vue-flow/,
    ],
  },
  {
    name: 'backend',
    match: [/express/, /koa/, /drizzle/],
  },
]

export function getDepCatalogName(name: string, source: string, customRules: CatalogRule[] = []): string {
  // Process custom rules first (they have higher priority)
  const sortedCustomRules = [...customRules].sort((a, b) => (b.priority || 0) - (a.priority || 0))

  for (const rule of sortedCustomRules) {
    const { name: catalogName, match } = rule
    const depFields: readonly string[] | undefined = rule.depFields
    if (depFields && !depFields.includes(source))
      continue

    if (Array.isArray(match)) {
      if (match.some(m => (typeof m === 'string' ? name === m : new RegExp(m).test(name))))
        return catalogName
    }
    else if (typeof match === 'string' && name === match) {
      return catalogName
    }
    else if (new RegExp(match).test(name)) {
      return catalogName
    }
  }

  for (const rule of DEFAULT_CATALOG_RULES) {
    if (rule.match.some(pattern => pattern.test(name)))
      return rule.name
  }

  const field = DEPS_FIELDS.find(key => key === source)
  return (field && DEP_TYPE_GROUP_NAME_MAP[field]) || 'default'
}
