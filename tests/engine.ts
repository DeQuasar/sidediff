import type { On } from 'claude-code'
import type { test } from 'claude-code/testing'

export const HOME = '/repo'
export const OTHER = '/repo/.claude/worktrees/x'
export const API = '/work/api'

const PANE = {
  plugin: 'changes',
  component: 'Pane',
  requestId: 'changes',
  surface: 'terminal',
  props: {
    title: 'Changes',
    isFocused: true,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

type Diffed = { path: string; base: string; paths?: readonly string[]; isStatOnly?: boolean }

const file = (path: string, isStatOnly: boolean | undefined) => ({
  path,
  added: /^(new|gone|trim|locked)/.test(path) ? 0 : 1,
  removed: /^(gone|trim|locked)/.test(path) && !path.includes('empty') ? 3 : 0,
  isUntracked: path.startsWith('new'),
  isBinary: path.endsWith('.png'),
  renamedFrom: null,
  ...(isStatOnly || path.startsWith('lost')
    ? {}
    : { patch: `@@ -1,1 +1,2 @@\n line\n+new in ${path}` }),
})

export function engine(on: On, isRefusingOther = false, hasFilters = false) {
  const diffs: Diffed[] = []
  const fast: {
    hasNode: boolean
    root?: string
    numstat?: string
    line?: string
    spawns: string[]
    paths: string[]
  } = {
    hasNode: false,
    root: '/plugin',
    spawns: [],
    paths: [],
  }
  const detected: string[] = []
  const gone = new Set<string>()
  const branches: Record<string, string> = {}
  const heads: Record<string, string> = {}
  const revs: string[] = []
  const lower: string[] = []
  const at = { cwd: HOME, hasStatus: true }
  const written: Record<string, number> = {}
  const committed: Record<string, number> = {}
  const filters = new Set<string>()
  const unborn = new Set<string>()
  const indexed = new Set<string>()
  const texts: Record<string, string> = {}
  const sizes: Record<string, number> = {}
  const patches: Record<string, string> = {}
  const reads: { path: string; length?: number }[] = []
  const statusCalls: { argv: string[]; env?: Record<string, string> }[] = []
  const gits: string[][] = []
  const listed: Record<string, string[]> = {
    [HOME]: ['a.ts', 'b.ts', 'c.ts'],
    [OTHER]: ['x.ts'],
    [API]: ['auth.ts', 'login.ts'],
  }
  on('command.register', () => ({ value: { command: 'changes' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__changes__show_code' } }))
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('ui.panes', () => ({
    value: [{ id: 'changes', title: 'Changes', isShown: true, isFocused: true, isPlaced: true }],
  }))
  on('ui.scroll', () => ({}))
  on('ui.focus', () => ({}))
  on('ui.log', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/work' : undefined }))
  on('session.cwd', () => ({ value: at.cwd }))
  on('classic.SessionStart', () => (lower.length > 0 ? { watchPaths: [...lower] } : {}))
  on('classic.FileChanged', () => ({}))
  on('tool.call', () => ({ result: {} }))
  on('process.hookEnv', () => ({
    value: (fast.root === undefined ? {} : { CLAUDE_PLUGIN_ROOT: fast.root }) as Record<
      string,
      string
    >,
  }))
  on('process.spawn', async function* (_, e) {
    fast.spawns.push(e.argv.slice(0, 2).join(' '))
    fast.paths = JSON.parse(String(e.input ?? '[]'))
    const line = fast.spawns.length === 1 ? fast.line : undefined
    if (line !== undefined) yield { stream: 'stdout' as const, text: line }

    return { value: { code: 0, signal: null } }
  })
  on('process.run', (_, e) => {
    const said = (stdout: string, exitCode = 0) => ({
      value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    })
    if (e.argv[0] === 'git') gits.push([...e.argv])
    const where = e.init?.cwd ?? ''
    if (e.argv.includes('diff-index')) indexed.add(where)
    if (e.argv.includes('rev-list') && where in committed)
      return said(`${Math.floor((committed[where] ?? 0) / 1000)} abc\n`)
    if (e.argv.includes('config') && filters.has(where)) return said('filter.x.clean\n')
    const dirty = Object.keys(written).filter(path => path.startsWith(`${where}/`))
    if (unborn.has(where) && e.argv.includes('--others'))
      return said(dirty.map(path => `${path.slice(where.length + 1)}\0`).join(''))
    if (
      dirty.length > 0 &&
      !unborn.has(where) &&
      e.argv.includes('--numstat') &&
      e.argv.includes('HEAD')
    )
      return said(dirty.map(path => `1\t0\t${path.slice(where.length + 1)}\0`).join(''))
    if (e.argv[0] === 'node') return said('', fast.hasNode ? 0 : 1)
    if (
      e.argv[0] === 'git' &&
      e.init?.cwd === HOME &&
      e.argv.includes('--numstat') &&
      fast.numstat !== undefined
    )
      return said(fast.numstat)
    if (e.argv[0] === 'git' && e.argv.includes('ls-tree'))
      return said('a.ts\0src\0src/b.ts\0src/gen\0src/gen/kept.ts\0lib\0lib/c.ts\0')
    if (e.argv[0] === 'git' && e.argv.includes('--ignored'))
      return said('node_modules/\0src/gen/\0.env\0')
    if (e.argv[0] === 'git' && e.argv.includes('--absolute-git-dir'))
      return said(`${e.init?.cwd}/.git\n`)
    if (e.argv[0] === 'git' && e.argv.includes('--git-common-dir'))
      return said(`${e.init?.cwd}/.git\n`)
    if (e.argv[0] === 'git' && e.argv.includes('rev-parse')) {
      revs.push(e.init?.cwd ?? '')

      return said(heads[e.init?.cwd ?? ''] ?? 'aaa\nmain\n')
    }
    if (e.argv[0] === 'git' && e.init?.cwd === HOME && e.argv.includes('-p'))
      return said(
        e.argv.includes('lost.ts')
          ? 'diff --git a/lost.ts b/lost.ts\n--- a/lost.ts\n+++ b/lost.ts\n@@ -1,1 +1,2 @@\n line\n+from our own git\n'
          : '',
      )
    if (e.argv[0] === 'git' && e.argv.includes('--name-status')) {
      statusCalls.push({ argv: [...e.argv], env: e.init?.env })
      if (!at.hasStatus || e.init?.cwd !== HOME) return said('', 1)
      const names = (listed[HOME] ?? []).filter(name => !name.startsWith('new'))
      const letter = (name: string) =>
        name.startsWith('gone') ? 'D' : name.startsWith('added') ? 'A' : 'M'

      return said(names.map(name => `${letter(name)}\0${name}\0`).join(''))
    }
    const branch = branches[e.init?.cwd ?? '']
    if (e.argv[0] === 'git' && e.argv.includes('--show-current') && branch !== undefined)
      return said(`${branch}\n`)
    if (!isRefusingOther || e.init?.cwd !== OTHER || e.argv[0] !== 'git') return said('', 1)
    if (e.argv.includes('config')) return hasFilters ? said('filter.x.clean sh\n') : said('', 1)
    if (e.argv.includes('--numstat')) return said('1\t0\tx.ts\0')
    if (e.argv.includes('ls-files')) return said('y.ts\0z.bin\0')
    if (e.argv.includes('diff-index'))
      return said(
        'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1,1 +1,2 @@\n line\n+from git\n',
      )

    return said('', 1)
  })
  on('fs.stat', (_, e) => {
    if ([...gone].some(root => e.path.startsWith(root))) return { deny: 'no such folder' }
    if (/\/gone/.test(e.path)) return { deny: 'stat failed: ENOENT' }
    if (/\/locked/.test(e.path)) return { deny: 'stat failed: EACCES' }
    const kind = /\.\w+$/.test(e.path) ? ('file' as const) : ('dir' as const)

    return {
      value: {
        kind,
        size: sizes[e.path] ?? (e.path.endsWith('z.bin') ? 5_000_000 : 3),
        mtimeMs: written[e.path] ?? 0,
        isLink: /\/link/.test(e.path),
      },
    }
  })
  const slow = new Map<string, Promise<void>>()
  const held = new Map<string, Promise<void>>()
  const broken = new Set<string>()
  on('fs.read', async (_, e) => {
    await slow.get(e.path)
    const length = e.length
    reads.push({ path: e.path, length })

    return { value: (texts[e.path] ?? 'a\nb\n').slice(0, length) }
  })
  on('vcs.detect', (_, e) => {
    detected.push(e.path)
    if ([...gone].some(root => e.path.startsWith(root))) return null
    if (e.path === '/work') return null
    const apart = /^\/(?:work|old)\/\w+/.exec(e.path)?.[0]
    const root = apart ?? (e.path.startsWith(OTHER) ? OTHER : HOME)

    return {
      vcs: 'git',
      root,
      mainRoot: apart ?? HOME,
      revision: null,
      branch: root === OTHER ? 'feat/x' : 'main',
      defaultBranch: 'main',
      remote: null,
    }
  })
  on('vcs.list', async (_, e) => {
    await slow.get(`list:${e.path}`)

    return (
      /^\/(work|old)\//.test(e.path)
        ? []
        : [
            { path: HOME, vcs: 'git', branch: 'main' },
            { path: OTHER, vcs: 'git', branch: 'feat/x' },
          ]
    ).filter(copy => !gone.has(copy.path))
  })
  on('vcs.diff', async (_, e) => {
    await slow.get(`diff:${e.path}`)
    diffs.push({ path: e.path, base: e.base, paths: e.paths, isStatOnly: e.isStatOnly })
    if (gone.has(e.path)) return { unknown: 'no such folder' }
    if (broken.has(e.path)) return { unknown: 'broken' }
    if (isRefusingOther && e.path === OTHER)
      return { unknown: "this repository's layout, settings or git was refused" }
    if (e.base !== 'head') return { base: 'main', files: [] }
    const names = (listed[e.path] ?? []).filter(
      name => e.paths === undefined || e.paths.includes(name),
    )

    await held.get(e.path)

    return {
      base: 'HEAD',
      files: names.map(name => {
        const patch = patches[name]

        return { ...file(name, e.isStatOnly), ...(patch && !e.isStatOnly ? { patch } : {}) }
      }),
    }
  })

  return {
    diffs,
    detected,
    listed,
    gone,
    branches,
    heads,
    revs,
    at,
    statusCalls,
    gits,
    lower,
    fast,
    opened,
    slow,
    held,
    broken,
    written,
    committed,
    filters,
    unborn,
    indexed,
    texts,
    sizes,
    patches,
    reads,
  }
}

export const settle = async () => {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve()
}

type Kit = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[0]

export function driver(surface: 'terminal' | 'desktop') {
  const pane = { ...PANE, surface }

  async function inOther($: Kit) {
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    await editOther($)
  }

  async function editOther($: Kit) {
    await $.tool.call({
      tool: 'Edit',
      file_path: `${OTHER}/x.ts`,
      old_string: 'a',
      new_string: 'b',
    })
    let ui = await $.ui.mount(pane)
    for (let turn = 0; turn < 20; turn += 1) {
      if (/x\.ts/.test((await ui.find({ type: 'Button', key: 'file0' }))?.text ?? '')) break
      await ui.unmount()
      await settle()
      ui = await $.ui.mount(pane)
    }
    await ui.unmount()
  }

  async function redrawn($: Kit) {
    await settle()

    return $.ui.mount(pane)
  }

  async function edit($: Kit, path: string) {
    await $.tool.call({ tool: 'Edit', file_path: path, old_string: 'a', new_string: 'b' })
    for (let turn = 0; turn < 10; turn += 1) await settle()
  }

  return { pane, inOther, editOther, redrawn, edit }
}
