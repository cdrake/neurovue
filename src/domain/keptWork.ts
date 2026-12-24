// The drawings and shapes the stage keeps for each scan while another is shown.

import type { DesktopItem } from './desktop'

/** Item ids repeat across datasets; this URL names one exact file. */
export function fileKey(item: DesktopItem): string {
  return item.brickTemplate ?? item.id
}

/**
 * Adds a view's work to what the session keeps, without losing any: a scan the
 * session has work on keeps it, except `own`, the one the view puts on screen.
 * Panes on one scan can differ, so an empty one never outranks a view's work.
 */
export function mergeKept<T>(
  kept: Map<string, T>,
  incoming: Record<string, T>,
  own: string | null,
  isEmpty: (work: T) => boolean,
): void {
  for (const [key, work] of Object.entries(incoming)) {
    const session = kept.get(key)
    if (key === own || session === undefined || isEmpty(session))
      kept.set(key, work)
  }
}
