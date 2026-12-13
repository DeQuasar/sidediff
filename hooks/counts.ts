import type { EngineInterface, VcsDiffFile, VcsDiffResult } from 'claude-code'

import type { Status } from './parse'
import { COUNTED_BYTES, FIRST_BYTES, isBinary } from './store'

export type Found = VcsDiffFile & { status?: Status }

export type Diffed =
  | { base: string; files: readonly Found[]; unknown?: undefined }
  | { unknown: string | null; base?: undefined; files?: undefined }

type Count = { added: number; isBinary: boolean }

const READS = 16
const COUNTED_FILES = 2000
const counts = new Map<string, { size: number; mtimeMs: number } & Count>()

async function lineCount($: EngineInterface, path: string): Promise<Count | null> {
  try {
    const at = await $.fs.stat(path)
    if (at.kind !== 'file' || at.isLink) return null
    const known = counts.get(path)
    if (known && known.size === at.size && known.mtimeMs === at.mtimeMs)
      return { added: known.added, isBinary: known.isBinary }
    const isLarge = at.size > COUNTED_BYTES
    const text = isLarge ? await $.fs.read(path, { length: FIRST_BYTES }) : await $.fs.read(path)
    const is = isBinary(text)
    const added = is || isLarge || text === '' ? 0 : text.replace(/\n$/, '').split('\n').length
    if (counts.size >= COUNTED_FILES) counts.clear()
    counts.set(path, { size: at.size, mtimeMs: at.mtimeMs, added, isBinary: is })

    return { added, isBinary: is }
  } catch {
    return null
  }
}

async function isGone($: EngineInterface, path: string): Promise<boolean> {
  return $.fs.stat(path).then(
    () => false,
    (error: unknown) => /ENOENT/.test(String(error)),
  )
}

export async function counted(
  $: EngineInterface,
  cwd: string,
  result: VcsDiffResult,
  letters: Map<string, Status> | null,
): Promise<Diffed> {
  if (!result.files) return result
  const files: Found[] = result.files.map(file => {
    const status: Status | undefined = file.isUntracked
      ? 'A'
      : file.renamedFrom !== null
        ? 'R'
        : letters?.get(file.path)

    return status === undefined ? file : { ...file, status }
  })
  const checks = files
    .map((file, index) => ({ file, index }))
    .filter(
      ({ file }) =>
        file.added === 0 &&
        !(file.isUntracked && file.isBinary) &&
        (file.isUntracked || file.status === undefined),
    )
  for (let at = 0; at < checks.length; at += READS)
    await Promise.all(
      checks.slice(at, at + READS).map(async ({ file, index }) => {
        const full = `${cwd}/${file.path}`
        if (!file.isUntracked) {
          if (await isGone($, full)) files[index] = { ...file, status: 'D' }

          return
        }
        const count = await lineCount($, full)
        if (count !== null) files[index] = { ...file, ...count }
      }),
    )

  return { ...result, files }
}
