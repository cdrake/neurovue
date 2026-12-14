export type RunTag = {
  runId: string
  title: string
  startedAt: number
  sessionDir: string
  /** Workflow and target; a later run with the same source replaces this run's overlays. */
  source: string
}

/** A run's tag on one of its overlays, with the run output the overlay shows. */
export type OverlayRun = RunTag & { output: string }

/** Overlay ids an earlier run with `source` left for an output the latest run loaded again.
 *  `loaded` pairs each overlay the latest run loaded with its output; an output that failed keeps
 *  its earlier overlay. Pairs, not a map: two outputs of one file share an overlay id. */
export function supersededRunOverlays(
  runs: Record<string, OverlayRun>,
  source: string,
  loaded: Iterable<readonly [id: string, output: string]>,
): string[] {
  const loadedIds = new Set<string>()
  const reloaded = new Set<string>()
  for (const [id, output] of loaded) {
    loadedIds.add(id)
    reloaded.add(output)
  }
  return Object.keys(runs).filter(
    (id) =>
      runs[id].source === source &&
      !loadedIds.has(id) &&
      reloaded.has(runs[id].output),
  )
}

/** `runs` maps item id to its run tag. Consecutive items of one run (or untagged) share a group. */
export function groupOverlaysByRun<T extends { id: string }>(
  items: T[],
  runs: Record<string, RunTag>,
): Array<{ tag: RunTag | null; items: T[] }> {
  const groups: Array<{ tag: RunTag | null; items: T[] }> = []
  for (const item of items) {
    const tag = runs[item.id] ?? null
    const last = groups[groups.length - 1]
    if (last && last.tag?.runId === tag?.runId) last.items.push(item)
    else groups.push({ tag, items: [item] })
  }
  return groups
}
