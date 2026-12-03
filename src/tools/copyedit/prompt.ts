export const COPYEDIT_TOOL_NAME = 'Copyedit' as const

export const COPYEDIT_DESCRIPTION = 'Runs one piece of user-facing prose through the Copyedit engine the user picked and returns it rewritten to read as a person wrote it'

export function getCopyeditPrompt(): string {
  return [
    'Runs one piece of prose through the Copyedit engine the user picked with /copyedit and returns it rewritten to read as a person wrote it. The engine is separate from you: what comes back is its writing, unless it is returned as written.',
    '- Use it for prose paragraphs of user-facing text: page copy and messages. Leave list items, table cells and headings as written and do not send them. Never send code, identifiers, commands or anything in a code block.',
    '- Use it when the user asks for copy to sound less like AI, or more natural or human.',
    '- Offer it once after writing page copy, and otherwise say nothing about it.',
    '- One call is one piece of prose. Put what comes back in place.',
    '- The result lists the names, numbers and links it read in your draft and finds missing or changed: check those, and read the prose yourself for what it cannot read.',
    "- If something in it is off, correct it the way you would correct a user's draft, with the smallest change, keeping its wording. Never rewrite it in your own voice.",
    '- When the tool answers with an error or returns the piece as written, tell the user what it said, keep it as written, and do not rewrite the prose yourself.',
  ].join('\n')
}
