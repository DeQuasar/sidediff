import type { EngineInterface, Register } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { ChangesListing, ChangesView } from '../types'
import { listing, open, reload, selection } from './api'
import { loadBranch } from './branch'
import { copyOfFile, forget, isTouched, loadCopies, markTouched } from './copies'
import { DEMO_FILES, DEMO_PATCH } from './demo'
import { forgetRefusals, git } from './git'
import {
  COPY,
  COPY_KEY,
  closeCopies,
  EDGE_BOTTOM,
  EDGE_TOP,
  focusOn,
  hop,
  nav,
  nudge,
  ROW_KEY,
} from './keys'
import { drawPane, list } from './pane'
import { noticed, refresh, show, showSnippet, switchCopy, touch, watch } from './patches'
import { drawReport, perfPath, report, toggleVerbose } from './perf'
import { CODE, INITIAL, PANE, settings, TITLE, visible } from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], {
  shape: 'files-3',
})
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, {
  shape: 'view-5',
})

const TOOL = 'mcp__changes__show_code'

const WATCHED = new Set(['Edit', 'Write', 'NotebookEdit', 'Bash'])

function setting(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback
}

function parentOf(path: string): string {
  const at = path.lastIndexOf('/')

  return at === -1 ? '' : path.slice(0, at)
}

