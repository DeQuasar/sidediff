import { expect, mock, test } from 'claude-code/testing'

import { driver, engine, HOME, settle } from './engine'

for (const surface of ['terminal', 'desktop'] as const) {
  const { pane, redrawn } = driver(surface)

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

  test(`a new binary file is marked binary, not counted, and leaves the pane drawn (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.listed[HOME] = ['a.ts', 'new.bin']
    seen.texts[`${HOME}/new.bin`] = '\x89PNG\r\n\x1a\n\0\0\0\rIHDR\n\n\n'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    let ui = await redrawn($)
    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/new\.bin +binary$/)
    expect(await ui.find({ text: /^\+1$/ })).toBeDefined()
    await ui.press({ key: 'file1' })
    await ui.unmount()
    ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/^▸/)
    expect(await ui.find({ text: /Not shown: the file is binary/ })).toBeDefined()
    await ui.unmount()
  })

  test(`a new binary file too large to count is known by its first bytes (${surface})`, async ($, on) => {
    const seen = engine(on)
    const path = `${HOME}/new.bin`
    seen.listed[HOME] = ['a.ts', 'new.bin']
    seen.texts[path] = '\x89PNG\0'
    seen.sizes[path] = 1_500_000
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/new\.bin +binary$/)
    expect(seen.reads.filter(one => one.path === path).every(one => one.length === 8000)).toBe(true)
    await ui.unmount()
  })

  test(`control characters in a diff are replaced, not refused (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.listed[HOME] = ['a.ts', 'b\x1b.ts']
    seen.patches['a.ts'] = '@@ -1,1 +1,2 @@\n line\n+\tred \x1b[31m and \f page'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()
    const ui = await redrawn($)

    expect((await ui.find({ type: 'Button', key: 'file0' }))?.text).toMatch(/a\.ts/)
    expect((await ui.find({ type: 'Button', key: 'file1' }))?.text).toMatch(/b�\.ts/)
    const code = await ui.find({ type: 'Code' })
    expect(String(code?.props.source)).toMatch(/\tred �\[31m and � page/)
    await ui.unmount()
  })

  test(`show_code refuses a binary file and draws control characters in a text one (${surface})`, async ($, on) => {
    const seen = engine(on)
    seen.texts[`${HOME}/logo.bin`] = 'a\0b'
    seen.texts[`${HOME}/log.txt`] = 'one\n\x1b[31mtwo\n'
    await $.session.start({ cwd: HOME, surface, isInteractive: true })
    await settle()

    const tool = 'mcp__changes__show_code'

    expect(await $.tool.run({ tool, tool_use_id: 't1', path: 'logo.bin', line: 1 })).toMatchObject({
      result: expect.stringMatching(/Could not read/),
    })
    expect(
      await $.tool.run({ tool, tool_use_id: 't1', path: 'log.txt', line: 2, note: 'bell \x07' }),
    ).toMatchObject({
      result: expect.stringMatching(/^Shown/),
    })
    const ui = await redrawn($)
    expect(await ui.find({ text: /bell �/ })).toBeDefined()
    await ui.unmount()
  })
}
