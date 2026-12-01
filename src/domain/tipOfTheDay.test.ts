import { expect, test } from 'bun:test'
import { tipOfTheDayIndex } from './tipOfTheDay'

test('the tip holds through a local day and moves on the next', () => {
  const morning = tipOfTheDayIndex(new Date(2026, 11, 1, 0, 5), 7)
  expect(tipOfTheDayIndex(new Date(2026, 11, 1, 23, 55), 7)).toBe(morning)
  expect(tipOfTheDayIndex(new Date(2026, 11, 2, 0, 5), 7)).toBe(
    (morning + 1) % 7,
  )
})