async function watchedOf($: EngineInterface, cwd: string): Promise<string[]> {
  const found = await $.vcs.detect({ path: cwd }).catch(() => null)
  if (!found) return []
  const root = found.root
  const [tree, ignored, own, common] = await Promise.all([
    git($, root, ['ls-tree', '-r', '-t', '--name-only', '-z', 'HEAD']),
    git($, root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']),
    git($, root, ['rev-parse', '--absolute-git-dir']),
    git($, root, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
  ])
  if (tree === null || ignored === null || own === null || common === null) return []
  const skipped = new Set<string>()
  const split = new Set([''])
  for (const entry of ignored.split('\0')) {
    if (!entry.endsWith('/')) continue
    const dir = entry.slice(0, -1)
    skipped.add(dir)
    for (let at = dir.indexOf('/'); at !== -1; at = dir.indexOf('/', at + 1))
      split.add(dir.slice(0, at))
  }
  const covered = tree
    .split('\0')
    .filter(path => path !== '' && split.has(parentOf(path)) && !split.has(path))
    .filter(path => !skipped.has(path))
    .map(path => `${root}/${path}`)
  const shared = common.trim()

  return [...covered, `${own.trim()}/HEAD`, `${shared}/refs`, `${shared}/packed-refs`]
}

export const register: Register = (on, options) => {
  settings.listRows = setting(options?.list_rows, 8, 3, 30)
  settings.previewLines = setting(options?.preview_lines, 400, 50, 3000)
  settings.watchSeconds = setting(options?.watch_seconds, 5, 0, 60)
  settings.cooldownMs = setting(
    typeof options?.cooldown_seconds === 'number' ? options.cooldown_seconds * 1000 : undefined,
    2000,
    0,
    30_000,
  )
  settings.isOpenAtStart = options?.open_at_start !== false
  settings.isFollowingEdits = options?.follow_edits !== false
  settings.listEnds =
    options?.list_ends === 'stop' || options?.list_ends === 'leave' ? options.list_ends : 'wrap'
  settings.base = options?.base === 'head' || options?.base === 'default' ? options.base : 'auto'

  on('engine.create', async (_$, e, next) => ({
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

  on('changes.files', async $ => ({ value: await listing($) })).catch(() => ({
    value: { copy: null, base: 'head' as const, files: [] },
  }))

  on('changes.selection', async $ => ({ value: await selection($) })).catch(() => ({
    value: { path: null, isPinned: false },
  }))

  on('changes.open', async ($, e) => ({ value: await open($, e) })).catch(() => ({
    value: { isShown: false },
  }))

  on('changes.refresh', async $ => ({ value: await reload($) })).catch(() => ({
    value: { isDone: false },
  }))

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
    if (settings.isOpenAtStart) void $.ui.open({ id: PANE, title: TITLE })
    watch($, true)
    void refresh($, true, 'start')
    void loadBranch($)

    return next(e)
  })

  on('classic.SessionStart', async ($, e, next) => {
    const heard = await next(e)
    const paths = await watchedOf($, e.cwd)
    if (paths.length === 0) return heard

    return { ...heard, watchPaths: [...new Set([...(heard.watchPaths ?? []), ...paths])] }
  }).catch((_$, e, next) => next(e))

  on('classic.FileChanged', async ($, e, next) => {
    void noticed($, e.file_path).catch(() => undefined)

    return next(e)
  }).catch((_$, e, next) => next(e))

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
    forgetRefusals()
    await update($, view, v => (v.isDemo ? { ...v, isDemo: false } : v))
    await $.ui.open({ id: PANE, title: TITLE, focus: true })
    void $.ui.focus({ requestId: PANE, key: 'search' })
    void refresh($, true, 'command')
    void loadBranch($)

    return { text: 'Changes pane opened.' }
  })

  on('prompt.submit', async ($, e, next) => {
    void update($, view, v =>
      v.isFollowing && !v.isCopyPinned ? v : { ...v, isFollowing: true, isCopyPinned: false },
    )
    void refresh($, false, 'prompt')

    return next(e)
  }).catch((_$, e, next) => next(e))

  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.element === EDGE_TOP || e.element === EDGE_BOTTOM) {
      const isInList = ROW_KEY.test(nav.focused ?? '')
      if (isInList) nudge($, e.element === EDGE_BOTTOM ? 1 : -1)
      else nudge($, 0)

      return { deny: 'the file list keeps the arrows' }
    }
    const moved = await next(e)
    if (moved.deny !== undefined) return moved
    nav.focused = e.element
    const v = await read($, view)
    if (v.isCopyListOpen && !COPY_KEY.test(e.element ?? '')) await closeCopies($)
    if (e.element === nav.stepping) return moved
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
  }).catch((_$, e, next) => next(e))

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
    if (nav.focused === CODE)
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
      if (row === undefined || row < list.from || row >= list.to) return next(e)
      const last = Math.max(0, list.total - settings.listRows)
      await update($, view, v => {
        const top = Math.min(last, Math.max(0, v.listTop + e.by))

        return top === v.listTop ? v : { ...v, listTop: top }
      })

      return {}
    },
  ).catch((_$, e, next) => next(e))

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as {
      path?: unknown
      line?: unknown
      end_line?: unknown
      note?: unknown
    }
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
        : `Could not read ${input.path}.`,
    }
  }).catch(() => ({ result: 'The Changes pane could not show that code.' }))

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if (!WATCHED.has(String(e.tool))) return ran
    if ((ran as { isReadOnly?: boolean }).isReadOnly === true) return ran
    const input = e as { file_path?: unknown; notebook_path?: unknown; command?: unknown }
    const tool = String(e.tool)
    const named = input.file_path ?? input.notebook_path
    if (typeof named === 'string') {
      const cwd = await $.session.cwd()
      const path = named.startsWith('/') ? named : `${cwd}/${named}`
      void (async () => {
        const copy = await copyOfFile($, path)
        const v = await read($, view)
        if (copy && !isTouched(copy.root)) {
          markTouched(copy.root)
          if (v.copy !== null && !v.isDemo) void loadCopies($, v.copy)
        }
        touch(path)
        const isElsewhere = copy !== null && v.copy !== null && copy.root !== v.copy.root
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
      /\bgit\b[^|;&\n]*?\s(push|pull|switch|checkout|commit|merge|rebase|reset|branch|worktree)\b/.test(
        input.command,
      )
    )
      void loadBranch($)

    return ran
  }).catch((_$, e, next) => next(e))

  drawPane(on)
}
