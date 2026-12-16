import { HUNK } from './store'

const ASCII = /^[\x20-\x7e]*$/
const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u
const PICTURE = /\p{Extended_Pictographic}/u
const ZERO = /^(?:\p{M}|\p{Cf})$/u
const JOINS = /^(?:\p{M}|\u200d|[\ufe00-\ufe0f\u{1f3fb}-\u{1f3ff}\u{e0020}-\u{e007f}])$/u
const FLAG = /^\p{Regional_Indicator}$/u

function clusters(line: string): string[] {
  const out: string[] = []
  let isJoining = false
  for (const point of line) {
    const last = out[out.length - 1]
    const isPair =
      last !== undefined && FLAG.test(point) && FLAG.test(last) && [...last].length === 1
    if (last !== undefined && (isJoining || JOINS.test(point) || isPair))
      out[out.length - 1] = last + point
    else out.push(point)
    isJoining = point === '\u200d'
  }

  return out
}

function cellsOf(cluster: string): number {
  if (cluster === '\t') return 2
  const base = [...cluster][0] ?? ''
  if (ZERO.test(base)) return 0
  if (cluster.includes('\ufe0e')) return 1
  if (WIDE.test(base) || FLAG.test(base)) return 2
  if (PICTURE.test(base) && (cluster.includes('\ufe0f') || cluster.includes('\u200d'))) return 2

  return 1
}

export function fitLine(line: string, room: number): string {
  if (ASCII.test(line) && line.length <= room) return line
  const parts = clusters(line)
  let used = 0
  let end = 0
  for (; end < parts.length; end += 1) {
    const cells = cellsOf(parts[end] ?? '')
    if (used + cells > room) break
    used += cells
  }
  if (end === parts.length) return line

  return parts.slice(0, end).join('')
}

const digits = (n: number) => String(Math.max(1, n)).length

export function fitCode(source: string, width: number, startLine?: number): string {
  const lines = source.split('\n')
  if (startLine !== undefined) {
    const room = width - digits(startLine + lines.length - 1) - 2

    return lines.map(line => fitLine(line, room)).join('\n')
  }
  if (!HUNK.test(lines[0] ?? '')) return lines.map(line => fitLine(line, width)).join('\n')
  let last = 1
  for (const line of lines) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!head) continue
    last = Math.max(
      last,
      Number(head[1]) + Number(head[2] ?? 1) - 1,
      Number(head[3]) + Number(head[4] ?? 1) - 1,
    )
  }
  const room = width - digits(last) - 3

  return lines
    .map(line => (HUNK.test(line) ? line : line.slice(0, 1) + fitLine(line.slice(1), room)))
    .join('\n')
}
