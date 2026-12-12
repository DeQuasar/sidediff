import type { EngineInterface, VcsDiffFile, VcsDiffResult } from 'claude-code'

import type { Status } from './parse'
import { COUNTED_BYTES } from './store'

export type Found = VcsDiffFile & { status?: Status }

export type Diffed =
  | { base: string; files: readonly Found[]; unknown?: undefined }
  | { unknown: string | null; base?: undefined; files?: undefined }

const READS = 16
const COUNTED_FILES = 2000
const counts = new Map<string, { size: number; mtimeMs: number; added: number }>()

async function lineCount($: EngineInterface, path: string): Promise<number | null> {
  try {
    const at = await $.fs.stat(path)
    if (at.kind !== 'file' || at.isLink || at.size > COUNTED_BYTES) return null
    const known = counts.get(path)
    if (known && known.size === at.size && known.mtimeMs === at.mtimeMs) return known.added
    const text = await $.fs.read(path)
    const added = text === '' ? 0 : text.replace(/\n$/, '').split('\n').length
    if (counts.size >= COUNTED_FILES) counts.clear()
    counts.set(path, { size: at.size, mtimeMs: at.mtimeMs, added })

    return added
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
        const added = await lineCount($, full)
        if (added !== null) files[index] = { ...file, added }
      }),
    )

  return { ...result, files }
}
