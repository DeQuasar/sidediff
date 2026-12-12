import { expect, mock, test } from 'claude-code/testing'

import { API, driver, engine, HOME, OTHER, settle } from './engine'

const settled = async () => {
  for (let turn = 0; turn < 10; turn += 1) await settle()
}

for (const surface of ['terminal', 'desktop'] as const) {
  const { redrawn, edit } = driver(surface)

  test(`an edit in a second project opens it and folds the first (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.branches[API] = 'main'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settled()
    await edit($, `${API}/auth.ts`)
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'project0' }))?.text).toMatch(
      /^› repo · main +3 files \+3 -0/,
    )
    expect((await ui.find({ type: 'Button', key: 'project1' }))?.text).toMatch(
      /^▾ api · main +2 files \+2 -0/,
    )
    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/auth\.ts/)
    expect(await ui.find({ text: /2 projects · uncommitted$/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'copy' })).toBeUndefined()
    await ui.unmount()
  })

  test(`pressing a folded project opens it and keeps it open through edits elsewhere (${surface})`, async ($, on) => {
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settled()
    await edit($, `${API}/auth.ts`)
    let ui = await redrawn($)
    await ui.press({ key: 'project0' })
    await settled()
    await ui.unmount()
    seen.listed[API] = ['auth.ts', 'login.ts', 'new.ts']
    await edit($, `${API}/new.ts`)
    ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'project0' }))?.text).toMatch(/^▾ repo/)
    expect((await ui.find({ type: 'Button', key: 'project1' }))?.text).toMatch(/^› api .*3 files/)
    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/a\.ts/)
    expect(await ui.find({ text: /pinned/ })).toBeDefined()
    await ui.unmount()
  })

  test(`a worktree of a listed project gets its own line (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.branches[OTHER] = 'feat/x'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settled()
    await edit($, `${API}/auth.ts`)
    await edit($, `${OTHER}/x.ts`)
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'project0' }))?.text).toMatch(/^› repo · main/)
    expect((await ui.find({ type: 'Button', key: 'project1' }))?.text).toMatch(/^▾ repo · feat\/x/)
    expect((await ui.find({ type: 'Button', key: 'project2' }))?.text).toMatch(/^› api · main/)
    expect(await ui.find({ text: /2 projects/ })).toBeDefined()
    await ui.unmount()
  })

  test(`a session outside any repository follows the first project edited (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.at.cwd = '/work'
    await $.session.start({ cwd: '/work', surface, isInteractive: true })
    await settled()
    await edit($, `${API}/auth.ts`)
    let ui = await redrawn($)
    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/auth\.ts/)
    expect(await ui.find({ type: 'Button', key: 'project0' })).toBeUndefined()
    await ui.unmount()
    seen.listed['/work/web'] = ['page.ts']
    await edit($, '/work/web/page.ts')
    ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'project0' }))?.text).toMatch(/^› api/)
    expect((await ui.find({ type: 'Button', key: 'project1' }))?.text).toMatch(/^▾ web/)
    await ui.unmount()
  })

  test(`a deleted project leaves the list (${surface})`, async ($, on) => {
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settled()
    await edit($, `${API}/auth.ts`)
    seen.gone.add(API)
    await $.tool.call({ tool: 'Bash', command: 'rm -rf api' })
    await settled()
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/a\.ts/)
    expect(await ui.find({ type: 'Button', key: 'project1' })).toBeUndefined()
    await ui.unmount()
  })

  test(`a project that cannot be diffed still lists the others (${surface})`, async ($, on) => {
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settled()
    seen.broken.add(API)
    await edit($, `${API}/auth.ts`)
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'project0' }))?.text).toMatch(/^› repo/)
    expect(await ui.find({ text: /broken/ })).toBeDefined()
    await ui.unmount()
  })

  test(`a slow count never replaces a newer one (${surface})`, async ($, on) => {
    const seen = engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settled()
    await edit($, `${API}/auth.ts`)
    let release = () => {}
    seen.held.set(
      HOME,
      new Promise<void>(done => {
        release = done
      }),
    )
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    await settled()
    seen.held.delete(HOME)
    seen.listed[HOME] = ['a.ts']
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    await settled()
    release()
    await settled()
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'project0' }))?.text).toMatch(/1 file \+1/)
    await ui.unmount()
  })

  test(`a file changed outside Claude recounts its folded project (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const seen = engine(on)
    seen.fast.hasNode = true
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await clock.settle()
    const before = seen.fast.spawns.length
    await edit($, `${API}/auth.ts`)
    await clock.settle()
    expect(seen.fast.spawns.length).toBeGreaterThan(before)
    expect(seen.fast.paths.some(path => path.startsWith(`${HOME}/`))).toBe(true)
    expect(seen.fast.paths.some(path => path.startsWith(`${API}/`))).toBe(true)

    seen.listed[HOME] = ['a.ts']
    await $.classic.FileChanged({ file_path: `${HOME}/b.ts`, event: 'change' })
    await clock.advance(1000)
    await clock.settle()
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'project0' }))?.text).toMatch(/^› repo .*1 file/)
    expect((await ui.find({ type: 'Button', key: 'project1' }))?.text).toMatch(/^▾ api/)
    await ui.unmount()
  })

  test(`past five lines the least recently edited fold away (${surface})`, async ($, on) => {
    engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settled()
    for (const name of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) await edit($, `/work/${name}/f.ts`)
    let ui = await redrawn($)
    expect(await ui.find({ type: 'Button', key: 'project0' })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'project1' })).toBeUndefined()
    expect((await ui.find({ type: 'Button', key: 'project6' }))?.text).toMatch(/^▾ p6/)
    expect((await ui.find({ type: 'Button', key: 'more' }))?.text).toMatch(/\+2 more/)
    await ui.press({ key: 'more' })
    await ui.unmount()
    ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'project0' }))?.text).toMatch(/^› repo/)
    expect((await ui.find({ type: 'Button', key: 'more' }))?.text).toMatch(/show fewer/)
    await ui.unmount()
  })
}
