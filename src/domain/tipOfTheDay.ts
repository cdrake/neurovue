const DAY_MS = 86_400_000

/** Which of `count` tips is today's: the next one each local day. */
export function tipOfTheDayIndex(date: Date, count: number): number {
  const localDay = Math.floor(
    (date.getTime() - date.getTimezoneOffset() * 60_000) / DAY_MS,
  )
  return localDay % count
}
