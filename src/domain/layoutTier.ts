// compact: one full-screen viewer with drawer panels (phones, Slide Over, and
// short touch panes such as iPhone landscape). medium: the dataset panel folds
// to its rail. expanded: all three columns. Keep in step with the
// `max-width: 700px` / `(pointer: coarse) and (max-height: 500px)` media
// queries in styles.css.
export type LayoutTier = 'compact' | 'medium' | 'expanded'

const COMPACT_MAX_WIDTH = 700
// iPhone landscape is 390–440 pt tall; the shortest iPad pane is ~740.
const COMPACT_MAX_TOUCH_HEIGHT = 500
const EXPANDED_MIN_WIDTH = 1100

export function layoutTier(
  width: number,
  height: number,
  coarse: boolean,
): LayoutTier {
  if (width <= COMPACT_MAX_WIDTH) return 'compact'
  if (coarse && height <= COMPACT_MAX_TOUCH_HEIGHT) return 'compact'
  return width < EXPANDED_MIN_WIDTH ? 'medium' : 'expanded'
}

export function currentLayoutTier(): LayoutTier {
  if (typeof window === 'undefined') return 'expanded'
  // The layout viewport, as the media queries see it: iOS reports the visual
  // viewport in innerWidth, which runs wider when a narrowed window zooms out.
  const { clientWidth, clientHeight } = document.documentElement
  return layoutTier(
    clientWidth,
    clientHeight,
    window.matchMedia('(pointer: coarse)').matches,
  )
}

export interface PanelCollapse {
  fileList?: boolean
  controls?: boolean
}

/** Panel defaults when the tier changes (`previous` null at boot). A panel
 * the user opened or closed keeps its state while the tier holds. */
export function panelsForTierChange(
  previous: LayoutTier | null,
  next: LayoutTier,
): PanelCollapse {
  if (next === 'compact') return { fileList: true, controls: true }
  const fromDrawers = previous === null || previous === 'compact'
  if (next === 'medium')
    return fromDrawers
      ? { fileList: true, controls: false }
      : { fileList: true }
  return fromDrawers ? { fileList: false, controls: false } : {}
}
