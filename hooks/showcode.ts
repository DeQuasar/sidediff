import type { EngineInterface } from 'claude-code'

import { open } from './api'

export type Input = { path?: unknown; line?: unknown; end_line?: unknown; note?: unknown }

export async function offerShowCode($: EngineInterface): Promise<void> {
  await $.tool.register({
    name: 'show_code',
    description:
      'Show a code snippet to the person in the Changes pane beside the chat: a file, the line to centre on, and a one-line note saying why it matters.',
    whenToUse:
      'Only when the person asks to be shown, taken to, or pointed at code. Not for every file you read.',
    isReadOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'File path, absolute or relative to the repository root',
        },
        line: { type: 'integer', description: 'First line of the snippet, 1-based' },
        end_line: { type: 'integer', description: 'Last line of the snippet' },
        note: { type: 'string', description: 'One line on what this shows' },
      },
      required: ['path', 'line'],
    },
  })
}

export async function showCode($: EngineInterface, input: Input): Promise<{ result: string }> {
  if (
    typeof input.path !== 'string' ||
    typeof input.line !== 'number' ||
    !Number.isFinite(input.line)
  )
    return { result: 'show_code needs a path and a line.' }
  const shown = await open($, {
    path: input.path,
    line: input.line,
    endLine:
      typeof input.end_line === 'number' && Number.isFinite(input.end_line)
        ? input.end_line
        : undefined,
    note: typeof input.note === 'string' ? input.note : undefined,
  })

  return {
    result: shown.isShown
      ? `Shown in the Changes pane: ${input.path}:${input.line}`
      : `Could not read ${input.path}, or the pane moved on before it loaded.`,
  }
}
