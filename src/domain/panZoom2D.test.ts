import { expect, test } from 'bun:test'
import { DRAG_MODE } from '@niivue/niivue'
import {
  primaryDragMode2D,
  ZOOM_TIP_SHOWS,
  zoomTipShowsAfter,
} from './panZoom2D'

test('a zoom wheel pans; zoomed, a drag pans; at fit, a drag moves the crosshair', () => {
  expect(primaryDragMode2D(1, true)).toBe(DRAG_MODE.pan)
  expect(primaryDragMode2D(2.5, false)).toBe(DRAG_MODE.crosshairPan)
  expect(primaryDragMode2D(0.5, false)).toBe(DRAG_MODE.crosshairPan)
  expect(primaryDragMode2D(1, false)).toBe(DRAG_MODE.crosshair)
})

test('the zoom tip shows on plain wheels until it retires; a zoom retires it', () => {
  expect(zoomTipShowsAfter(0, false)).toBe(1)
  expect(zoomTipShowsAfter(ZOOM_TIP_SHOWS - 1, false)).toBe(ZOOM_TIP_SHOWS)
  expect(zoomTipShowsAfter(ZOOM_TIP_SHOWS, false)).toBe(ZOOM_TIP_SHOWS)
  expect(zoomTipShowsAfter(1, true)).toBe(ZOOM_TIP_SHOWS)
})
