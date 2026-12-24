import { expect, test } from 'bun:test'
import { mergeKept } from './keptWork'

const isEmpty = (work: string) => work === ''

test('focusing a pane keeps the drawings on scans it does not show', () => {
  const kept = new Map([['mni', 'stroke']])
  mergeKept(kept, { spm: '' }, 'spm', isEmpty)
  expect(kept.get('mni')).toBe('stroke')
})

test('of two panes on one scan, the empty one never erases the drawn one', () => {
  const kept = new Map([['spm', 'drawn in pane 2']])
  mergeKept(kept, { spm: '' }, 'spm', isEmpty)
  // Pane 1 moves to another scan, then pane 2 comes back.
  mergeKept(kept, { spm: 'drawn in pane 2' }, null, isEmpty)
  expect(kept.get('spm')).toBe('drawn in pane 2')
  // The other way round: the empty pane comes back.
  mergeKept(kept, { spm: '' }, null, isEmpty)
  expect(kept.get('spm')).toBe('drawn in pane 2')
})

test('a view replaces the work on its own scan, and leaves the rest', () => {
  const kept = new Map([
    ['mni', 'session'],
    ['spm', 'session'],
  ])
  mergeKept(kept, { mni: 'step', spm: 'step', t1: 'step' }, 'mni', isEmpty)
  expect(Object.fromEntries(kept)).toEqual({
    mni: 'step',
    spm: 'session',
    t1: 'step',
  })
})
