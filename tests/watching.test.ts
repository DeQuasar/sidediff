import { expect, mock, test } from 'claude-code/testing'

import { engine, HOME } from './engine'

for (const surface of ['terminal', 'desktop'] as const) {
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
}
