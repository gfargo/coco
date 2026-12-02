import { presetUsesTrueColor } from './colorSupport'
import { createLogInkTheme, getLogInkThemePresets, LogInkThemePreset, THEME_PRESET_COLORS } from './theme'

describe('theme preset catalog', () => {
  // The 12 semantic tokens every color preset must define. `default` is the
  // ANSI-named baseline (cyan / red / …); every other preset is hand-authored
  // in hex. With ~90 presets, a single dropped or mistyped token is easy to
  // miss by eye — this guards the whole registry at once.
  const REQUIRED_TOKENS = [
    'accent', 'border', 'danger', 'focusBorder', 'gitAdded', 'gitDeleted',
    'gitModified', 'info', 'muted', 'selection', 'success', 'warning',
  ] as const

  const colorPresets = Object.entries(THEME_PRESET_COLORS)

  it.each(colorPresets)('preset "%s" defines every required semantic token', (_name, colors) => {
    for (const token of REQUIRED_TOKENS) {
      expect(colors[token]).toBeTruthy()
    }
  })

  it.each(colorPresets.filter(([name]) => name !== 'default'))(
    'preset "%s" uses 6-digit hex for every token',
    (_name, colors) => {
      for (const token of REQUIRED_TOKENS) {
        expect(colors[token]).toMatch(/^#[0-9a-f]{6}$/i)
      }
    }
  )

  it('exposes every preset through getLogInkThemePresets without duplicates', () => {
    const presets = getLogInkThemePresets()
    expect(new Set(presets).size).toBe(presets.length)
    // default + monochrome baselines first, then every THEME_PRESET_COLORS key.
    expect(presets).toContain('default')
    expect(presets).toContain('monochrome')
    for (const key of Object.keys(THEME_PRESET_COLORS)) {
      expect(presets).toContain(key as LogInkThemePreset)
    }
    expect(presets.length).toBe(Object.keys(THEME_PRESET_COLORS).length + 1) // +1 for monochrome
  })

  it('classifies every preset except the ANSI baselines as truecolor', () => {
    for (const preset of getLogInkThemePresets()) {
      const expected = preset !== 'default' && preset !== 'monochrome'
      expect(presetUsesTrueColor(preset)).toBe(expected)
    }
  })
})

describe('log Ink theme', () => {
  it('creates semantic color tokens for normal terminals', () => {
    // Pin asciiEnv so a contributor's real (possibly non-UTF-8) locale can't
    // flip `theme.ascii`/`borderStyle` and fail this assertion locally while
    // CI (no LANG set) stays green.
    const theme = createLogInkTheme({ asciiEnv: {}, noColor: false, term: 'xterm-256color' })

    expect(theme.borderStyle).toBe('round')
    expect(theme.colors.accent).toBe('cyan')
    expect(theme.colors.warning).toBe('yellow')
    expect(theme.colors.danger).toBe('red')
  })

  it('respects monochrome and ASCII terminal settings', () => {
    const theme = createLogInkTheme({ noColor: true, term: 'dumb' })

    expect(theme.noColor).toBe(true)
    expect(theme.ascii).toBe(true)
    expect(theme.borderStyle).toBe('classic')
    expect(theme.colors).toEqual({})
  })

  it('detects ASCII mode from a non-UTF-8 locale via asciiEnv, independent of TERM', () => {
    const theme = createLogInkTheme({
      asciiEnv: { LANG: 'C' },
      noColor: false,
      term: 'xterm-256color',
    })

    expect(theme.ascii).toBe(true)
    expect(theme.borderStyle).toBe('classic')
  })

  it('a UTF-8 locale does not force ASCII mode', () => {
    const theme = createLogInkTheme({
      asciiEnv: { LANG: 'en_US.UTF-8' },
      noColor: false,
      term: 'xterm-256color',
    })

    expect(theme.ascii).toBe(false)
  })

  it('an explicit ascii: false overrides a non-UTF-8 asciiEnv', () => {
    const theme = createLogInkTheme({
      ascii: false,
      asciiEnv: { LANG: 'C' },
      noColor: false,
    })

    expect(theme.ascii).toBe(false)
  })

  it('supports configurable presets and token overrides', () => {
    const theme = createLogInkTheme({
      borderStyle: 'single',
      colors: {
        accent: '#ffffff',
      },
      env: { COLORTERM: 'truecolor' },
      noColor: false,
      preset: 'catppuccin',
      term: 'xterm-256color',
    })

    expect(theme.borderStyle).toBe('single')
    expect(theme.colors.focusBorder).toBe('#89dceb')
    expect(theme.colors.accent).toBe('#ffffff')
  })

  it('treats the monochrome preset as a no-color theme', () => {
    const theme = createLogInkTheme({ noColor: false, preset: 'monochrome' })

    expect(theme.noColor).toBe(true)
    expect(theme.colors).toEqual({})
  })

  describe('truecolor fallback (P5.2)', () => {
    it('downgrades catppuccin to default ANSI colors on a 16-color terminal', () => {
      const theme = createLogInkTheme({
        env: { TERM: 'xterm' },
        preset: 'catppuccin',
      })
      // Hex tokens (#89b4fa etc.) fall back to ANSI named colors.
      expect(theme.colors.accent).toBe('cyan')
      expect(theme.colors.danger).toBe('red')
    })

    it('downgrades gruvbox the same way', () => {
      const theme = createLogInkTheme({
        env: { TERM: 'xterm' },
        preset: 'gruvbox',
      })
      expect(theme.colors.accent).toBe('cyan')
    })

    it('keeps the hex preset when the terminal advertises truecolor', () => {
      const theme = createLogInkTheme({
        env: { COLORTERM: 'truecolor' },
        preset: 'catppuccin',
      })
      expect(theme.colors.accent).toBe('#89b4fa')
    })

    it('leaves the default preset alone regardless of color level', () => {
      const lowColor = createLogInkTheme({ env: { TERM: 'xterm' }, preset: 'default' })
      const highColor = createLogInkTheme({ env: { COLORTERM: 'truecolor' }, preset: 'default' })
      expect(lowColor.colors.accent).toBe('cyan')
      expect(highColor.colors.accent).toBe('cyan')
    })

    it('preserves a light preset selection through the downgrade (no dark bar on light themes)', () => {
      // Regression: on a non-truecolor terminal a light theme used to inherit
      // the default preset's dark selection (#1a3a4a), rendering the selected
      // row as a dark bar on a light background. The downgrade must keep the
      // requested theme's own (light) selection.
      const downgraded = createLogInkTheme({ env: { TERM: 'xterm' }, preset: 'one-light' })
      expect(downgraded.colors.accent).toBe('cyan') // syntax still downgrades…
      expect(downgraded.colors.selection).toBe('#e5e5e6') // …but the selection stays light
      const truecolor = createLogInkTheme({ env: { COLORTERM: 'truecolor' }, preset: 'one-light' })
      expect(truecolor.colors.selection).toBe('#e5e5e6')
    })

    it('preserves a dark preset selection through the downgrade too', () => {
      const downgraded = createLogInkTheme({ env: { TERM: 'xterm' }, preset: 'catppuccin' })
      expect(downgraded.colors.selection).toBe('#45475a')
    })

    it('keeps the chosen hex theme on a 256-color terminal', () => {
      // TERM=xterm-256color without COLORTERM is the usual SSH / tmux env.
      // 256 colors approximate hex closely; downgrading there discarded the
      // user's theme for most of them.
      const theme = createLogInkTheme({ env: { TERM: 'xterm-256color' }, preset: 'catppuccin' })
      expect(theme.colors.accent).toBe(THEME_PRESET_COLORS.catppuccin.accent)
      expect(theme.downgradedFrom).toBeUndefined()
    })

    it('records which preset was downgraded so the runtime can say so', () => {
      expect(createLogInkTheme({ env: { TERM: 'xterm' }, preset: 'nord' }).downgradedFrom).toBe('nord')
      // Nothing to report for ANSI-native presets or truecolor terminals.
      expect(createLogInkTheme({ env: { TERM: 'xterm' }, preset: 'default' }).downgradedFrom).toBeUndefined()
      expect(createLogInkTheme({ env: { COLORTERM: 'truecolor' }, preset: 'nord' }).downgradedFrom).toBeUndefined()
    })

    it('keeps a hex theme on 16 colors when COCO_TRUECOLOR=1 or forceTruecolor is set', () => {
      const viaEnv = createLogInkTheme({ env: { TERM: 'xterm', COCO_TRUECOLOR: '1' }, preset: 'nord' })
      expect(viaEnv.colors.accent).toBe(THEME_PRESET_COLORS.nord.accent)
      expect(viaEnv.downgradedFrom).toBeUndefined()
      const viaConfig = createLogInkTheme({ env: { TERM: 'xterm' }, preset: 'nord', forceTruecolor: true })
      expect(viaConfig.colors.accent).toBe(THEME_PRESET_COLORS.nord.accent)
      // An explicit `false` in config beats the env var.
      const off = createLogInkTheme({ env: { TERM: 'xterm', COCO_TRUECOLOR: '1' }, preset: 'nord', forceTruecolor: false })
      expect(off.downgradedFrom).toBe('nord')
    })
  })

  describe('mono color level', () => {
    it.each([
      ['TERM=dumb', { TERM: 'dumb' }],
      ['FORCE_COLOR=0', { FORCE_COLOR: '0', COLORTERM: 'truecolor' }],
    ])('turns color off for %s', (_label, env) => {
      // Only NO_COLOR used to switch color off; these two still got escapes.
      const theme = createLogInkTheme({ env, preset: 'catppuccin' })
      expect(theme.noColor).toBe(true)
      expect(theme.colors).toEqual({})
    })

    it('still lets an explicit noColor: false win', () => {
      expect(createLogInkTheme({ env: { TERM: 'dumb' }, noColor: false }).noColor).toBe(false)
    })
  })

  describe('selection foreground', () => {
    it('derives a white foreground for dark-selection themes', () => {
      const theme = createLogInkTheme({
        env: { COLORTERM: 'truecolor' },
        preset: 'catppuccin',
      })
      expect(theme.colors.selection).toBe('#45475a')
      expect(theme.colors.selectionForeground).toBe('#ffffff')
    })

    it('derives a black foreground for light-selection themes', () => {
      const theme = createLogInkTheme({
        env: { COLORTERM: 'truecolor' },
        preset: 'solarized-light',
      })
      expect(theme.colors.selection).toBe('#eee8d5')
      expect(theme.colors.selectionForeground).toBe('#000000')
    })

    it('keeps a readable selection foreground through the non-truecolor downgrade', () => {
      // A light theme on a 16-color terminal downgrades its palette to
      // `default` but preserves its own light selection bg — the derived
      // foreground must follow the *preserved* bg, not default's dark one.
      const theme = createLogInkTheme({
        env: { TERM: 'xterm' },
        preset: 'solarized-light',
      })
      expect(theme.colors.selection).toBe('#eee8d5')
      expect(theme.colors.selectionForeground).toBe('#000000')
    })

    it('honors an explicit selectionForeground override', () => {
      const theme = createLogInkTheme({
        colors: { selectionForeground: '#abcdef' },
        env: { COLORTERM: 'truecolor' },
        preset: 'catppuccin',
      })
      expect(theme.colors.selectionForeground).toBe('#abcdef')
    })

    it('sets no selection foreground for no-color themes', () => {
      const theme = createLogInkTheme({ noColor: true, preset: 'catppuccin' })
      expect(theme.colors.selectionForeground).toBeUndefined()
    })
  })
})
