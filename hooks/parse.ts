import type { VcsDiffFile } from 'claude-code'

export type Status = 'A' | 'M' | 'D' | 'R' | 'T'

const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  a: '\x07',
  b: '\b',
  f: '\f',
  v: '\v',
}

function named(line: string | undefined): string | undefined {
  if (line === undefined) return undefined
  const quoted = /^"[ab]\/(.*)"$/.exec(line)?.[1]
  if (quoted !== undefined)
    return quoted.replace(/\\([0-7]{3}|.)/g, (_, code: string) =>
      code.length === 3 ? String.fromCharCode(parseInt(code, 8)) : (ESCAPES[code] ?? code),
    )

  return /^[ab]\/(.*?)\t?$/.exec(line)?.[1]
}

export function patches(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of text.split(/^diff --git /m).slice(1)) {
    const at = part.search(/^@@ /m)
    if (at === -1) continue
    const head = part.slice(0, at)
    const path = named(/^\+\+\+ (.*)$/m.exec(head)?.[1]) ?? named(/^--- (.*)$/m.exec(head)?.[1])
    if (path !== undefined) out.set(path, part.slice(at).replace(/\n+$/, ''))
  }

  return out
}

export function numstat(text: string): VcsDiffFile[] {
  const files: VcsDiffFile[] = []
  for (const line of text.split('\0')) {
    const [added, removed, ...rest] = line.split('\t')
    const path = rest.join('\t')
    if (added === undefined || removed === undefined || path === '') continue
    files.push({
      path,
      added: Number(added) || 0,
      removed: Number(removed) || 0,
      isUntracked: false,
      isBinary: added === '-',
      renamedFrom: null,
    })
  }

  return files
}

export function nameStatus(text: string): Map<string, Status> {
  const out = new Map<string, Status>()
  const parts = text.split('\0')
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const letter = parts[at]?.[0]
    const path = parts[at + 1]
    if (path && (letter === 'A' || letter === 'M' || letter === 'D' || letter === 'T'))
      out.set(path, letter)
  }

  return out
}
