// The drawings and shapes the stage keeps for each scan while another is shown.

import type { DesktopItem } from './desktop'

/** Outlives the stage, so closing a dataset and opening it again keeps it. */
export interface KeptWork {
  /** getAnnotationsJSON by base volume's fileKey. */
  annotations: Map<string, string>
  /** Drawings by the same, gzipped (a mask is one byte per voxel): null when
   *  there is none, or a promise of null when it couldn't be saved. */
  drawings: Map<string, Promise<File | null> | null>
  /** Scans drawn or shaped on since a deck step last held their work. */
  changed: Set<string>
  /** The last saved view applied, so a new stage doesn't apply it again. */
  view: object | null
}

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
