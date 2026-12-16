import type { Register } from 'claude-code'
import { atom, read } from 'claude-code'

import type { ChangesView } from '../types'
import { fitCode, fitLine } from './fit'
import {
  COPY,
  EDGE_BOTTOM,
  EDGE_TOP,
  hasCopyList,
  MORE,
  pickCopy,
  pickProject,
  take,
  toggleCopies,
  toggleMore,
} from './keys'
import { fpsLine, frame, verbose } from './perf'
import type { Line } from './projects'
import { canFold, hasProjects, projectLines, projectNames } from './projects'
import { copyName, countsOf, fileRow, projectRow, titleLine } from './rows'
import { search } from './search'
import { show, showSnippet } from './show'
import type { Pick } from './slice'
import { sliceCode, sliceDiff, windowOf } from './slice'
import {
  CODE,
  FILES_SHAPE,
  HUNK,
  INITIAL,
  listRows,
  MATCH_ROWS,
  PANE,
  plain,
  setRoom,
  settings,
  VIEW_SHAPE,
  visible,
  windowTop,
} from './store'
import { totalsOf } from './tallies'

const files = atom({ plugin: 'changes', key: 'files' } as const, [], FILES_SHAPE)
const view = atom({ plugin: 'changes', key: 'view' } as const, INITIAL, VIEW_SHAPE)

export const list = { from: 0, to: 0, total: 0 }

function rowsBeside(
  v: ChangesView,
  lines: ReturnType<typeof projectLines>,
  hasHint: boolean,
  isVerbose: boolean,
): number {
  const optional = [hasHint, isVerbose, v.actions.length > 0, lines.open, canFold(v)]
  const hits = Math.min(v.matches.length, MATCH_ROWS + 1)

  return (
    5 +
    optional.filter(Boolean).length +
    lines.before.length +
    lines.after.length +
    (hits > 0 ? hits + 1 : 0)
  )
}

