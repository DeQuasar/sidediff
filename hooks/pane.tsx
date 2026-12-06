import { atom, read } from 'claude-code'
import type { Register } from 'claude-code'

import type { ChangesFile } from '../types'
import { COPY, EDGE_BOTTOM, EDGE_TOP, hasCopyList, pickCopy, take, toggleCopies } from './keys'
import { show, showSnippet } from './patches'
import { fpsLine, frame, verbose } from './perf'
import { search } from './search'
import { sliceCode, sliceDiff, windowOf } from './slice'
import type { Pick } from './slice'
import { CODE, HUNK, INITIAL, MATCH_ROWS, PANE, settings, visible, windowTop } from './store'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], {
  shape: 'files-2',
})
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, {
  shape: 'view-5',
})

export const list = { from: 0, to: 0, total: 0 }

export function drawPane(on: Parameters<Register>[0]): void {
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Code, Link } = $.ui.resolve(e)
    const began = Date.now()
    const isVerbose = verbose()
    const [all, v] = await Promise.all([read($, files), read($, view)])
    const columns = e.props.bodyColumns ?? 40
    const needle = v.query.toLowerCase()
    const shown = visible(all, v)
    const rows = settings.listRows
    const first = windowTop(v.listTop, -1, rows, shown.length)
    const hasHint = shown.length > 1 && !e.props.isFocused
    list.total = shown.length
    const hasEdges = settings.listEnds !== 'leave' && shown.length + v.matches.length > 0
    const hasCopies = hasCopyList(v)
    const isPicking = hasCopies && v.isCopyListOpen
    list.from =
      6 + (isPicking ? v.copies.length : 0) + (isVerbose ? 1 : 0) + (v.actions.length > 0 ? 1 : 0) + (hasHint ? 1 : 0)
    list.to = list.from + Math.min(rows, shown.length) + 2
    const { offset, bodyRows } = e.props.scroll
    const isSnippet = v.snippet !== null && !v.isFollowing
    const span: Pick = total => windowOf(offset, bodyRows, total)
    const cut =
      isSnippet && v.snippet !== null
        ? sliceCode(v.snippet.source, span)
        : sliceDiff(v.patch, span) ?? sliceCode(v.patch, span)
    const isDiff = !isSnippet && HUNK.test(cut.source.split('\n', 1)[0] ?? '')
    frame($, began, offset, cut.above)
    const added = all.reduce((sum, f) => sum + f.added, 0)
    const removed = all.reduce((sum, f) => sum + f.removed, 0)
    const pick = (path: string, key: string) => async () => {
      await take($, key)
      await show($, path, true)
    }
    const width = Math.max(20, columns - 2)
    const row = (f: ChangesFile): string => {
      const mark = f.path === v.selected ? '▸' : ' '
      const kind = f.isUntracked ? 'A' : f.isDeleted ? 'D' : 'M'
      const badge = f.badge ? `${f.badge.slice(0, 8)} ` : ''
      const counts = `${badge}+${f.added} -${f.removed}`
      const room = Math.max(4, width - counts.length - 5)
      const path =
        f.path.length > room ? `…${f.path.slice(f.path.length - room + 1)}` : f.path

      return `${mark} ${kind} ${path.padEnd(room)} ${counts}`
    }
    const current = all.find(f => f.path === v.patchPath)
    const rule = '─'.repeat(width)
    const title = (name: string, side: string): string => {
      const room = width - side.length - 1
      const cutName =
        name.length > room ? `…${name.slice(name.length - room + 1)}` : name

      return `${cutName.padEnd(room)} ${side}`
    }
    const nameOf = (copy: { path: string; branch: string; isTouched: boolean }) =>
      `${copy.branch || copy.path.slice(copy.path.lastIndexOf('/') + 1)}${copy.isTouched ? ' •' : ''}`
    const press = (id: string) => async () => {
      await $.changes.act({ id, copy: v.copy, selected: v.selected })
    }

    const header = (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          {hasCopies ? (
            <Button key={COPY} plain onPress={() => toggleCopies($)}>
              <Text bold>
                {v.branch || 'detached'} {isPicking ? '▴' : '▾'}
              </Text>
            </Button>
          ) : (
            <Text bold wrap="truncate-end">
              {v.branch || 'detached'}
            </Text>
          )}
          {v.pr && <Link href={v.pr.url} label={`PR #${v.pr.number}`} />}
        </Box>
        {isPicking &&
          v.copies.map((copy, index) => (
            <Button
              key={`${COPY}${index}`}
              plain
              dimColor={copy.path !== v.copy?.root}
              label={`${copy.path === v.copy?.root ? '▸' : ' '} ${nameOf(copy)}`}
              onPress={() => pickCopy($, copy.path)}
            />
          ))}
      </Box>
    )

    if (v.note !== null)
      return (
        <Box flexDirection="column" width={columns} paddingX={1}>
          {header}
          <Text dimColor>{v.note}</Text>
        </Box>
      )

    return (
      <Box flexDirection="column" width={columns} paddingX={1}>
        {header}
        <Box flexDirection="row" gap={1}>
          <Text dimColor>
            {needle === '' ? all.length : `${shown.length} of ${all.length}`}{' '}
            {all.length === 1 ? 'file' : 'files'} ·{' '}
            {v.base === 'head' ? 'uncommitted' : 'whole branch'}
            {v.isFollowing ? '' : ' · pinned'}
          </Text>
          {all.length > 0 && <Text color="success">+{added}</Text>}
          {all.length > 0 && <Text color="error">-{removed}</Text>}
        </Box>
        {isVerbose && (
          <Text dimColor wrap="truncate-end">
            redraw asks: {fpsLine(began)}
          </Text>
        )}
        {v.actions.length > 0 && (
          <Box flexDirection="row" gap={1}>
            {v.actions.map(action => (
              <Button
                key={`act:${action.id}`}
                label={action.label}
                hotkey={action.hotkey}
                onPress={press(action.id)}
              />
            ))}
          </Box>
        )}
        <Box borderStyle="round" borderDimColor paddingX={1} marginTop={1}>
          <Input
            key="search"
            placeholder="Search files and changes"
            value={v.query}
            onInput={value => void search($, value)}
            onSubmit={value => search($, value)}
          />
        </Box>
        {hasHint && (
          <Text dimColor wrap="truncate-end">
            click here or ctrl+x tab, then ↑↓ to move
          </Text>
        )}
        {shown.length === 0 && (
          <Text dimColor>
            {all.length === 0 ? 'No changes yet.' : 'Nothing matches.'}
          </Text>
        )}
        {hasEdges && (
          <Box height={0}>
            <Button key={EDGE_TOP} plain label=" " onPress={() => undefined} />
          </Box>
        )}
        {first > 0 && <Text dimColor>  ↑ {first} more</Text>}
        {shown.slice(first, first + rows).map((f, index) => (
          <Button
            key={`file${first + index}`}
            plain
            dimColor={f.path !== v.selected}
            label={row(f)}
            onPress={pick(f.path, `file${first + index}`)}
          />
        ))}
        {shown.length > first + rows && (
          <Text dimColor>  ↓ {shown.length - first - rows} more</Text>
        )}
        {v.matches.length > 0 && <Text dimColor>  elsewhere in the repo</Text>}
        {v.matches.slice(0, MATCH_ROWS).map((match, index) => (
          <Button
            key={`hit${index}`}
            plain
            dimColor={
              v.snippet?.path !== match.path || v.snippet.line !== match.line
            }
            label={`  ${match.path}:${match.line}  ${match.text}`.slice(0, width)}
            onPress={async () => {
              await take($, `hit${index}`)
              await showSnippet($, match)
            }}
          />
        ))}
        {v.matches.length > MATCH_ROWS && (
          <Text dimColor>  {v.matches.length - MATCH_ROWS} more matches, keep typing to narrow</Text>
        )}
        {hasEdges && (
          <Box height={0}>
            <Button key={EDGE_BOTTOM} plain label=" " onPress={() => undefined} />
          </Box>
        )}
        {(isSnippet || v.patchPath !== null) && <Text dimColor>{rule}</Text>}
        {isSnippet && v.snippet !== null && (
          <Button key={CODE} plain onPress={() => undefined}>
            <Text bold>{title(`${v.snippet.path}:${v.snippet.line}`, '')}</Text>
          </Button>
        )}
        {isSnippet && v.snippet !== null && v.snippet.note !== '' && (
          <Text dimColor>{v.snippet.note}</Text>
        )}
        {!isSnippet && v.patchPath !== null && (
          <Button key={CODE} plain onPress={() => undefined}>
            <Text bold>
              {title(
                v.patchPath,
                current ? `+${current.added} -${current.removed}` : '',
              )}
            </Text>
          </Button>
        )}
        {(isSnippet || v.patchPath !== null) && (
          <Box flexDirection="column" overflowY="scroll">
            {cut.above > 0 && <Box height={cut.above} />}
            {!isSnippet && v.patch === '' ? (
              <Text dimColor>No text diff for this file.</Text>
            ) : (
              <Code
                source={cut.source}
                format={isDiff ? 'diff' : 'source'}
                path={(isSnippet ? v.snippet?.path : v.patchPath) ?? undefined}
                startLine={isSnippet ? (v.snippet?.startLine ?? 1) + cut.above : undefined}
                wrap="truncate-end"
              />
            )}
            {cut.below > 0 && <Box height={cut.below} />}
            {cut.below === 0 && cut.tail !== '' && (
              <Text dimColor>{cut.tail}</Text>
            )}
          </Box>
        )}
      </Box>
    )
  })
}
