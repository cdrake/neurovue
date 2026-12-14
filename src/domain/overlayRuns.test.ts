import { expect, test } from 'bun:test'
import {
  groupOverlaysByRun,
  type OverlayRun,
  type RunTag,
  supersededRunOverlays,
  tagRunOverlay,
} from './overlayRuns'

const tag = (runId: string): RunTag => ({
  runId,
  title: runId,
  startedAt: 0,
  sessionDir: '/',
  source: 'bet:/sub-01',
})
test('groupOverlaysByRun keeps order and splits untagged runs', () => {
  const a = tag('a')
  const b = tag('b')
  const items = ['u1', 'a1', 'a2', 'u2', 'b1'].map((id) => ({ id }))
  const g = groupOverlaysByRun(items, { a1: a, a2: a, b1: b })
  expect(
    g.map((x) => [x.tag?.runId ?? null, x.items.map((i) => i.id)]),
  ).toEqual([
    [null, ['u1']],
    ['a', ['a1', 'a2']],
    [null, ['u2']],
    ['b', ['b1']],
  ])
})

const run = (runId: string, ...outputs: string[]): OverlayRun => ({
  ...tag(runId),
  outputs,
})

test('supersededRunOverlays drops an earlier run of the same source only', () => {
  const other = { ...run('c', 'mask'), source: 'bet:/sub-02' }
  const runs = { a1: run('a', 'mask'), a2: run('a', 'brain'), c1: other }
  // a2 is the same path the rerun loaded again (a reused run), so it stays.
  expect(
    supersededRunOverlays(
      runs,
      'bet:/sub-01',
      new Map([
        ['a2', 'brain'],
        ['b1', 'mask'],
      ]),
    ),
  ).toEqual(['a1'])
})

test('supersededRunOverlays keeps an earlier output the rerun failed to load', () => {
  const runs = { a1: run('a', 'mask'), a2: run('a', 'brain') }
  // The rerun's mask failed to load; only its brain did.
  expect(
    supersededRunOverlays(runs, 'bet:/sub-01', new Map([['b2', 'brain']])),
  ).toEqual(['a2'])
  expect(supersededRunOverlays(runs, 'bet:/sub-01', new Map())).toEqual([])
})

test('supersededRunOverlays drops each earlier output when two outputs share a file', () => {
  const runs = { a1: run('a', 'mask'), shared: run('b', 'brain') }
  // The rerun wrote mask and brain to one path, so both loaded as one overlay.
  expect(
    supersededRunOverlays(runs, 'bet:/sub-01', [
      ['shared', 'mask'],
      ['shared', 'brain'],
    ]),
  ).toEqual(['a1'])
})

// Codex 154-r2: a file shared by two outputs was dropped when only one of
// them reloaded.
test('supersededRunOverlays keeps a shared file while one of its outputs failed to reload', () => {
  const runs = tagRunOverlay(
    tagRunOverlay({}, 'oldShared', tag('a'), 'mask'),
    'oldShared',
    tag('a'),
    'brain',
  )
  expect(runs.oldShared?.outputs).toEqual(['mask', 'brain'])
  expect(
    supersededRunOverlays(runs, 'bet:/sub-01', [['newBrain', 'brain']]),
  ).toEqual([])
})

// Codex 154-r3: a later run reusing the shared file must not forget the
// output it failed to reload.
test('a reused shared file keeps an output no later run reloaded', () => {
  let runs = tagRunOverlay({}, 'shared', tag('a'), 'mask')
  runs = tagRunOverlay(runs, 'shared', tag('a'), 'brain')
  runs = tagRunOverlay(runs, 'shared', tag('b'), 'brain')
  expect(runs.shared?.outputs).toEqual(['mask', 'brain'])
  expect(
    supersededRunOverlays(runs, 'bet:/sub-01', [['newBrain', 'brain']]),
  ).toEqual([])
})
