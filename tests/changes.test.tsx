import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const HOME = '/repo'
const OTHER = '/repo/.claude/worktrees/x'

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

function engine(on: On, isRefusingOther = false, hasFilters = false) {
  const diffs: Diffed[] = []
  const fast: {
    hasNode: boolean
    root?: string
    numstat?: string
    line?: string
    spawns: string[]
  } = {
    hasNode: false,
    root: '/plugin',
    spawns: [],
  }
  const detected: string[] = []
  const gone = new Set<string>()
  const branches: Record<string, string> = {}
  const heads: Record<string, string> = {}
  const revs: string[] = []
  const lower: string[] = []
  const at = { cwd: HOME, hasStatus: true }
  const statusCalls: { argv: string[]; env?: Record<string, string> }[] = []
  const gits: string[][] = []
  const listed: Record<string, string[]> = {
    [HOME]: ['a.ts', 'b.ts', 'c.ts'],
    [OTHER]: ['x.ts'],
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
    const line = fast.spawns.length === 1 ? fast.line : undefined
    if (line !== undefined) yield { stream: 'stdout' as const, text: line }

    return { value: { code: 0, signal: null } }
  })
  on('process.run', (_, e) => {
    const said = (stdout: string, exitCode = 0) => ({
      value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    })
    if (e.argv[0] === 'git') gits.push([...e.argv])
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
        size: e.path.endsWith('z.bin') ? 5_000_000 : 3,
        mtimeMs: 0,
        isLink: /\/link/.test(e.path),
      },
    }
  })
  const slow = new Map<string, Promise<void>>()
  on('fs.read', async (_, e) => {
    await slow.get(e.path)

    return { value: 'a\nb\n' }
  })
  on('vcs.detect', (_, e) => {
    detected.push(e.path)
    if ([...gone].some(root => e.path.startsWith(root))) return null
    const root = e.path.startsWith(OTHER) ? OTHER : HOME

    return {
      vcs: 'git',
      root,
      mainRoot: HOME,
      revision: null,
      branch: root === OTHER ? 'feat/x' : 'main',
      defaultBranch: 'main',
      remote: null,
    }
  })
  on('vcs.list', () =>
    [
      { path: HOME, vcs: 'git', branch: 'main' },
      { path: OTHER, vcs: 'git', branch: 'feat/x' },
    ].filter(copy => !gone.has(copy.path)),
  )
  on('vcs.diff', async (_, e) => {
    await slow.get(`diff:${e.path}`)
    diffs.push({ path: e.path, base: e.base, paths: e.paths, isStatOnly: e.isStatOnly })
    if (gone.has(e.path)) return { unknown: 'no such folder' }
    if (isRefusingOther && e.path === OTHER)
      return { unknown: "this repository's layout, settings or git was refused" }
    if (e.base !== 'head') return { base: 'main', files: [] }
    const names = (listed[e.path] ?? []).filter(
      name => e.paths === undefined || e.paths.includes(name),
    )

    return { base: 'HEAD', files: names.map(name => file(name, e.isStatOnly)) }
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
  }
}

const settle = async () => {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve()
}

