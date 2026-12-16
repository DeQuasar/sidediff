import { expect, mock, test } from 'claude-code/testing'

import { driver, engine, HOME, settle } from './engine'

for (const surface of ['terminal', 'desktop'] as const) {
  const { pane, editOther, redrawn } = driver(surface)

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

  test(`state an earlier version stored is declined (${surface})`, async ($, on) => {
    engine(on)
    on('state.get', () => ({
      value: { value: { selected: 'old.ts', note: 'stale' }, version: 1 },
    }))
    const ui = await $.ui.mount(pane)

    expect(await ui.find({ type: 'Text', text: /stale/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`a search that hides the open file hides its diff too (${surface})`, async ($, on) => {
    engine(on)
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    let ui = await $.ui.mount(pane)
    const again = async () => {
      await ui.unmount()
      ui = await redrawn($)
    }
    await ui.press({ key: 'file0' })
    await again()
    expect(await ui.find({ type: 'Button', key: 'code' })).toBeDefined()
    await ui.input({ key: 'search', text: 'zq', kind: 'change' })
    await again()
    expect(await ui.find({ type: 'Text', text: /Nothing matches/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'code' })).toBeUndefined()
    await ui.input({ key: 'search', text: '', kind: 'change' })
    await again()
    expect(await ui.find({ type: 'Button', key: 'code' })).toBeDefined()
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
