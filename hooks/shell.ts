import type { EngineInterface } from 'claude-code'
import { atom, update } from 'claude-code'

import type { ChangesCopy } from '../types'
import { copyAt, folderOf, isTouched, markTouched, sessionCopy } from './copies'
import { listNew } from './edits'
import { git, hasFilters } from './git'
import { linked } from './gitdiff'
import { switchCopy } from './refresh'
import { INITIAL, settings, VIEW_SHAPE } from './store'

const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

const NAMED =
  /(["'])((?:~|\$HOME|\.\.)?\/[^"'\n]*)\1|(?<![\w.~/:}*-])((?:~|\$HOME|\.\.)?\/[^\s"'`;&|<>(){},]*)/g
const MOST_PATHS = 12
const MOST_FILES = 200
// Linux stamps files from a clock that can run a few milliseconds behind.
const SLACK_MS = 10

type Span = { from: number; to: number }

export function pathsIn(command: string, cwd: string, home: string | undefined): string[] {
  const found = new Set<string>()
  for (const [, , quoted, bare] of command.matchAll(NAMED)) {
    const named = quoted ?? bare ?? ''
    if (/^(~|\$HOME)/.test(named) && home === undefined) continue
    const path = named
      .replace(/^(~|\$HOME)(?=\/)/, () => home ?? '')
      .replace(/^\.\.(?=\/)/, () => `${cwd}/..`)
      .replace(/\/[^/]*[*?[$`].*$/, '')
      .replace(/\/+$/, '')
    if (path !== '' && !path.startsWith('/dev/')) found.add(path)
  }

  return [...found].slice(0, MOST_PATHS)
}

async function folderAt($: EngineInterface, path: string): Promise<string> {
  const isFolder = await $.fs.stat(path).then(
    at => at.kind === 'dir',
    () => false,
  )

  return isFolder ? path : folderOf(path)
}

async function hasCommitted($: EngineInterface, root: string, span: Span): Promise<boolean> {
  const line = await git($, root, ['rev-list', '--timestamp', '-1', 'HEAD'])
  const seconds = Number.parseInt(line ?? '', 10)

  return seconds >= Math.floor(span.from / 1000) && seconds <= span.to / 1000
}

async function changedIn($: EngineInterface, copy: ChangesCopy): Promise<string[] | null> {
  const ask = { path: copy.root, vcs: copy.vcs, base: 'head' as const, isStatOnly: true }
  const isOurs = copy.vcs === 'git' && !(await hasFilters($, copy.root))
  const { files } = await (isOurs ? linked($, ask) : $.vcs.diff(ask))

  return files ? files.map(file => `${copy.root}/${file.path}`) : null
}

async function looseIn($: EngineInterface, copy: ChangesCopy): Promise<string[]> {
  if (copy.vcs !== 'git') return []
  const out = await git($, copy.root, ['ls-files', '--others', '--exclude-standard', '-z'])

  return (out ?? '')
    .split('\0')
    .filter(Boolean)
    .map(path => `${copy.root}/${path}`)
}

async function hasWritten(
  $: EngineInterface,
  copy: ChangesCopy,
  named: readonly string[],
  span: Span,
): Promise<boolean> {
  const changed = await changedIn($, copy).catch(() => null)
  const paths = changed ?? [...named, ...(await looseIn($, copy))]
  const times = await Promise.all(
    paths.slice(0, MOST_FILES).map(path =>
      $.fs.stat(path).then(
        at => (at.kind === 'file' ? at.mtimeMs : 0),
        () => 0,
      ),
    ),
  )

  return times.some(time => time >= span.from - SLACK_MS && time <= span.to + 1)
}

export async function followShell(
  $: EngineInterface,
  command: string,
  from: number,
): Promise<void> {
  const span = { from, to: await $.clock.now() }
  const home = await $.env.get('HOME')
  const paths = pathsIn(command, await $.session.cwd(), home)
  if (paths.length === 0) return
  const session = await sessionCopy($)
  const found = await Promise.all(
    paths.map(async path => ({ path, copy: await copyAt($, await folderAt($, path)) })),
  )
  const unlisted = new Map<string, { copy: ChangesCopy; named: string[] }>()
  for (const { path, copy } of found) {
    if (!copy || copy.root === home || copy.root === session?.root || isTouched(copy.root)) continue
    const named = unlisted.get(copy.root)?.named ?? []
    unlisted.set(copy.root, { copy, named: [...named, path] })
  }
  const changed = await Promise.all(
    [...unlisted.values()].map(async ({ copy, named }) => {
      const is =
        (await hasWritten($, copy, named, span).catch(() => false)) ||
        (copy.vcs === 'git' && (await hasCommitted($, copy.root, span).catch(() => false)))

      return is ? [copy] : []
    }),
  )
  const [first, ...rest] = changed.flat()
  if (first === undefined) return
  for (const copy of [first, ...rest]) markTouched(copy.root)
  const v = await update($, view, now => now)
  if (v.isDemo) return
  const shown = v.copy ?? session
  if (shown !== null) await listNew($, shown)
  else if (settings.isFollowingEdits) await switchCopy($, first, false)
}