for (const surface of ['terminal', 'desktop'] as const) {
  const pane = { ...PANE, surface }

  test(`the pane opens when a session starts (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()

    expect(seen.opened).toContain('changes')
  })

  test(
    `with open_at_start off, only /changes opens the pane (${surface})`,
    { options: { open_at_start: false } },
    async ($, on) => {
      const clock = mock.clock(on)
      const seen = engine(on)
      await $.session.start({ cwd: HOME, surface, isInteractive: true })
      await clock.settle()
      expect(seen.opened).toEqual([])
      await $.command.run({
        command: 'changes',
        args: '',
        origin: { kind: 'composer' },
        presentation: { isFullscreen: false, columns: 80 },
      })
      await clock.settle()

      expect(seen.opened).toContain('changes')
    },
  )

  test(`the session folder is detected by its absolute path and its files listed (${surface})`, async ($, on) => {
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)

    expect(seen.detected.every(path => path.startsWith('/'))).toBe(true)
    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/a\.ts/)
    expect((await ui.find({ type: 'Button', key: 'file2' }))?.text).toMatch(/c\.ts/)
    await ui.unmount()
  })

  test(`a patch Claude Code leaves out is read from git instead (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.listed[HOME] = ['a.ts', 'lost.ts']
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)
    await ui.press({ key: 'file1' })
    await ui.unmount()
    const redraw = await redrawn($)

    expect(await redraw.find({ text: /No text diff/ })).toBeUndefined()
    expect(seen.gits.some(argv => argv.includes('-p') && argv.includes('lost.ts'))).toBe(true)
    await redraw.unmount()
  })

  test(`the session watches tracked paths, never an ignored folder, and keeps paths other hooks watch (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.lower.push('/elsewhere/.envrc')
    const heard = await $.classic.SessionStart({ source: 'startup', cwd: HOME })

    expect(heard.watchPaths).toEqual([
      '/elsewhere/.envrc',
      `${HOME}/a.ts`,
      `${HOME}/src/b.ts`,
      `${HOME}/lib`,
      `${HOME}/.git/HEAD`,
      `${HOME}/.git/refs`,
      `${HOME}/.git/packed-refs`,
    ])
  })

  test(`a file changed outside Claude refreshes that file at once (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    const before = seen.diffs.length
    await $.classic.FileChanged({ file_path: `${HOME}/b.ts`, event: 'change' })
    await clock.settle()

    expect(seen.diffs.slice(before).some(d => d.paths?.includes('b.ts'))).toBe(true)
  })

  test(`a burst of file changes makes one full refresh (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    const before = seen.diffs.length
    for (const name of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'])
      await $.classic.FileChanged({ file_path: `${HOME}/${name}`, event: 'change' })
    await clock.advance(1000)
    const listed = seen.diffs
      .slice(before)
      .filter(d => d.isStatOnly === true && d.paths === undefined)

    expect(listed.length).toBe(1)
  })

  test(`git's own index and objects are ignored but a new HEAD refreshes (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    const before = seen.diffs.length
    await $.classic.FileChanged({ file_path: `${HOME}/.git/index`, event: 'change' })
    await $.classic.FileChanged({ file_path: `${HOME}/.git/objects/ab/cdef`, event: 'add' })
    await clock.advance(1000)
    expect(seen.diffs.length).toBe(before)
    await $.classic.FileChanged({ file_path: `${HOME}/.git/HEAD`, event: 'change' })
    await clock.advance(1000)

    expect(seen.diffs.length).toBeGreaterThan(before)
  })

  test(`a change outside the shown repository is ignored (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    const before = seen.diffs.length
    await $.classic.FileChanged({ file_path: '/somewhere/else.ts', event: 'change' })
    await clock.advance(1000)

    expect(seen.diffs.length).toBe(before)
  })

  test(`a change during the cooldown waits for it to end, then refreshes (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    const start = seen.diffs.length
    await $.classic.FileChanged({ file_path: `${HOME}/a.ts`, event: 'change' })
    await clock.settle()
    const first = seen.diffs.length
    expect(first).toBeGreaterThan(start)
    await $.classic.FileChanged({ file_path: `${HOME}/b.ts`, event: 'change' })
    await clock.advance(100)
    expect(seen.diffs.length).toBe(first)
    await clock.advance(200)

    expect(seen.diffs.slice(first).some(d => d.paths?.includes('b.ts'))).toBe(true)
  })

  test(
    `cooldown_seconds sets the wait after a refresh (${surface})`,
    { options: { cooldown_seconds: 1 } },
    async ($, on) => {
      const clock = mock.clock(on)
      const seen = engine(on)
      await $.session.start({ cwd: HOME, surface, isInteractive: true })
      await clock.settle()
      await $.classic.FileChanged({ file_path: `${HOME}/a.ts`, event: 'change' })
      await clock.settle()
      const first = seen.diffs.length
      await $.classic.FileChanged({ file_path: `${HOME}/b.ts`, event: 'change' })
      await clock.advance(500)
      expect(seen.diffs.length).toBe(first)
      await clock.advance(600)

      expect(seen.diffs.slice(first).some(d => d.paths?.includes('b.ts'))).toBe(true)
    },
  )

  test(`with node, the session runs its own watcher instead of Claude Code's (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.fast.hasNode = true
    seen.fast.line = `${HOME}/b.ts\n`
    seen.lower.push('/elsewhere/.envrc')
    const heard = await $.classic.SessionStart({ source: 'startup', cwd: HOME })
    expect(heard.watchPaths).toEqual(['/elsewhere/.envrc'])
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()

    expect(seen.fast.spawns[0]).toBe('node /plugin/hooks/watch.cjs')
    expect(seen.diffs.some(d => d.paths?.includes('b.ts'))).toBe(true)
  })

  test(`with no plugin root, Claude Code's watcher is used instead (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.fast.hasNode = true
    seen.fast.root = undefined
    const heard = await $.classic.SessionStart({ source: 'startup', cwd: HOME })
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()

    expect(heard.watchPaths).toContain(`${HOME}/a.ts`)
    expect(seen.fast.spawns).toEqual([])
  })

  test(`without node, no watcher is started (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()

    expect(seen.fast.spawns).toEqual([])
  })

  test(`one changed file is read with git, not the engine's diff (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.fast.numstat = '1\t0\tb.ts\0'
    const ui = await $.ui.mount(pane)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    const before = seen.diffs.length
    await $.classic.FileChanged({ file_path: `${HOME}/b.ts`, event: 'change' })
    await clock.settle()

    expect(seen.diffs.length).toBe(before)
    expect(seen.gits.some(argv => argv.includes('--numstat') && argv.includes('b.ts'))).toBe(true)
    await ui.unmount()
  })

  test(`a second visit to a file asks for no diff (${surface})`, async ($, on) => {
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)
    await ui.press({ key: 'file1' })
    await settle()
    const before = seen.diffs.length
    await ui.press({ key: 'file0' })
    await ui.press({ key: 'file1' })
    await settle()

    expect(seen.diffs.length).toBe(before)
    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/▸/)
    await ui.unmount()
  })

  test(`in a long list one diff fetches the files around the one pressed (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.listed[HOME] = Array.from(
      { length: 50 },
      (_, index) => `f${String(index).padStart(2, '0')}.ts`,
    )
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)
    const before = seen.diffs.length
    await ui.press({ key: 'file3' })
    await settle()
    const asked = seen.diffs.slice(before)

    expect(asked.length).toBe(1)
    expect(asked[0]?.paths).toEqual(['f07.ts', 'f08.ts', 'f09.ts'])
    const after = seen.diffs.length
    await ui.press({ key: 'file4' })
    await ui.press({ key: 'file5' })
    await settle()
    const fetched = seen.diffs.slice(after).flatMap(one => one.paths ?? [])

    expect(fetched).not.toContain('f04.ts')
    expect(fetched).not.toContain('f05.ts')
    expect((await ui.find({ type: 'Button', key: 'file5' }))?.text).toMatch(/▸/)
    await ui.unmount()
  })

  test(`an untracked file the engine counts as empty shows its line count (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.listed[HOME] = ['a.ts', 'new.ts']
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)

    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/\+2 -0/)
    await ui.unmount()
  })

  test(`a file git reports as added shows A (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.listed[HOME] = ['added.ts', 'b.ts']
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)

    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/A added\.ts/)
    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/M b\.ts/)
    await ui.unmount()
  })

  test(`the status call reads the index without writing it (${surface})`, async ($, on) => {
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)
    await ui.unmount()

    expect(seen.statusCalls.length).toBeGreaterThan(0)
    expect(seen.statusCalls.every(call => call.env?.GIT_OPTIONAL_LOCKS === '0')).toBe(true)
    expect(
      seen.statusCalls.every(
        ({ argv }) => argv.includes('diff-index') && argv.includes('core.fsmonitor=false'),
      ),
    ).toBe(true)
  })

  test(`a deleted file still shows D when the status call fails (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.at.hasStatus = false
    seen.listed[HOME] = ['a.ts', 'gone.ts']
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)

    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/D gone\.ts/)
    await ui.unmount()
  })

  test(`a binary file says binary instead of line counts (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.listed[HOME] = ['a.ts', 'logo.png']
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)

    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/logo\.png +binary$/)
    await ui.unmount()
  })

  test(`a deleted file shows D and a file with only removals shows M (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.listed[HOME] = ['a.ts', 'gone-empty.ts', 'gone.ts', 'locked.ts', 'trim.ts']
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)

    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/ D gone-empty\.ts/)
    expect((await ui.find({ type: 'Button', key: 'file2' }))?.text).toMatch(/ D gone\.ts/)
    expect((await ui.find({ type: 'Button', key: 'file3' }))?.text).toMatch(/ M locked\.ts/)
    expect((await ui.find({ type: 'Button', key: 'file4' }))?.text).toMatch(/ M trim\.ts/)
    await ui.unmount()
  })

  test(`a worktree this session has not edited stays out of the dropdown (${surface})`, async ($, on) => {
    engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)

    expect(await ui.find({ type: 'Button', key: 'copy' })).toBeUndefined()
    await ui.unmount()
  })

  test(`an edit in another worktree switches the pane to it (${surface})`, async ($, on) => {
    engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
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

    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/x\.ts/)
    expect(await ui.find({ type: 'Button', key: 'copy' })).toBeDefined()
    await ui.unmount()
  })

  type Kit = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[0]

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

  test(`pressing the branch opens the worktree list and pressing it again closes it (${surface})`, async ($, on) => {
    engine(on)
    await inOther($)
    let ui = await redrawn($)

    expect(await ui.find({ type: 'Button', key: 'copy1' })).toBeUndefined()
    await ui.press({ key: 'copy' })
    await ui.unmount()
    ui = await redrawn($)
    expect((await ui.find({ type: 'Button', key: 'copy0' }))?.text).toMatch(/main/)
    expect((await ui.find({ type: 'Button', key: 'copy1' }))?.text).toMatch(/feat\/x/)
    await ui.press({ key: 'copy' })
    await ui.unmount()
    ui = await redrawn($)
    expect(await ui.find({ type: 'Button', key: 'copy1' })).toBeUndefined()
    await ui.unmount()
  })

  test(`picking a worktree in the list shows its files and closes the list (${surface})`, async ($, on) => {
    engine(on)
    await inOther($)
    let ui = await redrawn($)
    await ui.press({ key: 'copy' })
    await ui.unmount()
    ui = await redrawn($)
    await ui.press({ key: 'copy0' })
    await ui.unmount()
    ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/a\.ts/)
    expect(await ui.find({ type: 'Button', key: 'copy0' })).toBeUndefined()
    await ui.unmount()
  })

  test(`pressing a file closes an open worktree list (${surface})`, async ($, on) => {
    engine(on)
    await inOther($)
    let ui = await redrawn($)
    await ui.press({ key: 'copy' })
    await ui.unmount()
    ui = await redrawn($)
    await ui.press({ key: 'file0' })
    await ui.unmount()
    ui = await redrawn($)

    expect(await ui.find({ type: 'Button', key: 'copy0' })).toBeUndefined()
    await ui.unmount()
  })

  test(`a worktree the engine will not diff is read with git (${surface})`, async ($, on) => {
    const seen = engine(on, true)
    await inOther($)
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/x\.ts/)
    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/A y\.ts +\+2 -0/)
    expect((await ui.find({ type: 'Button', key: 'file2' }))?.text).toMatch(/A z\.bin +\+0 -0/)
    expect(await ui.find({ text: /from git/ })).toBeDefined()
    expect(seen.gits.some(argv => argv.includes('diff-index'))).toBe(true)
    expect(seen.gits.some(argv => argv.includes('diff'))).toBe(false)
    await ui.unmount()
  })

  test(`show_code refuses a link and shows a plain file (${surface})`, async ($, on) => {
    engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const said: unknown[] = []
    for (const name of ['link.ts', 'a.ts'])
      said.push(
        await $.tool.call({ tool: 'mcp__changes__show_code', path: `${HOME}/${name}`, line: 1 }),
      )

    expect(JSON.stringify(said)).toMatch(/Could not read .*link\.ts.*Shown in the Changes pane/)
  })

  for (const [what, wanted] of [
    ['a newer snippet', /b\.ts:2/],
    ['a newer file', /b\.ts +\+1 -0/],
    ['another worktree', /x\.ts +\+1 -0/],
  ] as const)
    test(`a slow snippet does not replace ${what} (${surface})`, async ($, on) => {
      const seen = engine(on)
      await $.session.start({ cwd: HOME, surface, isInteractive: true })
      await settle()
      const ui = await $.ui.mount(pane)
      let release = () => {}
      seen.slow.set(
        `${HOME}/a.ts`,
        new Promise<void>(done => {
          release = done
        }),
      )
      const showCode = (path: string, line: number) =>
        $.tool.call({ tool: 'mcp__changes__show_code', path, line })
      const late = showCode('a.ts', 1)
      await settle()
      if (what === 'a newer snippet') await showCode('b.ts', 2)
      else if (what === 'a newer file') await ui.press({ key: 'file1' })
      await ui.unmount()
      if (what === 'another worktree') await editOther($)
      await settle()
      release()
      const said = await late
      const after = await redrawn($)

      expect((await after.find({ type: 'Button', key: 'code' }))?.text).toMatch(wanted)
      expect(JSON.stringify(said)).not.toMatch(/Shown in the Changes pane/)
      await after.unmount()
    })

  test(`a worktree picked while another loads never shows the other's files (${surface})`, async ($, on) => {
    const seen = engine(on)
    await inOther($)
    const releases: Record<string, () => void> = {}
    for (const root of [HOME, OTHER])
      seen.slow.set(
        `diff:${root}`,
        new Promise<void>(done => {
          releases[root] = done
        }),
      )
    const rest = async () => {
      for (let turn = 0; turn < 20; turn += 1) await settle()
    }
    const pick = async (key: string) => {
      let ui = await $.ui.mount(pane)
      await ui.press({ key: 'copy' })
      await ui.unmount()
      await rest()
      ui = await $.ui.mount(pane)
      const pressed = ui.press({ key })
      await rest()
      await ui.unmount()

      return () => pressed
    }
    const files = async () => {
      await rest()
      const ui = await $.ui.mount(pane)
      const rows: string[] = []
      for (const key of ['file0', 'file1', 'code'])
        rows.push((await ui.find({ type: 'Button', key }))?.text ?? '')
      await ui.unmount()

      return rows.join('|')
    }
    const first = await pick('copy0')
    const second = await pick('copy1')
    expect(seen.diffs.length).toBeGreaterThan(0)
    releases[HOME]?.()
    expect(await files()).not.toMatch(/[abc]\.ts/)
    releases[OTHER]?.()
    await first()
    await second()
    const shown = await files()

    expect(shown).toMatch(/x\.ts.*\|\|x\.ts/)
    expect(seen.diffs.at(-1)?.path).toBe(OTHER)
  })

  test(`a refused worktree that sets git filters is not read with git (${surface})`, async ($, on) => {
    engine(on, true, true)
    await inOther($)
    const ui = await redrawn($)

    expect(await ui.find({ text: /git filters/ })).toBeDefined()
    expect(await ui.find({ text: /from git/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`a removed worktree hands the pane back to the session folder (${surface})`, async ($, on) => {
    const seen = engine(on)
    await inOther($)
    seen.gone.add(OTHER)
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/a\.ts/)
    expect(await ui.find({ type: 'Button', key: 'copy' })).toBeUndefined()
    await ui.unmount()
  })

  test(`a branch switched by a command the plugin does not know shows at the next refresh (${surface})`, async ($, on) => {
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    seen.branches[HOME] = 'feat/new'
    await $.tool.call({ tool: 'Bash', command: 'make ship' })
    const ui = await redrawn($)

    expect(await ui.find({ text: /feat\/new/ })).toBeDefined()
    await ui.unmount()
  })

  test(`the pane follows the session into another worktree (${surface})`, async ($, on) => {
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    await $.tool.call({ tool: 'Edit', file_path: `${HOME}/a.ts`, old_string: 'a', new_string: 'b' })
    await settle()
    seen.at.cwd = OTHER
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/x\.ts/)
    await ui.unmount()
  })

  test(`a commit made outside Claude refreshes the open pane (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await clock.advance(5000)
    const before = seen.diffs.length
    await clock.advance(5000)
    expect(seen.diffs.length).toBe(before)
    seen.heads[HOME] = 'bbb\nmain\n'
    await clock.advance(5000)

    expect(seen.diffs.length).toBeGreaterThan(before)
  })

  test(`a new session restarts the outside check instead of adding a second one (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await clock.advance(5000)
    const before = seen.revs.length
    await clock.advance(5000)

    expect(seen.revs.length - before).toBe(1)
  })

  test(`state an earlier version stored is declined (${surface})`, async ($, on) => {
    engine(on)
    on('state.get', () => ({
      value: { value: { selected: 'old.ts', note: 'stale' }, version: 1 },
    }))
    const ui = await $.ui.mount(pane)

    expect(await ui.find({ type: 'Text', text: /stale/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`a wheel tick over the list scrolls the list, not the diff (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.listed[HOME] = Array.from({ length: 20 }, (_, index) => `f${index}.ts`)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await $.ui.mount(pane)
    await $.ui.scroll({
      component: 'Pane',
      requestId: 'changes',
      offset: 3,
      by: 3,
      bodyRows: 30,
      contentRows: 60,
      origin: { kind: 'person' },
      pointer: { column: 4, row: 8 },
    })
    await settle()

    expect(await ui.find({ type: 'Button', key: 'file0' })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'file3' })).toBeDefined()
    await ui.unmount()
  })

  test(
    `another plugin filters the list, badges files and adds an action (${surface})`,
    {
      plugins: [
        {
          name: 'extender',
          register(on) {
            on('changes.list', async (_, e, next) =>
              next({
                ...e,
                files: e.files
                  .filter(one => one.path !== 'b.ts')
                  .map(one => ({ ...one, badge: 'ok' })),
              }),
            )
            on('changes.actions', async (_, e, next) => {
              const beneath = await next(e)

              return 'value' in beneath && beneath.value
                ? { value: [...beneath.value, { id: 'tests', label: 'Run tests' }] }
                : beneath
            })
            on('changes.act', async ($, e, next) => {
              if (e.id !== 'tests') return next(e)
              await $.ui.toast(`acted ${e.id} on ${e.selected}`)

              return { value: { isHandled: true } }
            })
          },
        },
      ],
    },
    async ($, on) => {
      engine(on)
      const toasts: string[] = []
      on('ui.toast', (_, e) => {
        toasts.push(e.text)

        return { value: undefined }
      })
      await $.session.start({ cwd: HOME, surface, isInteractive: true })
      await settle()
      let ui = await $.ui.mount(pane)
      for (let turn = 0; turn < 20; turn += 1) {
        if (await ui.find({ type: 'Button', key: 'act:tests' })) break
        await ui.unmount()
        await settle()
        ui = await $.ui.mount(pane)
      }

      expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/c\.ts.*ok/)
      expect(await ui.find({ type: 'Button', key: 'file2' })).toBeUndefined()
      await ui.press({ key: 'act:tests' })
      expect(toasts).toEqual(['acted tests on a.ts'])
      await ui.unmount()
    },
  )
}
