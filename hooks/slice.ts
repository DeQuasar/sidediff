import { HUNK, OVERSCAN } from './store'

export function windowOf(offset: number, rows: number, total: number): [number, number] {
  const stride = OVERSCAN / 2
  const start = Math.max(
    0,
    Math.floor((offset - OVERSCAN) / stride) * stride,
  )

  return [start, Math.min(total, start + rows + OVERSCAN * 2 + stride)]
}

export type Slice = { source: string; above: number; below: number; tail: string }
export type Pick = (total: number) => [number, number]

export function sliceCode(source: string, pick: Pick): Slice {
  const lines = source.split('\n')
  const [start, end] = pick(lines.length)

  return {
    source: lines.slice(start, end).join('\n'),
    above: start,
    below: lines.length - end,
    tail: '',
  }
}

export function sliceDiff(patch: string, pick: Pick): Slice | null {
  const all = patch.split('\n')
  const tail = all[all.length - 1]?.startsWith('… ') ? all.pop() ?? '' : ''
  if (all[all.length - 1] === '') all.pop()
  const head = all.findIndex(line => HUNK.test(line))
  if (head === -1) return null
  const lines = all.slice(head)
  const [start, end] = pick(lines.length)
  const out: string[] = []
  let oldAt = 0
  let newAt = 0
  let context = ''
  let run: string[] = []
  let oldFrom = 0
  let newFrom = 0
  let oldCount = 0
  let newCount = 0
  const flush = () => {
    if (run.length === 0) return
    const oldStart = oldCount === 0 ? Math.max(0, oldFrom - 1) : oldFrom
    const newStart = newCount === 0 ? Math.max(0, newFrom - 1) : newFrom
    out.push(
      `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${context}`,
      ...run,
    )
    run = []
  }
  lines.forEach((line, index) => {
    const head = HUNK.exec(line)
    if (head) {
      flush()
      oldAt = Number(head[1])
      newAt = Number(head[2])
      context = head[3] ?? ''

      return
    }
    const mark = line[0]
    const isOld = mark === ' ' || mark === '-' || line === ''
    const isNew = mark === ' ' || mark === '+' || line === ''
    if (index >= start && index < end) {
      if (run.length === 0) {
        oldFrom = oldAt
        newFrom = newAt
        oldCount = 0
        newCount = 0
      }
      run.push(line === '' ? ' ' : line)
      if (isOld) oldCount += 1
      if (isNew) newCount += 1
    }
    if (isOld) oldAt += 1
    if (isNew) newAt += 1
  })
  flush()

  return {
    source: out.join('\n'),
    above: start,
    below: lines.length - end,
    tail,
  }
}
