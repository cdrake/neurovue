import { expect, test } from 'bun:test'
import { DRAG_MODE } from '@niivue/niivue'
import { primaryDragMode2D } from './panZoom2D'

test('a zoom wheel pans; zoomed, a drag pans; at fit, a drag moves the crosshair', () => {
  expect(primaryDragMode2D(1, true)).toBe(DRAG_MODE.pan)
  expect(primaryDragMode2D(2.5, false)).toBe(DRAG_MODE.crosshairPan)
  expect(primaryDragMode2D(0.5, false)).toBe(DRAG_MODE.crosshairPan)
  expect(primaryDragMode2D(1, false)).toBe(DRAG_MODE.crosshair)
})
