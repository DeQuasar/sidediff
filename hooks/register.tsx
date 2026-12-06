import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ChangesFile, ChangesListing, ChangesView } from '../types'
import { listing, open, reload, selection } from './api'
import {
  copyAt,
  copyOfFile,
  forget,
  isTouched,
  loadCopies,
  markTouched,
} from './copies'
import { DEMO_FILES, DEMO_PATCH } from './demo'
import {
  loadActions,
  loadBranch,
  refresh,
  report,
  search,
  show,
  showSnippet,
  switchCopy,
  toggleVerbose,
  touch,
  verbose,
  visible,
} from './patches'
import { CODE, HUNK, INITIAL, MATCH_ROWS, OVERSCAN, PANE, TITLE, settings, windowTop } from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], {
  shape: 'files-2',
})
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, {
  shape: 'view-5',
})

const TOOL = 'mcp__changes__show_code'
const COPY = 'copy'
const COPY_KEY = /^copy\d*$/
const LIST = 'list'
const EDGE_TOP = 'edgeTop'
const EDGE_BOTTOM = 'edgeBottom'
let owed = 0
let isMoving = false
let isEntering = false
const WATCHED = new Set(['Edit', 'Write', 'NotebookEdit', 'Bash'])
let perfFile: string | undefined

type Frame = { at: number; offset: number; spent: number; isShift: boolean }
const frames: Frame[] = []
let drawn = 0
let shiftAt = -1
let focused: string | undefined
let listFrom = 0
let listTo = 0
let listTotal = 0

async function perfPath($: EngineInterface): Promise<string> {
  perfFile ??= `${(await $.process.hookEnv()).CLAUDE_PLUGIN_DATA}/perf.log`

  return perfFile
}

