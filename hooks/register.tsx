import type { Register } from 'claude-code'
import { atom, update } from 'claude-code'

import type { ChangesListing } from '../types'
import { listing, open, reload, selection } from './api'
import { loadBranch } from './branch'
import { runChanges } from './command'
import { followEdit, MOVES_BRANCH } from './edits'
import { hearInput } from './input'
import { startOver } from './load'
import { drawPane } from './pane'
import { noticed, refresh, watch } from './refresh'
import { followShell } from './shell'
import type { Input } from './showcode'
import { offerShowCode, showCode } from './showcode'
import { INITIAL, PANE, readSettings, settings, TITLE, VIEW_SHAPE } from './store'
import { nodeWorks, watchedOf } from './watcher'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

const TOOL = 'mcp__changes__show_code'
const WATCHED = new Set(['Edit', 'Write', 'NotebookEdit', 'Bash'])

export const register: Register = (on, options) => {
  readSettings(options)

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
    await offerShowCode($)
    if (settings.isOpenAtStart) void $.ui.open({ id: PANE, title: TITLE })
    watch($, true)
    void refresh($, true, 'start')
    void loadBranch($)

    return next(e)
  })

  on('classic.SessionStart', async ($, e, next) => {
    const heard = await next(e)
    if (e.source === 'clear')
      void startOver($)
        .then(() => refresh($, true, 'start'))
        .catch(() => undefined)
    if (await nodeWorks($)) return heard
    const paths = await watchedOf($, e.cwd)
    if (paths.length === 0) return heard

    return { ...heard, watchPaths: [...new Set([...(heard.watchPaths ?? []), ...paths])] }
  }).catch((_$, e, next) => next(e))

  on('classic.FileChanged', async ($, e, next) => {
    void noticed($, e.file_path).catch(() => undefined)

    return next(e)
  }).catch((_$, e, next) => next(e))

  on('command.run', { command: 'changes' }, async ($, e) => runChanges($, e.args))

  on('prompt.submit', async ($, e, next) => {
    void update($, view, v =>
      v.isFollowing && !v.isCopyPinned ? v : { ...v, isFollowing: true, isCopyPinned: false },
    )
    void refresh($, false, 'prompt')

    return next(e)
  }).catch((_$, e, next) => next(e))

  on('tool.run', { tool: TOOL }, async ($, e) => showCode($, e as unknown as Input)).catch(() => ({
    result: 'The Changes pane could not show that code.',
  }))

  on('tool.call', async ($, e, next) => {
    const from = e.tool === 'Bash' ? await $.clock.now().catch(() => undefined) : undefined
    const ran = await next(e)
    if (!WATCHED.has(String(e.tool))) return ran
    if ((ran as { isReadOnly?: boolean }).isReadOnly === true) return ran
    const input = e as { file_path?: unknown; notebook_path?: unknown; command?: unknown }
    const tool = String(e.tool)
    const named = input.file_path ?? input.notebook_path
    if (typeof named === 'string') {
      const cwd = await $.session.cwd()
      const path = named.startsWith('/') ? named : `${cwd}/${named}`
      void followEdit($, path, tool).catch(() => undefined)
    } else void refresh($, false, tool)
    if (typeof input.command === 'string') {
      if (from !== undefined) void followShell($, input.command, from).catch(() => undefined)
      if (MOVES_BRANCH.test(input.command)) void loadBranch($)
    }

    return ran
  }).catch((_$, e, next) => next(e))

  hearInput(on)
  drawPane(on)
}
