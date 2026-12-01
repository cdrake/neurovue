import { expect, test } from 'bun:test'
import { DRAG_MODE } from '@niivue/niivue'
import { primaryDragMode2D, TIP_SHOWS, tipShowsAfter } from './panZoom2D'

test('a zoom wheel pans; zoomed, a drag pans; at fit, a drag moves the crosshair', () => {
  expect(primaryDragMode2D(1, true)).toBe(DRAG_MODE.pan)
  expect(primaryDragMode2D(2.5, false)).toBe(DRAG_MODE.crosshairPan)
  expect(primaryDragMode2D(0.5, false)).toBe(DRAG_MODE.crosshairPan)
  expect(primaryDragMode2D(1, false)).toBe(DRAG_MODE.crosshair)
})

test('a tip shows on each cue until it retires; using its control retires it', () => {
  expect(tipShowsAfter(0, false)).toBe(1)
  expect(tipShowsAfter(TIP_SHOWS - 1, false)).toBe(TIP_SHOWS)
  expect(tipShowsAfter(TIP_SHOWS, false)).toBe(TIP_SHOWS)
  expect(tipShowsAfter(1, true)).toBe(TIP_SHOWS)
})
