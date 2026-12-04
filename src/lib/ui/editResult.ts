import { GenerateReviewLoopOptions } from './generateAndReviewLoop'
import { editorPrompt } from './inquirerPrompts'

/**
 * Opens the result in $EDITOR when the review loop asked for an edit.
 * `label` names what is being edited ("changelog", "recap"); the prompt said
 * "Edit the commit message" for every command before.
 */
export async function editResult(
  result: string,
  options: GenerateReviewLoopOptions,
  label = 'commit message'
): Promise<string> {
  if (options.openInEditor) {
    const subject = label.charAt(0).toUpperCase() + label.slice(1)
    return await editorPrompt({
      message: `Edit the ${label}`,
      default: result,
      waitForUserInput: false,
      validate: (text) => (text ? true : `${subject} cannot be empty`),
    })
  }

  return result
}
