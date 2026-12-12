import { expect, test } from 'claude-code/testing'

import { driver, engine, HOME, OTHER, settle } from './engine'

for (const surface of ['terminal', 'desktop'] as const) {
  const { pane, inOther, editOther, redrawn } = driver(surface)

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

  test(`no diff of ours looks inside submodules (${surface})`, async ($, on) => {
    const seen = engine(on, true)
    seen.listed[HOME] = ['a.ts', 'lost.ts']
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    const ui = await redrawn($)
    await ui.press({ key: 'file1' })
    await ui.unmount()
    await settle()
    await editOther($)
    const ours = seen.gits.filter(argv => argv.includes('diff-index'))

    for (const kind of ['--name-status', '--numstat', '-p', 'lost.ts'])
      expect(ours.some(argv => argv.includes(kind))).toBe(true)
    expect(ours.every(argv => argv.includes('--ignore-submodules=dirty'))).toBe(true)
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
}
