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
  const detected: string[] = []
  const gone = new Set<string>()
  const branches: Record<string, string> = {}
  const heads: Record<string, string> = {}
  const revs: string[] = []
  const at = {
    cwd: HOME,
    hasStatus: true,
    tree: null as string | null,
    others: '',
    mtime: 0,
    isFiltered: false,
  }
  const statusCalls: { argv: string[]; env?: Record<string, string> }[] = []
  const gits: string[][] = []
  const listed: Record<string, string[]> = {
    [HOME]: ['a.ts', 'b.ts', 'c.ts'],
    [OTHER]: ['x.ts'],
  }
  on('command.register', () => ({ value: { command: 'changes' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__changes__show_code' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({
    value: [{ id: 'changes', title: 'Changes', isShown: true, isFocused: true, isPlaced: true }],
  }))
  on('ui.scroll', () => ({}))
  on('ui.focus', () => ({}))
  on('ui.log', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: at.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('process.run', (_, e) => {
    const said = (stdout: string, exitCode = 0) => ({
      value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    })
    if (e.argv[0] === 'git') gits.push([...e.argv])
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
    if (e.argv[0] === 'git' && e.argv.includes('config') && at.isFiltered)
      return said('filter.x.clean sh\n')
    if (e.argv[0] === 'git' && e.init?.cwd === HOME && e.argv.includes('diff-files'))
      return at.tree === null ? said('', 1) : said(at.tree)
    if (e.argv[0] === 'git' && e.init?.cwd === HOME && e.argv.includes('--cached')) return said('')
    if (e.argv[0] === 'git' && e.init?.cwd === HOME && e.argv.includes('--others'))
      return at.tree === null ? said('', 1) : said(at.others)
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
        mtimeMs: at.mtime,
        isLink: /\/link/.test(e.path),
      },
    }
  })
  on('fs.read', () => ({ value: 'a\nb\n' }))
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
  on('vcs.diff', (_, e) => {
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

  return { diffs, detected, listed, gone, branches, heads, revs, at, statusCalls, gits }
}

const settle = async () => {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve()
}

for (const surface of ['terminal', 'desktop'] as const) {
  const pane = { ...PANE, surface }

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

  test(`a file edited outside Claude refreshes the open pane without a git scan (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.at.tree = 'M\0a.ts\0'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await clock.advance(5000)
    await clock.advance(5000)
    const before = seen.diffs.length
    const statuses = seen.gits.filter(argv => argv.includes('diff-files')).length
    seen.at.mtime = Date.now() + 1_000_000
    await clock.advance(5000)

    expect(seen.diffs.length).toBeGreaterThan(before)
    expect(seen.gits.filter(argv => argv.includes('diff-files')).length).toBe(statuses + 1)
  })

  test(`a file created outside Claude shows by the next git scan (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.at.tree = 'M\0a.ts\0'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await clock.advance(5000)
    const before = seen.diffs.length
    seen.at.mtime = Date.now() + 1_000_000
    seen.at.tree = 'M\0a.ts\0'
    seen.at.others = 'new.ts\0'
    for (let tick = 0; tick < 3; tick += 1) await clock.advance(5000)

    expect(seen.diffs.length).toBeGreaterThan(before)
  })

  test(`the git scan runs on every third check while nothing changes (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.at.tree = 'M\0a.ts\0'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await clock.advance(5000)
    const statuses = seen.gits.filter(argv => argv.includes('diff-files')).length
    const before = seen.diffs.length
    for (let tick = 0; tick < 6; tick += 1) await clock.advance(5000)

    expect(seen.gits.filter(argv => argv.includes('diff-files')).length - statuses).toBe(2)
    expect(seen.diffs.length).toBe(before)
  })

  test(`a failing git scan is still only tried on every third check (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await clock.advance(5000)
    const statuses = seen.gits.filter(argv => argv.includes('diff-files')).length
    for (let tick = 0; tick < 6; tick += 1) await clock.advance(5000)

    expect(seen.gits.filter(argv => argv.includes('diff-files')).length - statuses).toBe(2)
  })

  test(`outside edits on every check refresh at most four times, then once per third check (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.at.tree = 'M\0a.ts\0'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await clock.advance(5000)
    const listings = () => seen.diffs.filter(d => d.isStatOnly === true).length
    const before = listings()
    for (let tick = 0; tick < 12; tick += 1) {
      seen.at.mtime = Date.now() + 1_000_000 + tick
      await clock.advance(5000)
    }
    const during = listings() - before
    expect(during).toBeGreaterThanOrEqual(4)
    expect(during).toBeLessThanOrEqual(8)
    for (let tick = 0; tick < 3; tick += 1) await clock.advance(5000)
    const owed = listings() - before - during
    for (let tick = 0; tick < 6; tick += 1) await clock.advance(5000)

    expect(owed).toBe(1)
    expect(listings() - before - during).toBe(1)
  })

  test(`an edit Claude made is not refreshed a second time by the check (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.at.tree = 'M\0a.ts\0'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await clock.advance(5000)
    seen.at.mtime = Date.now() - 1
    await $.tool.call({ tool: 'Edit', file_path: `${HOME}/a.ts`, old_string: 'a', new_string: 'b' })
    await clock.settle()
    const before = seen.diffs.length
    for (let tick = 0; tick < 3; tick += 1) await clock.advance(5000)

    expect(seen.diffs.length).toBe(before)
  })

  test(`a git filter added later stops the git scans (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.at.tree = 'M\0a.ts\0'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await clock.advance(5000)
    seen.at.isFiltered = true
    for (let tick = 0; tick < 12; tick += 1) await clock.advance(5000)
    const statuses = seen.gits.filter(argv => argv.includes('diff-files')).length
    for (let tick = 0; tick < 6; tick += 1) await clock.advance(5000)

    expect(seen.gits.filter(argv => argv.includes('diff-files')).length).toBe(statuses)
  })

  test(`a checkout with git filters is not scanned by the check (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.at.isFiltered = true
    seen.at.tree = 'M\0a.ts\0'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    await clock.advance(5000)
    await clock.advance(5000)

    expect(seen.gits.some(argv => argv.includes('diff-files'))).toBe(false)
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
