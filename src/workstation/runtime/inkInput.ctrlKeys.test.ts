import { GitLogRow } from '../../git/logData'
import { getLogInkInputEvents, PUSH_SUB_CHOICE } from './inkInput'
import { applyLogInkAction, createLogInkState } from './inkViewModel'

// Raw mode turns off the terminal's ISIG and IXON, so Ctrl+<letter> reaches
// the app as the plain letter with `ctrl` set. Before this guard every such
// chord fired the letter's binding: Ctrl+Z opened the revert / undo confirms
// (one `y` later, work was gone), Ctrl+Q quit, Ctrl+Y answered a confirm and
// Ctrl+P picked "Push" in the push prompt.

const rows: GitLogRow[] = [
  {
    type: 'commit',
    graph: '*',
    shortHash: 'abc1234',
    hash: 'abc123456789',
    parents: ['def567890123'],
    date: '2026-04-29',
    author: 'Coco Test',
    refs: ['HEAD -> main'],
    message: 'feat: add log TUI interactions',
  },
  {
    type: 'commit',
    graph: '*',
    shortHash: 'def5678',
    hash: 'def567890123',
    parents: [],
    date: '2026-04-28',
    author: 'Coco Test',
    refs: [],
    message: 'chore: initial commit',
  },
]

const ctrl = { ctrl: true }

describe('Ctrl+<letter> keys', () => {
  it('Ctrl+Z does not open the global-undo confirm that plain z opens', () => {
    const state = createLogInkState(rows)
    const context = { reflogUndoDescription: 'undo commit abc1234' }

    expect(getLogInkInputEvents(state, 'z', {}, context)).not.toEqual([])
    expect(getLogInkInputEvents(state, 'z', ctrl, context)).toEqual([])
  })

  it('Ctrl+Q does not quit; plain q still does', () => {
    const state = createLogInkState(rows)

    expect(getLogInkInputEvents(state, 'q')).toEqual([{ type: 'exit' }])
    expect(getLogInkInputEvents(state, 'q', ctrl)).toEqual([])
  })

  it('Ctrl+S does nothing in the history view', () => {
    expect(getLogInkInputEvents(createLogInkState(rows), 's', ctrl)).toEqual([])
  })

  it('Ctrl+Y does not answer a pending confirm; plain y still does', () => {
    const state = applyLogInkAction(createLogInkState(rows), {
      type: 'setPendingConfirmation',
      value: 'reset-to-commit',
    })

    expect(getLogInkInputEvents(state, 'y', ctrl)).toEqual([])
    expect(getLogInkInputEvents(state, 'y')).not.toEqual([])
  })

  it('Ctrl+P does not pick "Push" in the push prompt; plain p still does', () => {
    const state = applyLogInkAction(createLogInkState(rows), {
      type: 'setPendingChoice',
      value: PUSH_SUB_CHOICE,
    })

    expect(getLogInkInputEvents(state, 'p', ctrl)).toEqual([])
    expect(getLogInkInputEvents(state, 'p')).not.toEqual([])
  })

  it('Ctrl+D / Ctrl+U / Ctrl+P / Ctrl+N do nothing in a list view', () => {
    const state = createLogInkState(rows)

    for (const letter of ['d', 'u', 'p', 'n']) {
      expect(getLogInkInputEvents(state, letter, ctrl)).toEqual([])
    }
  })

  it('keeps Ctrl+U clearing the filter text', () => {
    let state = applyLogInkAction(createLogInkState(rows), { type: 'toggleFilterMode' })
    state = applyLogInkAction(state, { type: 'appendFilter', value: 'feat' })
    const events = getLogInkInputEvents(state, 'u', ctrl)

    expect(events).not.toEqual([])
  })

  it('leaves Ctrl+C as quit', () => {
    expect(getLogInkInputEvents(createLogInkState(rows), 'c', ctrl)).toEqual([{ type: 'exit' }])
  })

  it('leaves Ctrl+arrow keys alone (Ink reports them with an empty input)', () => {
    const state = createLogInkState(rows)
    expect(getLogInkInputEvents(state, '', { ctrl: true, downArrow: true })).toEqual(
      getLogInkInputEvents(state, '', { downArrow: true })
    )
  })
})
