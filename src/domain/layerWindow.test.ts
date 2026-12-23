import { expect, test } from 'bun:test'
import { showAllWindow, thresholdMax } from './layerWindow'

test('show all keeps zero neutral on a diverging map and hides nothing on others', () => {
  const signed = { robustMin: -3.5, robustMax: 3.3, globalMin: -6 }
  expect(showAllWindow(signed, true)).toEqual({ min: 0, max: 3.5 })
  expect(showAllWindow(signed, false)).toEqual({ min: -6, max: 3.3 })
})

test('a threshold above the automatic max reaches the data peak, a typed Max stays', () => {
  const stats = { robustMax: 3.33, dataMax: 6 }
  expect(thresholdMax(2, 3.33, stats)).toBe(3.33)
  expect(thresholdMax(4, 3.33, stats)).toBe(6)
  expect(thresholdMax(4, 3, stats)).toBe(3)
})
