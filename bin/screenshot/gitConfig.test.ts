import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createIsolatedGitConfig } from './gitConfig'
import { findRecipe, RECIPES } from './recipes'
import { buildTape } from './tape'

const USER_CONFIG = '[user]\n\tname = Real User\n\temail = real@example.com\n'

describe('recording git config isolation', () => {
  let home: string
  let userConfig: string
  let env: NodeJS.ProcessEnv
  let cleanups: Array<() => void>

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'coco-fake-home-'))
    userConfig = join(home, '.gitconfig')
    writeFileSync(userConfig, USER_CONFIG)
    // Built from scratch so no GIT_CONFIG_* or XDG value leaks in.
    env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
    cleanups = [() => rmSync(home, { recursive: true, force: true })]
  })

  afterEach(() => cleanups.forEach((cleanup) => cleanup()))

  function isolate(from: NodeJS.ProcessEnv = env): string {
    const config = createIsolatedGitConfig(from)
    cleanups.push(config.cleanup)
    return config.path
  }

  const get = (config: string, key: string) =>
    execFileSync('git', ['config', '--global', '--includes', '--get-all', key], {
      cwd: home,
      env: { ...env, GIT_CONFIG_GLOBAL: config },
      encoding: 'utf8',
    }).trim()

  const tapeFor = (recipe: (typeof RECIPES)[number], gitConfigGlobal: string) =>
    buildTape(recipe, {
      cwd: home,
      outputPng: 'out.png',
      outputGif: 'out.gif',
      cocoCommand: 'coco',
      repoRoot: '/repo',
      nodeBinDir: '/node',
      gitConfigGlobal,
    })

  it('never runs a global git config write in any recipe tape', () => {
    for (const recipe of RECIPES) {
      const tape = tapeFor(recipe, '/tmp/isolated/gitconfig')
      expect(tape).toContain(`Type "export GIT_CONFIG_GLOBAL='/tmp/isolated/gitconfig'"`)
      expect(tape).not.toMatch(/git config\b.*--global/)
    }
  })

  it('leaves the real config untouched when the tape setup runs in a shell', () => {
    const recipe = findRecipe('ui-history-rich-graph')
    if (!recipe) throw new Error('missing recipe')
    const isolated = isolate()
    const typed = [...tapeFor(recipe, isolated).matchAll(/^Type "(.*)"$/gm)].map((match) => match[1])
    // Only the git setup lines: the rest set PATH, keys, and launch coco.
    const setup = typed.filter((line) => /GIT_CONFIG|git config/.test(line))

    // Simulate something in the recording (e.g. coco) writing global config.
    execFileSync('bash', ['-c', [...setup, 'git config --global demo.key written'].join('\n')], { cwd: home, env })

    expect(readFileSync(userConfig, 'utf8')).toBe(USER_CONFIG)
    expect(get(isolated, 'demo.key')).toBe('written')
  })

  it('marks every directory safe and keeps the commit identity', () => {
    const isolated = isolate()
    expect(get(isolated, 'safe.directory')).toBe('*')
    expect(get(isolated, 'user.name')).toBe('Real User')
    expect(get(isolated, 'user.email')).toBe('real@example.com')
  })

  it('includes the XDG config, with ~/.gitconfig taking precedence', () => {
    mkdirSync(join(home, '.config', 'git'), { recursive: true })
    writeFileSync(join(home, '.config', 'git', 'config'), '[user]\n\tname = XDG\n[demo]\n\txdg = yes\n')
    const isolated = isolate()
    expect(get(isolated, 'demo.xdg')).toBe('yes')
    expect(get(isolated, 'user.name').split('\n')).toEqual(['XDG', 'Real User'])
  })

  it('includes an existing GIT_CONFIG_GLOBAL instead of the defaults', () => {
    const custom = join(home, 'custom "config"')
    writeFileSync(custom, '[user]\n\tname = Custom\n')
    expect(get(isolate({ ...env, GIT_CONFIG_GLOBAL: custom }), 'user.name')).toBe('Custom')
  })

  it('removes the throwaway config on cleanup', () => {
    const config = createIsolatedGitConfig(env)
    config.cleanup()
    expect(existsSync(config.path)).toBe(false)
  })
})