export function drawPane(on: Parameters<Register>[0]): void {
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Code } = $.ui.resolve(e)
    const began = Date.now()
    const isVerbose = verbose()
    const [all, v] = await Promise.all([read($, files), read($, view)])
    const columns = e.props.bodyColumns ?? 40
    const needle = v.query.toLowerCase()
    const shown = visible(all, v)
    const hasHint = shown.length > 1 && !e.props.isFocused
    list.total = shown.length
    const lines = hasProjects(v) ? projectLines(v) : undefined
    const { offset, bodyRows } = e.props.scroll
    const free = lines ? bodyRows - rowsBeside(v, lines, hasHint, isVerbose) : Infinity
    setRoom(shown.length > free ? free - 2 : free)
    const rows = listRows()
    const first = windowTop(v.listTop, -1, rows, shown.length)
    const hasEdges =
      settings.listEnds !== 'leave' && (lines !== undefined || shown.length + v.matches.length > 0)
    const hasCopies = hasCopyList(v)
    const isPicking = hasCopies && v.isCopyListOpen
    list.from =
      (lines ? 5 : 6) +
      (isPicking ? v.copies.length : 0) +
      (isVerbose ? 1 : 0) +
      (v.actions.length > 0 ? 1 : 0) +
      (hasHint ? 1 : 0)
    list.to = list.from + Math.min(rows, shown.length) + 2
    if (lines) list.to += lines.before.length + 1
    const isSnippet = v.snippet !== null && !v.isFollowing
    const current = all.find(f => f.path === v.patchPath)
    const hasPatch =
      v.patchPath !== null && (needle === '' || shown.some(f => f.path === v.patchPath))
    const patch = current?.isBinary ? '' : v.patch
    const span: Pick = total => windowOf(offset, bodyRows, total)
    const cut =
      isSnippet && v.snippet !== null
        ? sliceCode(v.snippet.source, span)
        : (sliceDiff(patch, span) ?? sliceCode(patch, span))
    const isDiff = !isSnippet && HUNK.test(cut.source.split('\n', 1)[0] ?? '')
    const startLine = isSnippet ? (v.snippet?.startLine ?? 1) + cut.above : undefined
    frame($, began, offset, cut.above)
    const { added, removed } = totalsOf(all)
    const pick = (path: string, key: string) => async () => {
      await take($, key)
      await show($, path, true)
    }
    const width = Math.max(20, columns - 2)
    const rule = '─'.repeat(width)
    const press = (id: string) => async () => {
      await $.changes.act({ id, copy: v.copy, selected: v.selected })
    }

    const names = projectNames(v.copies)
    const projectLine = ({ row, index }: Line) => {
      const isOpen = row.path === v.copy?.root
      const branch = (isOpen ? v.branch : row.branch) || 'detached'

      return (
        <Button
          key={`project${index}`}
          plain
          dimColor={!isOpen}
          label={projectRow(
            isOpen ? '▾' : '›',
            `${names.get(row.path)} · ${branch}`,
            isOpen ? (v.note === null ? totalsOf(all) : undefined) : row.totals,
            width,
          )}
          onPress={() => pickProject($, row.path, `project${index}`)}
        />
      )
    }
    const above = lines && [...lines.before, ...(lines.open ? [lines.open] : [])].map(projectLine)
    const below = lines && (
      <Box flexDirection='column'>
        {lines.after.map(projectLine)}
        {canFold(v) && (
          <Button
            key={MORE}
            plain
            dimColor
            label={v.isCopyListOpen ? '  show fewer' : `  +${lines.hidden} more`}
            onPress={() => toggleMore($)}
          />
        )}
      </Box>
    )
    const scope = `${v.base === 'head' ? 'uncommitted' : 'whole branch'}${v.isFollowing && !(lines && v.isCopyPinned) ? '' : ' · pinned'}`

    const header = lines ? (
      <Text dimColor wrap='truncate-end'>
        {new Set(names.values()).size} projects{v.note === null ? ` · ${scope}` : ''}
      </Text>
    ) : (
      <Box flexDirection='column'>
        <Box flexDirection='row' justifyContent='space-between'>
          {hasCopies ? (
            <Button key={COPY} plain onPress={() => toggleCopies($)}>
              <Text bold>
                {v.branch || 'detached'} {isPicking ? '▴' : '▾'}
              </Text>
            </Button>
          ) : (
            <Text bold wrap='truncate-end'>
              {v.branch || 'detached'}
            </Text>
          )}
        </Box>
        {isPicking &&
          v.copies.map((copy, index) => (
            <Button
              key={`${COPY}${index}`}
              plain
              dimColor={copy.path !== v.copy?.root}
              label={`${copy.path === v.copy?.root ? '▸' : ' '} ${copyName(copy)}`}
              onPress={() => pickCopy($, copy.path)}
            />
          ))}
      </Box>
    )

    if (v.note !== null)
      return (
        <Box flexDirection='column' width={columns} paddingX={1}>
          {header}
          {above}
          <Text dimColor>{plain(v.note)}</Text>
          {below}
        </Box>
      )

    return (
      <Box flexDirection='column' width={columns} paddingX={1}>
        {header}
        {!lines && (
          <Box flexDirection='row' gap={1}>
            <Text dimColor>
              {needle === '' ? all.length : `${shown.length} of ${all.length}`}{' '}
              {all.length === 1 ? 'file' : 'files'} · {scope}
            </Text>
            {all.length > 0 && <Text color='success'>+{added}</Text>}
            {all.length > 0 && <Text color='error'>-{removed}</Text>}
          </Box>
        )}
        {isVerbose && (
          <Text dimColor wrap='truncate-end'>
            redraw asks: {fpsLine(began)}
          </Text>
        )}
        {v.actions.length > 0 && (
          <Box flexDirection='row' gap={1}>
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
        <Box borderStyle='round' borderDimColor paddingX={1} marginTop={1} width={width}>
          <Input
            key='search'
            placeholder='Search files and changes'
            value={v.query}
            onInput={value => void search($, value)}
            onSubmit={value => search($, value)}
          />
        </Box>
        {hasHint && (
          <Text dimColor wrap='truncate-end'>
            click here or ctrl+x tab, then ↑↓ to move
          </Text>
        )}
        {hasEdges && (
          <Box height={0}>
            <Button key={EDGE_TOP} plain label=' ' onPress={() => undefined} />
          </Box>
        )}
        {above}
        {shown.length === 0 && (
          <Text dimColor>
            {lines ? '  ' : ''}
            {all.length === 0
              ? 'No changes yet.'
              : v.matches.length > 0
                ? 'No changed file matches.'
                : 'Nothing matches.'}
          </Text>
        )}
        {first > 0 && <Text dimColor> ↑ {first} more</Text>}
        {shown.slice(first, first + rows).map((f, index) => (
          <Button
            key={`file${first + index}`}
            plain
            dimColor={f.path !== v.selected}
            label={`${lines ? '  ' : ''}${fileRow(f, f.path === v.selected, lines ? width - 2 : width)}`}
            onPress={pick(f.path, `file${first + index}`)}
          />
        ))}
        {shown.length > first + rows && <Text dimColor> ↓ {shown.length - first - rows} more</Text>}
        {v.matches.length > 0 && <Text dimColor> elsewhere in the repo</Text>}
        {v.matches.slice(0, MATCH_ROWS).map((match, index) => (
          <Button
            key={`hit${index}`}
            plain
            dimColor={v.snippet?.path !== match.path || v.snippet.line !== match.line}
            label={fitLine(plain(`  ${match.path}:${match.line}  ${match.text}`), width)}
            onPress={async () => {
              await take($, `hit${index}`)
              await showSnippet($, match)
            }}
          />
        ))}
        {v.matches.length > MATCH_ROWS && (
          <Text dimColor> {v.matches.length - MATCH_ROWS} more matches, keep typing to narrow</Text>
        )}
        {below}
        {hasEdges && (
          <Box height={0}>
            <Button key={EDGE_BOTTOM} plain label=' ' onPress={() => undefined} />
          </Box>
        )}
        {(isSnippet || hasPatch) && <Text dimColor>{rule}</Text>}
        {isSnippet && v.snippet !== null && (
          <Button key={CODE} plain onPress={() => undefined}>
            <Text bold>{titleLine(`${v.snippet.path}:${v.snippet.line}`, '', width)}</Text>
          </Button>
        )}
        {isSnippet && v.snippet !== null && v.snippet.note !== '' && (
          <Text dimColor>{plain(v.snippet.note)}</Text>
        )}
        {!isSnippet && hasPatch && v.patchPath !== null && (
          <Button key={CODE} plain onPress={() => undefined}>
            <Text bold>{titleLine(v.patchPath, current ? countsOf(current) : '', width)}</Text>
          </Button>
        )}
        {(isSnippet || hasPatch) && (
          <Box flexDirection='column' overflowY='scroll'>
            {cut.above > 0 && <Box height={cut.above} />}
            {!isSnippet && patch === '' ? (
              <Text dimColor>
                {current?.isBinary
                  ? 'Not shown: the file is binary.'
                  : 'No text diff for this file.'}
              </Text>
            ) : (
              <Code
                source={fitCode(plain(cut.source), width, startLine)}
                format={isDiff ? 'diff' : 'source'}
                path={(isSnippet ? v.snippet?.path : v.patchPath) ?? undefined}
                startLine={startLine}
                wrap='truncate-end'
              />
            )}
            {cut.below > 0 && <Box height={cut.below} />}
            {cut.below === 0 && cut.tail !== '' && <Text dimColor>{cut.tail}</Text>}
          </Box>
        )}
      </Box>
    )
  })
}
