import type { EngineInterface } from 'claude-code'

type Run = {
  why: string
  detect: number
  stat: number
  patch: number
  write: number
  total: number
  files: number
  lines: number
}

type Frame = { at: number; offset: number; spent: number; isShift: boolean }

let isVerbose = false
let skipped = 0
let drawn = 0
let shiftAt = -1
let perfFile: string | undefined
const runs: Run[] = []
const shows: { ms: number; isCached: boolean }[] = []
const frames: Frame[] = []

export function timed(began: number, isCached: boolean): void {
  shows.push({ ms: Date.now() - began, isCached })
  if (shows.length > 200) shows.shift()
}

export const verbose = (): boolean => isVerbose

export function toggleVerbose(): boolean {
  isVerbose = !isVerbose

  return isVerbose
}

export function skip(): void {
  skipped += 1
}

export function record($: EngineInterface, run: Run): void {
  runs.push(run)
  if (runs.length > 100) runs.shift()
  $.ui.log(
    `refresh ${run.why}: ${run.total}ms (detect ${run.detect}, stat ${run.stat}, patch ${run.patch}, write ${run.write}) ${run.files} files, ${run.lines} diff lines`,
    { to: isVerbose ? 'transcript' : 'debug' },
  )
}

export function report(drawn: readonly string[]): string {
  const switches = (): string => {
    if (shows.length === 0) return 'no file switches recorded yet'
    const warm = shows.filter(one => one.isCached)
    const cold = shows.filter(one => !one.isCached)
    const mean = (list: readonly { ms: number }[]): number =>
      list.length === 0
        ? 0
        : Math.round(list.reduce((sum, one) => sum + one.ms, 0) / list.length)

    return `${shows.length} file switches: ${warm.length} from cache (mean ${mean(warm)}ms), ${cold.length} fetched (mean ${mean(cold)}ms)`
  }
  if (runs.length === 0)
    return `${drawn.join('\n')}\n${switches()}\nNo refreshes recorded yet (${skipped} skipped while the pane was closed).`
  const totals = runs.map(run => run.total).sort((a, b) => a - b)
  const mean = (pick: (run: Run) => number) =>
    Math.round(runs.reduce((sum, run) => sum + pick(run), 0) / runs.length)
  const p95 = totals[Math.min(totals.length - 1, Math.floor(totals.length * 0.95))]

  return [
    ...drawn,
    switches(),
    `${runs.length} refreshes, ${skipped} skipped while the pane was closed`,
    `total ms: mean ${mean(run => run.total)}, p95 ${p95}, max ${totals[totals.length - 1]}`,
    `mean ms by stage: detect ${mean(run => run.detect)}, stat ${mean(run => run.stat)}, patch ${mean(run => run.patch)}, write ${mean(run => run.write)}`,
    'last runs:',
    ...runs
      .slice(-8)
      .map(
        run =>
          `  ${run.why}: ${run.total}ms (${run.detect}/${run.stat}/${run.patch}/${run.write}) ${run.files} files, ${run.lines} lines`,
      ),
  ].join('\n')
}

export async function perfPath($: EngineInterface): Promise<string> {
  perfFile ??= `${(await $.process.hookEnv()).CLAUDE_PLUGIN_DATA}/perf.log`

  return perfFile
}

export function fpsLine(now: number): string {
  const recent = frames.filter(frame => now - frame.at <= 1000)
  const gaps = recent.slice(1).map((frame, index) => frame.at - (recent[index]?.at ?? frame.at))
  const worst = gaps.length === 0 ? 0 : Math.max(...gaps)
  const spent = recent.reduce((sum, frame) => sum + frame.spent, 0)
  const rows =
    recent.length < 2
      ? 0
      : Math.abs((recent[recent.length - 1]?.offset ?? 0) - (recent[0]?.offset ?? 0))

  return `${recent.length}/s · ${rows} rows/s · worst gap ${worst}ms · hook ${recent.length === 0 ? 0 : (spent / recent.length).toFixed(1)}ms`
}

export function drawReport(): string {
  const first = frames[0]?.at ?? 0
  const gaps = frames.slice(1).map((frame, index) => frame.at - (frames[index]?.at ?? frame.at))
  const busy = gaps.filter(gap => gap < 500).sort((x, y) => x - y)
  const at = (share: number) => busy[Math.min(busy.length - 1, Math.floor(busy.length * share))] ?? 0
  const shifts = frames.filter(frame => frame.isShift).length

  return [
    `${drawn} draws since load, last ${frames.length} kept, ${shifts} of them window shifts`,
    `ms between draws while scrolling: p50 ${at(0.5)}, p95 ${at(0.95)}, max ${at(1)} (${at(0.5) === 0 ? 0 : Math.round(1000 / at(0.5))} fps typical)`,
    `ms in the hook: mean ${frames.length === 0 ? 0 : (frames.reduce((sum, frame) => sum + frame.spent, 0) / frames.length).toFixed(1)}, max ${Math.max(0, ...frames.map(frame => frame.spent))}`,
    'ms since first kept draw, gap, row offset, hook ms, S = window shift:',
    ...frames.map(
      (frame, index) =>
        `${frame.at - first} +${index === 0 ? 0 : gaps[index - 1]} @${frame.offset} ${frame.spent}ms${frame.isShift ? ' S' : ''}`,
    ),
  ].join('\n')
}

export function frame(
  $: EngineInterface,
  began: number,
  offset: number,
  above: number,
): void {
  const last = frames[frames.length - 1]
  frames.push({
    at: began,
    offset,
    spent: Date.now() - began,
    isShift: last !== undefined && last.offset !== offset && shiftAt !== above,
  })
  shiftAt = above
  if (frames.length > 400) frames.shift()
  drawn += 1
  if (isVerbose && drawn % 10 === 0)
    void perfPath($)
      .then(file => $.fs.write(file, drawReport()))
      .catch(() => undefined)
}
