import { expect, test } from 'bun:test'
import { layoutTier, panelsForTierChange } from './layoutTier'

test('tiers match the CSS breakpoints', () => {
  expect(layoutTier(700, 900, false)).toBe('compact')
  expect(layoutTier(701, 900, false)).toBe('medium')
  expect(layoutTier(1099, 900, false)).toBe('medium')
  expect(layoutTier(1100, 900, false)).toBe('expanded')
  // iPhone landscape is compact; a short Mac window is not.
  expect(layoutTier(844, 390, true)).toBe('compact')
  expect(layoutTier(1200, 640, false)).toBe('expanded')
  expect(layoutTier(820, 1180, true)).toBe('medium')
})

test('leaving the drawers reopens the panels; growing keeps the user choice', () => {
  expect(panelsForTierChange('compact', 'expanded')).toEqual({
    fileList: false,
    controls: false,
  })
  expect(panelsForTierChange('expanded', 'medium')).toEqual({ fileList: true })
  expect(panelsForTierChange('medium', 'expanded')).toEqual({})
})
