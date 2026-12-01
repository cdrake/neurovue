import { expect, test } from 'bun:test'
import {
  groupOverlaysByRun,
  type RunTag,
  supersededRunOverlays,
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

test('supersededRunOverlays drops an earlier run of the same source only', () => {
  const other = { ...tag('c'), source: 'bet:/sub-02' }
  const runs = { a1: tag('a'), a2: tag('a'), c1: other }
  // a2 is the same path the rerun loaded again (a reused run), so it stays.
  expect(
    supersededRunOverlays(runs, 'bet:/sub-01', new Set(['a2', 'b1'])),
  ).toEqual(['a1'])
})
