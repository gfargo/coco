import { LOG_INK_KEY_BINDINGS } from './inkKeymap'

// The help overlay and the palette show each binding's description on one
// row, cut to the terminal width. Keep them to one short user-facing
// sentence: issue refs and design rationale belong in code comments.
const MAX_DESCRIPTION_LENGTH = 100

describe('keybinding help copy', () => {
  it.each(LOG_INK_KEY_BINDINGS.map((binding) => [binding.id, binding.description]))(
    '%s has no issue reference',
    (_id, description) => {
      expect(description).not.toMatch(/#\d/)
    }
  )

  it.each(LOG_INK_KEY_BINDINGS.map((binding) => [binding.id, binding.description]))(
    `%s fits in ${MAX_DESCRIPTION_LENGTH} characters`,
    (_id, description) => {
      expect(description.length).toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH)
    }
  )
})
