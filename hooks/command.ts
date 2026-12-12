import type { EngineInterface } from 'claude-code'
import { atom, update } from 'claude-code'

import { loadBranch } from './branch'
import { forget } from './copies'
import { showDemo } from './demo'
import { forgetRefusals } from './diff'
import { drawReport, perfPath, report, toggleVerbose } from './perf'
import { refresh } from './refresh'
import { INITIAL, PANE, TITLE, VIEW_SHAPE } from './store'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

export async function runChanges($: EngineInterface, args: string): Promise<{ text: string }> {
  const arg = args.trim()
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
    await showDemo($)

    return {
      text: 'Changes pane is showing sample data. Run /changes to go back to real changes.',
    }
  }
  forget()
  forgetRefusals()
  await update($, view, v => (v.isDemo ? { ...v, isDemo: false } : v))
  await $.ui.open({ id: PANE, title: TITLE, focus: true })
  void $.ui.focus({ requestId: PANE, key: 'search' }).catch(() => undefined)
  void refresh($, true, 'command')
  void loadBranch($)

  return { text: 'Changes pane opened.' }
}
