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
 *  `loaded` maps the latest run's overlay ids to their outputs; an output that failed keeps its earlier overlay. */
export function supersededRunOverlays(
  runs: Record<string, OverlayRun>,
  source: string,
  loaded: ReadonlyMap<string, string>,
): string[] {
  const reloaded = new Set(loaded.values())
  return Object.keys(runs).filter(
    (id) =>
      runs[id].source === source &&
      !loaded.has(id) &&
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
