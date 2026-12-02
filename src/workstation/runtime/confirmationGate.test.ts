import { needsConfirmation } from './confirmationGate'
import { createLogInkState, type LogInkState } from './inkViewModel'
import { getLogInkWorkflowActionById } from './inkWorkflows'

const destructive = { requiresConfirmation: true }

function withChoice(workflowIds: Array<string | undefined>): LogInkState {
  return {
    ...createLogInkState([]),
    pendingChoice: {
      id: 'recovery',
      title: 'Recovery',
      options: workflowIds.map((workflowId, i) => ({ key: String(i), label: `opt ${i}`, workflowId })),
    },
  }
}

describe('needsConfirmation (#1867)', () => {
  it('lets a workflow that needs no confirmation through', () => {
    expect(needsConfirmation({ requiresConfirmation: false }, { id: 'stage-all' }, createLogInkState([]))).toBe(false)
    expect(needsConfirmation(undefined, { id: 'unknown' }, createLogInkState([]))).toBe(false)
  })

  it('holds an unconfirmed destructive workflow behind the overlay', () => {
    expect(needsConfirmation(destructive, { id: 'delete-branch' }, createLogInkState([]))).toBe(true)
  })

  it('accepts an explicit confirmed flag and the overlay for the same id', () => {
    expect(needsConfirmation(destructive, { id: 'delete-branch', confirmed: true }, createLogInkState([]))).toBe(false)
    const open = { ...createLogInkState([]), pendingConfirmationId: 'delete-branch' }
    expect(needsConfirmation(destructive, { id: 'delete-branch' }, open)).toBe(false)
  })

  it('does not let the overlay for a DIFFERENT workflow confirm this one', () => {
    const open = { ...createLogInkState([]), pendingConfirmationId: 'drop-stash' }
    expect(needsConfirmation(destructive, { id: 'delete-branch' }, open)).toBe(true)
  })

  it('treats picking an option of the open choice as that workflow\'s consent', () => {
    const state = withChoice(['force-push-current-branch', undefined])
    expect(needsConfirmation(destructive, { id: 'force-push-current-branch' }, state)).toBe(false)
  })

  it('does NOT treat an open choice as consent for an unrelated destructive workflow', () => {
    // Before #1867 the bare presence of a pending choice was enough.
    const state = withChoice(['force-push-current-branch'])
    expect(needsConfirmation(destructive, { id: 'reset-to-commit' }, state)).toBe(true)
    expect(needsConfirmation(destructive, { id: 'drop-stash' }, state)).toBe(true)
  })

  it('still gates a real destructive registry entry while a recovery prompt is open', () => {
    const state = withChoice(['stash-and-checkout-branch'])
    const workflow = getLogInkWorkflowActionById('drop-stash')
    expect(workflow?.requiresConfirmation).toBe(true)
    expect(needsConfirmation(workflow, { id: 'drop-stash' }, state)).toBe(true)
  })
})

// Conflicts view: `u` / `U` check out one side over the working-tree file and
// stage it, so a resolution made by hand with `o` was lost on one keystroke.
describe('conflict resolution needs a y/n', () => {
  it.each(['resolve-conflict-theirs', 'resolve-conflict-ours'])('%s is held behind the overlay', (id) => {
    const workflow = getLogInkWorkflowActionById(id)
    expect(needsConfirmation(workflow, { id, payload: 'src/api.ts' } as never, createLogInkState([]))).toBe(true)
  })

  it.each([
    ['resolve-conflict-theirs', 'with the incoming version'],
    ['resolve-conflict-ours', "with your branch's version"],
  ])('%s names the file and the side in its warning', (id, side) => {
    const workflow = getLogInkWorkflowActionById(id)
    const state = { ...createLogInkState([]), pendingConfirmationId: id, pendingConfirmationPayload: 'src/api.ts' }
    const warning = typeof workflow?.warning === 'function' ? workflow.warning(state) : workflow?.warning

    expect(warning).toContain('src/api.ts')
    expect(warning).toContain(side)
    expect(warning).toContain('Edits you made to it are lost')
  })

  it('staging as-is stays a single key; the marker check asks only when markers remain', () => {
    expect(needsConfirmation(getLogInkWorkflowActionById('resolve-conflict-stage'), { id: 'resolve-conflict-stage' }, createLogInkState([]))).toBe(false)
    expect(needsConfirmation(
      getLogInkWorkflowActionById('resolve-conflict-stage-with-markers'),
      { id: 'resolve-conflict-stage-with-markers' },
      createLogInkState([]),
    )).toBe(true)
  })
})
