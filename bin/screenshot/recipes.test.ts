import { options as commitOptions } from '../../src/commands/commit/config'
import { RECIPES } from './recipes'

/** Flags declared globally in src/index.ts that commit recipes may also use. */
const GLOBAL_FLAGS = ['repo', 'json', 'quiet', 'verbose']

const toCamel = (flag: string) => flag.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())

describe('commit recipes', () => {
  // yargs rejects unknown options, so a recipe with a bad flag records the
  // usage error instead of a demo (VHS itself still exits 0).
  const known = new Set([
    ...GLOBAL_FLAGS,
    ...Object.entries(commitOptions).flatMap(([name, option]) => [name, ...[option.alias ?? []].flat()]),
    'help',
  ])
  const commitRecipes = RECIPES.filter((recipe) => /^commit\b/.test(recipe.command))

  it('finds the commit recipes', () => {
    expect(commitRecipes.map((recipe) => recipe.name)).toEqual(
      expect.arrayContaining(['readme-commit', 'hero-commit', 'demo-commit-flow', 'hero-split'])
    )
  })

  it.each(commitRecipes.map((recipe) => [recipe.name, recipe.command]))(
    '%s only passes flags that `coco commit` accepts',
    (_name, command) => {
      const flags = [...command.matchAll(/(?:^|\s)--?([a-zA-Z][\w-]*)/g)].map((match) => toCamel(match[1]))
      expect(flags.filter((flag) => !known.has(flag))).toEqual([])
    }
  )
})