function fpsLine(now: number): string {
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

function drawReport(): string {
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

function windowOf(offset: number, rows: number, total: number): [number, number] {
  const stride = OVERSCAN / 2
  const start = Math.max(
    0,
    Math.floor((offset - OVERSCAN) / stride) * stride,
  )

  return [start, Math.min(total, start + rows + OVERSCAN * 2 + stride)]
}

type Slice = { source: string; above: number; below: number; tail: string }
type Pick = (total: number) => [number, number]

function sliceCode(source: string, pick: Pick): Slice {
  const lines = source.split('\n')
  const [start, end] = pick(lines.length)

  return {
    source: lines.slice(start, end).join('\n'),
    above: start,
    below: lines.length - end,
    tail: '',
  }
}

function sliceDiff(patch: string, pick: Pick): Slice | null {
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

async function focusOn($: EngineInterface, key: string): Promise<void> {
  const moved = await $.ui.focus({ requestId: PANE, key }).catch(() => undefined)
  if (moved !== undefined && moved.deny === undefined) focused = key
}

async function step($: EngineInterface, by: number): Promise<void> {
  const v = await read($, view)
  const shown = visible(await read($, files), v)
  const keys = [
    ...(v.copies.length > 1 && v.copy !== null && !v.isDemo ? [COPY] : []),
    'search',
    ...shown.map((_, index) => `file${index}`),
    ...v.matches.slice(0, MATCH_ROWS).map((_, index) => `hit${index}`),
  ]
  let at = keys.indexOf(focused ?? '')
  if (at === -1)
    at = keys.indexOf(`file${shown.findIndex(f => f.path === v.selected)}`)
  const first = keys.indexOf('search') + 1
  const rows = keys.length - first
  if (by === 0) {
    at = keys.indexOf(`file${shown.findIndex(f => f.path === v.selected)}`)
    if (at < first) at = first
  }
  const isInList = at >= first && settings.listEnds !== 'leave' && rows > 0
  let to = Math.min(keys.length - 1, Math.max(0, at + by))
  if (isInList && settings.listEnds === 'stop')
    to = Math.min(keys.length - 1, Math.max(first, at + by))
  if (isInList && settings.listEnds === 'wrap')
    to = first + ((((at - first + by) % rows) + rows) % rows)
  const key = keys[to]
  if (key === undefined || (key === focused && by !== 0)) return
  const fileAt = /^file(\d+)$/.exec(key)?.[1]
  const file = fileAt === undefined ? undefined : shown[Number(fileAt)]
  if (fileAt !== undefined) {
    const top = windowTop(
      v.listTop,
      Number(fileAt),
      settings.listRows,
      shown.length,
    )
    if (top !== v.listTop) await update($, view, now => ({ ...now, listTop: top }))
  }
  await focusOn($, key)
  focused = key
  const hitAt = /^hit(\d+)$/.exec(key)?.[1]
  const match = hitAt === undefined ? undefined : v.matches[Number(hitAt)]
  if (file) await show($, file.path, false)
  if (match) await showSnippet($, match)
}

async function toggleCopies($: EngineInterface): Promise<void> {
  await update($, view, v => ({ ...v, isCopyListOpen: !v.isCopyListOpen }))
  await $.ui.open({ id: PANE, title: TITLE, focus: true })
  void focusOn($, COPY)
}

async function closeCopies($: EngineInterface): Promise<void> {
  await update($, view, v =>
    v.isCopyListOpen ? { ...v, isCopyListOpen: false } : v,
  )
}

async function hop($: EngineInterface, by: number): Promise<void> {
  const v = await read($, view)
  const hasList = visible(await read($, files), v).length + v.matches.length > 0
  const hasCode = v.patchPath !== null || (v.snippet !== null && !v.isFollowing)
  const stops = [
    ...(v.copies.length > 1 && v.copy !== null && !v.isDemo ? [COPY] : []),
    'search',
    ...(hasList ? [LIST] : []),
    ...(hasCode ? [CODE] : []),
  ]
  const here = COPY_KEY.test(focused ?? '')
    ? COPY
    : /^(file|hit)\d+$/.test(focused ?? '')
      ? LIST
      : focused ?? ''
  const at = stops.indexOf(here)
  const stop =
    stops[at === -1 ? 0 : (at + by + stops.length) % stops.length] ?? 'search'
  await closeCopies($)
  if (stop === LIST) nudge($, 0)
  else await focusOn($, stop)
}

async function move($: EngineInterface, by: number): Promise<void> {
  const v = await read($, view)
  if (focused === COPY && !v.isCopyListOpen && by !== 0) {
    if (by > 0) await toggleCopies($)

    return
  }
  if (focused === 'search' && by < 0) return
  if (!v.isCopyListOpen || !COPY_KEY.test(focused ?? '')) return step($, by)
  const keys = [COPY, ...v.copies.map((_, index) => `${COPY}${index}`)]
  const at = keys.indexOf(focused ?? '')
  const key = keys[Math.min(keys.length - 1, Math.max(0, at + by))]
  if (key !== undefined && key !== focused) {
    await focusOn($, key)
    focused = key
  }
}

function nudge($: EngineInterface, by: number): void {
  owed += by
  isEntering = isEntering || by === 0
  if (isMoving) return
  isMoving = true
  void (async () => {
    try {
      while (owed !== 0 || isEntering) {
        const now = owed
        owed = 0
        isEntering = false
        await move($, now)
      }
    } finally {
      isMoving = false
    }
  })().catch(() => undefined)
}

async function pickCopy($: EngineInterface, root: string): Promise<void> {
  await closeCopies($)
  await focusOn($, COPY)
  const copy = await copyAt($, root)
  if (copy) await switchCopy($, copy, true)
}

function setting(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback
}

export const register: Register = (on, options) => {
  settings.listRows = setting(options?.list_rows, 8, 3, 30)
  settings.previewLines = setting(options?.preview_lines, 400, 50, 3000)
  settings.isOpenAtStart = options?.open_at_start !== false
  settings.isFollowingEdits = options?.follow_edits !== false
  settings.listEnds =
    options?.list_ends === 'stop' || options?.list_ends === 'leave'
      ? options.list_ends
      : 'wrap'
  settings.base =
    options?.base === 'head' || options?.base === 'default'
      ? options.base
      : 'auto'

  on('engine.create', async ($, e, next) => ({
    ...(await next(e)),
    changes: {
      files: async () => ({ copy: null, base: 'head' as const, files: [] }),
      selection: async () => ({ path: null, isPinned: false }),
      open: async () => ({ isShown: false }),
      refresh: async () => ({ isDone: false }),
      list: async (e: ChangesListing) => e,
      actions: async () => [],
      act: async () => ({ isHandled: false }),
    },
  }))

  on('changes.files', async $ => ({ value: await listing($) }))

  on('changes.selection', async $ => ({ value: await selection($) }))

  on('changes.open', async ($, e) => ({ value: await open($, e) }))

  on('changes.refresh', async $ => ({ value: await reload($) }))

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'changes',
      description:
        'Show changed files in a pane; "perf" prints timings, "debug" toggles timing lines',
      argumentHint: '[perf|debug|demo]',
    })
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
          path: { type: 'string', description: 'File path, absolute or relative to the repository root' },
          line: { type: 'integer', description: 'First line of the snippet, 1-based' },
          end_line: { type: 'integer', description: 'Last line of the snippet' },
          note: { type: 'string', description: 'One line on what this shows' },
        },
        required: ['path', 'line'],
      },
    })
    if (settings.isOpenAtStart) void $.ui.open({ id: PANE, title: TITLE })
    void refresh($, true, 'start')
    void loadBranch($)

    return next(e)
  })

  on('command.run', { command: 'changes' }, async ($, e) => {
    const arg = e.args.trim()
    if (arg === 'perf') return { text: report(drawReport().split('\n').slice(0, 3)) }
    if (arg === 'debug') {
      const isOn = toggleVerbose()
      const file = isOn ? await perfPath($).catch(() => undefined) : undefined

      return {
        text: isOn
          ? `Changes: the pane header now shows live fps, and each refresh logs a timing line.${file === undefined ? '' : ` Frame log: ${file}`}`
          : 'Changes: timing lines go to the debug log only.',
      }
    }
    if (arg === 'demo') {
      await update($, files, () => DEMO_FILES)
      await update(
        $,
        view,
        (v): ChangesView => ({
          ...v,
          base: 'head',
          branch: 'fix/invoice-mail-retry',
          baseLabel: 'demo',
          copies: [],
          selected: 'app/Billing/InvoiceMailer.php',
          patchPath: 'app/Billing/InvoiceMailer.php',
          patch: DEMO_PATCH,
          snippet: null,
          matches: [],
          actions: [],
          listTop: 0,
          isFollowing: false,
          query: '',
          hits: null,
          pr: { number: 2891, url: 'https://github.com/example/app/pull/2891' },
          note: null,
          isDemo: true,
        }),
      )
      await $.ui.open({ id: PANE, title: TITLE, focus: true })
      void $.ui.focus({ requestId: PANE, key: 'search' })

      return {
        text: 'Changes pane is showing sample data. Run /changes to go back to real changes.',
      }
    }
    forget()
    await update($, view, v => (v.isDemo ? { ...v, isDemo: false } : v))
    await $.ui.open({ id: PANE, title: TITLE, focus: true })
    void $.ui.focus({ requestId: PANE, key: 'search' })
    void refresh($, true, 'command')
    void loadBranch($)

    return { text: 'Changes pane opened.' }
  })

  on('prompt.submit', async ($, e, next) => {
    void update($, view, v =>
      v.isFollowing && !v.isCopyPinned
        ? v
        : { ...v, isFollowing: true, isCopyPinned: false },
    )
    void refresh($, false, 'prompt')

    return next(e)
  })

  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.element === EDGE_TOP || e.element === EDGE_BOTTOM) {
      const isInList = /^(file|hit)\d+$/.test(focused ?? '')
      if (isInList) nudge($, e.element === EDGE_BOTTOM ? 1 : -1)
      else nudge($, 0)

      return { deny: 'the file list keeps the arrows' }
    }
    const moved = await next(e)
    if (moved.deny !== undefined) return moved
    focused = e.element
    const v = await read($, view)
    if (v.isCopyListOpen && !COPY_KEY.test(e.element ?? '')) await closeCopies($)
    const fileAt = /^file(\d+)$/.exec(e.element ?? '')?.[1]
    const hitAt = /^hit(\d+)$/.exec(e.element ?? '')?.[1]
    if (fileAt !== undefined) {
      const file = visible(await read($, files), v)[Number(fileAt)]
      if (file) void show($, file.path, false)
    }
    if (hitAt !== undefined) {
      const match = v.matches[Number(hitAt)]
      if (match) void showSnippet($, match)
    }

    return moved
  })

  on('ui.key', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.key === 'escape' && (await read($, view)).isCopyListOpen) {
      await closeCopies($)
      void focusOn($, COPY)

      return {}
    }
    if (e.key === 'tab' && !e.ctrl && !e.meta) {
      void hop($, e.shift ? -1 : 1).catch(() => undefined)

      return {}
    }
    const isArrow = e.key === 'up' || e.key === 'down'
    if (!isArrow || e.ctrl || e.shift || e.meta) return next(e)
    if (focused === CODE)
      return next({
        ...e,
        action: e.key === 'down' ? 'pane:scrollDown' : 'pane:scrollUp',
      })
    nudge($, e.key === 'down' ? 1 : -1)

    return {}
  })

  on(
    'ui.scroll',
    { component: 'Pane', requestId: PANE, origin: { kind: 'person' } },
    async ($, e, next) => {
      const row = e.pointer?.row
      if (row === undefined || row < listFrom || row >= listTo) return next(e)
      const last = Math.max(0, listTotal - settings.listRows)
      await update($, view, v => {
        const top = Math.min(last, Math.max(0, v.listTop + e.by))

        return top === v.listTop ? v : { ...v, listTop: top }
      })

      return {}
    },
  )

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as {
      path?: unknown
      line?: unknown
      end_line?: unknown
      note?: unknown
    }
    if (typeof input.path !== 'string' || typeof input.line !== 'number')
      return { result: 'show_code needs a path and a line.' }
    const shown = await open($, {
      path: input.path,
      line: input.line,
      endLine: typeof input.end_line === 'number' ? input.end_line : undefined,
      note: typeof input.note === 'string' ? input.note : undefined,
    })

    return {
      result: shown.isShown
        ? `Shown in the Changes pane: ${input.path}:${input.line}`
        : `Could not read ${input.path}.`,
    }
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if (!WATCHED.has(String(e.tool))) return ran
    if ((ran as { isReadOnly?: boolean }).isReadOnly === true) return ran
    const input = e as { file_path?: unknown; command?: unknown }
    const tool = String(e.tool)
    if (typeof input.file_path === 'string') {
      const cwd = await $.session.cwd()
      const path = input.file_path.startsWith('/')
        ? input.file_path
        : `${cwd}/${input.file_path}`
      void (async () => {
        const copy = await copyOfFile($, path)
        const v = await read($, view)
        if (copy && !isTouched(copy.root)) {
          markTouched(copy.root)
          if (v.copy !== null && !v.isDemo) void loadCopies($, v.copy)
        }
        touch(path)
        const isElsewhere =
          copy !== null && v.copy !== null && copy.root !== v.copy.root
        if (
          isElsewhere &&
          settings.isFollowingEdits &&
          v.isFollowing &&
          !v.isCopyPinned &&
          !v.isDemo
        )
          await switchCopy($, copy, false)
        else await refresh($, false, tool)
      })().catch(() => undefined)
    } else void refresh($, false, tool)
    if (
      typeof input.command === 'string' &&
      /\bgit (push|switch|checkout|commit|worktree)\b|\bgh pr\b/.test(input.command)
    )
      void loadBranch($)

    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Code, Link } = $.ui.resolve(e)
    const began = Date.now()
    const isVerbose = verbose()
    const [all, v] = await Promise.all([read($, files), read($, view)])
    const columns = e.props.bodyColumns ?? 40
    const needle = v.query.toLowerCase()
    const shown = visible(all, v)
    const rows = settings.listRows
    const first = windowTop(v.listTop, -1, rows, shown.length)
    const hasHint = shown.length > 1 && !e.props.isFocused
    listTotal = shown.length
    const hasEdges = settings.listEnds !== 'leave' && shown.length + v.matches.length > 0
    const hasCopies = v.copies.length > 1 && v.copy !== null && !v.isDemo
    const isPicking = hasCopies && v.isCopyListOpen
    listFrom =
      6 + (isPicking ? v.copies.length : 0) + (isVerbose ? 1 : 0) + (v.actions.length > 0 ? 1 : 0) + (hasHint ? 1 : 0)
    listTo = listFrom + Math.min(rows, shown.length) + 2
    const { offset, bodyRows } = e.props.scroll
    const isSnippet = v.snippet !== null && !v.isFollowing
    const span: Pick = total => windowOf(offset, bodyRows, total)
    const cut =
      isSnippet && v.snippet !== null
        ? sliceCode(v.snippet.source, span)
        : sliceDiff(v.patch, span) ?? sliceCode(v.patch, span)
    const isDiff = !isSnippet && HUNK.test(cut.source.split('\n', 1)[0] ?? '')
    const last = frames[frames.length - 1]
    frames.push({
      at: began,
      offset,
      spent: Date.now() - began,
      isShift: last !== undefined && last.offset !== offset && shiftAt !== cut.above,
    })
    shiftAt = cut.above
    if (frames.length > 400) frames.shift()
    drawn += 1
    if (isVerbose && drawn % 10 === 0)
      void perfPath($)
        .then(file => $.fs.write(file, drawReport()))
        .catch(() => undefined)
    const added = all.reduce((sum, f) => sum + f.added, 0)
    const removed = all.reduce((sum, f) => sum + f.removed, 0)
    const pick = (path: string, key: string) => async () => {
      await closeCopies($)
      await $.ui.open({ id: PANE, title: TITLE, focus: true })
      void focusOn($, key)
      await show($, path, true)
    }
    const width = Math.max(20, columns - 2)
    const row = (f: ChangesFile): string => {
      const mark = f.path === v.selected ? '▸' : ' '
      const kind = f.isUntracked ? 'A' : 'M'
      const badge = f.badge ? `${f.badge.slice(0, 8)} ` : ''
      const counts = `${badge}+${f.added} -${f.removed}`
      const room = Math.max(4, width - counts.length - 5)
      const path =
        f.path.length > room ? `…${f.path.slice(f.path.length - room + 1)}` : f.path

      return `${mark} ${kind} ${path.padEnd(room)} ${counts}`
    }
    const current = all.find(f => f.path === v.patchPath)
    const rule = '─'.repeat(width)
    const title = (name: string, side: string): string => {
      const room = width - side.length - 1
      const cutName =
        name.length > room ? `…${name.slice(name.length - room + 1)}` : name

      return `${cutName.padEnd(room)} ${side}`
    }
    const nameOf = (copy: { path: string; branch: string; isTouched: boolean }) =>
      `${copy.branch || copy.path.slice(copy.path.lastIndexOf('/') + 1)}${copy.isTouched ? ' •' : ''}`
    const press = (id: string) => async () => {
      await $.changes.act({ id, copy: v.copy, selected: v.selected })
    }

    const header = (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          {hasCopies ? (
            <Button key={COPY} plain onPress={() => toggleCopies($)}>
              <Text bold>
                {v.branch || 'detached'} {isPicking ? '▴' : '▾'}
              </Text>
            </Button>
          ) : (
            <Text bold wrap="truncate-end">
              {v.branch || 'detached'}
            </Text>
          )}
          {v.pr && <Link href={v.pr.url} label={`PR #${v.pr.number}`} />}
        </Box>
        {isPicking &&
          v.copies.map((copy, index) => (
            <Button
              key={`${COPY}${index}`}
              plain
              dimColor={copy.path !== v.copy?.root}
              label={`${copy.path === v.copy?.root ? '▸' : ' '} ${nameOf(copy)}`}
              onPress={() => pickCopy($, copy.path)}
            />
          ))}
      </Box>
    )

    if (v.note !== null)
      return (
        <Box flexDirection="column" width={columns} paddingX={1}>
          {header}
          <Text dimColor>{v.note}</Text>
        </Box>
      )

    return (
      <Box flexDirection="column" width={columns} paddingX={1}>
        {header}
        <Box flexDirection="row" gap={1}>
          <Text dimColor>
            {needle === '' ? all.length : `${shown.length} of ${all.length}`}{' '}
            {all.length === 1 ? 'file' : 'files'} ·{' '}
            {v.base === 'head' ? 'uncommitted' : 'whole branch'}
            {v.isFollowing ? '' : ' · pinned'}
          </Text>
          {all.length > 0 && <Text color="success">+{added}</Text>}
          {all.length > 0 && <Text color="error">-{removed}</Text>}
        </Box>
        {isVerbose && (
          <Text dimColor wrap="truncate-end">
            redraw asks: {fpsLine(began)}
          </Text>
        )}
        {v.actions.length > 0 && (
          <Box flexDirection="row" gap={1}>
            {v.actions.map(action => (
              <Button
                key={`act:${action.id}`}
                label={action.label}
                hotkey={action.hotkey}
                onPress={press(action.id)}
              />
            ))}
          </Box>
        )}
        <Box borderStyle="round" borderDimColor paddingX={1} marginTop={1}>
          <Input
            key="search"
            placeholder="Search files and changes"
            value={v.query}
            onInput={value => void search($, value)}
            onSubmit={value => search($, value)}
          />
        </Box>
        {hasHint && (
          <Text dimColor wrap="truncate-end">
            click here or ctrl+x tab, then ↑↓ to move
          </Text>
        )}
        {shown.length === 0 && (
          <Text dimColor>
            {all.length === 0 ? 'No changes yet.' : 'Nothing matches.'}
          </Text>
        )}
        {hasEdges && (
          <Box height={0}>
            <Button key={EDGE_TOP} plain label=" " onPress={() => undefined} />
          </Box>
        )}
        {first > 0 && <Text dimColor>  ↑ {first} more</Text>}
        {shown.slice(first, first + rows).map((f, index) => (
          <Button
            key={`file${first + index}`}
            plain
            dimColor={f.path !== v.selected}
            label={row(f)}
            onPress={pick(f.path, `file${first + index}`)}
          />
        ))}
        {shown.length > first + rows && (
          <Text dimColor>  ↓ {shown.length - first - rows} more</Text>
        )}
        {v.matches.length > 0 && <Text dimColor>  elsewhere in the repo</Text>}
        {v.matches.slice(0, MATCH_ROWS).map((match, index) => (
          <Button
            key={`hit${index}`}
            plain
            dimColor={
              v.snippet?.path !== match.path || v.snippet.line !== match.line
            }
            label={`  ${match.path}:${match.line}  ${match.text}`.slice(0, width)}
            onPress={async () => {
              await closeCopies($)
              await $.ui.open({ id: PANE, title: TITLE, focus: true })
              void focusOn($, `hit${index}`)
              await showSnippet($, match)
            }}
          />
        ))}
        {v.matches.length > MATCH_ROWS && (
          <Text dimColor>  {v.matches.length - MATCH_ROWS} more matches, keep typing to narrow</Text>
        )}
        {hasEdges && (
          <Box height={0}>
            <Button key={EDGE_BOTTOM} plain label=" " onPress={() => undefined} />
          </Box>
        )}
        {(isSnippet || v.patchPath !== null) && <Text dimColor>{rule}</Text>}
        {isSnippet && v.snippet !== null && (
          <Button key={CODE} plain onPress={() => undefined}>
            <Text bold>{title(`${v.snippet.path}:${v.snippet.line}`, '')}</Text>
          </Button>
        )}
        {isSnippet && v.snippet !== null && v.snippet.note !== '' && (
          <Text dimColor>{v.snippet.note}</Text>
        )}
        {!isSnippet && v.patchPath !== null && (
          <Button key={CODE} plain onPress={() => undefined}>
            <Text bold>
              {title(
                v.patchPath,
                current ? `+${current.added} -${current.removed}` : '',
              )}
            </Text>
          </Button>
        )}
        {(isSnippet || v.patchPath !== null) && (
          <Box flexDirection="column" overflowY="scroll">
            {cut.above > 0 && <Box height={cut.above} />}
            {!isSnippet && v.patch === '' ? (
              <Text dimColor>No text diff for this file.</Text>
            ) : (
              <Code
                source={cut.source}
                format={isDiff ? 'diff' : 'source'}
                path={(isSnippet ? v.snippet?.path : v.patchPath) ?? undefined}
                startLine={isSnippet ? (v.snippet?.startLine ?? 1) + cut.above : undefined}
                wrap="truncate-end"
              />
            )}
            {cut.below > 0 && <Box height={cut.below} />}
            {cut.below === 0 && cut.tail !== '' && (
              <Text dimColor>{cut.tail}</Text>
            )}
          </Box>
        )}
      </Box>
    )
  })
}
