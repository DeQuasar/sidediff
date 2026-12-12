import type { Register } from 'claude-code'
import { atom, read, update } from 'claude-code'

import {
  COPY,
  COPY_KEY,
  closeCopies,
  EDGE_BOTTOM,
  EDGE_TOP,
  focusOn,
  hasCopyList,
  hop,
  MORE,
  nav,
  nudge,
  PROJECT_KEY,
  ROW_KEY,
  rowOf,
} from './keys'
import { list } from './pane'
import { show, showSnippet } from './show'
import { CODE, FILES_SHAPE, INITIAL, PANE, settings, VIEW_SHAPE, visible } from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], FILES_SHAPE)
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

export function hearInput(on: Parameters<Register>[0]): void {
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
    const isInCopies = COPY_KEY.test(e.element ?? '') || PROJECT_KEY.test(e.element ?? '')
    if (v.isCopyListOpen && !isInCopies) await closeCopies($)
    if (e.element === nav.stepping) return moved
    const row = rowOf(e.element)
    if (row?.kind === 'file') {
      const file = visible(await read($, files), v)[row.index]
      if (file) void show($, file.path, false)
    }
    if (row?.kind === 'hit') {
      const match = v.matches[row.index]
      if (match) void showSnippet($, match)
    }

    return moved
  }).catch((_$, e, next) => next(e))

  on('ui.key', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const now = e.key === 'escape' ? await read($, view) : undefined
    if (now?.isCopyListOpen) {
      await closeCopies($)
      void focusOn($, hasCopyList(now) ? COPY : MORE)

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
}
