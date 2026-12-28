/** The range NiiVue applied to a layer, and what a threshold can move to. */
export interface ResolvedWindow {
  min: number
  max: number
  robustMax?: number
  dataMax?: number
  /** The "Show all" target. */
  showAll?: { min: number; max: number }
}

interface VolumeStats {
  robustMin?: number
  robustMax?: number
  globalMin?: number
}

/** The window that hides nothing. A diverging map mirrors its window about
 *  zero, so a negative minimum would paint zero itself as strongly negative;
 *  a one-sided map hides whatever falls below its minimum. */
export function showAllWindow(
  { robustMin, robustMax, globalMin }: VolumeStats,
  isDiverging: boolean,
): ResolvedWindow['showAll'] {
  if (robustMin === undefined || robustMax === undefined) return undefined
  if (!Number.isFinite(robustMin) || !Number.isFinite(robustMax))
    return undefined
  return isDiverging
    ? { min: 0, max: Math.max(Math.abs(robustMin), Math.abs(robustMax)) }
    : { min: globalMin ?? robustMin, max: robustMax }
}

/** The Max a typed threshold gets: a Max still at the automatic top makes way
 *  for a threshold above it, up to the data's peak. */
export function thresholdMax(
  min: number,
  max: number,
  { robustMax, dataMax }: Pick<ResolvedWindow, 'robustMax' | 'dataMax'>,
): number {
  return max === robustMax && min >= max ? (dataMax ?? max) : max
}

// A colormap selection of 'warm_cool' is the NiiVue idiom for signed/stat data:
// a warm map for positive intensities paired with a cool map for negatives, so
// the rendering diverges around zero. Everything else is a single sequential map.
export function resolveColormap(name: string): {
  colormap: string
  colormapNegative: string
} {
  return name === 'warm_cool'
    ? { colormap: 'warm', colormapNegative: 'cool' }
    : { colormap: name, colormapNegative: '' }
}
