import { expect, test } from 'bun:test'
import { frameViewport, slideFrame } from './slides'

test('a saved slide view shows the same region on a screen of another shape', () => {
  // Saved on a wide Mac window, reopened on a portrait iPhone.
  const frame = slideFrame(
    { centerX: 500, centerY: 300, scale: 2 },
    { widthCss: 1200, heightCss: 800 },
  )
  expect(frame).toEqual({ center: [500, 300], extent: [600, 400] })
  const phone = frameViewport(frame, { widthCss: 390, heightCss: 800 })
  expect(phone).toEqual({ centerX: 500, centerY: 300, scale: 0.65 })
})
