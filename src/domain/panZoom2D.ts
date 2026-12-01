import { DRAG_MODE } from '@niivue/niivue'

/** pan2Dxyzmm at fit: no pan, zoom 1. */
export const FIT_2D = [0, 0, 0, 1]

/**
 * The 2D primary drag mode for the next gesture. With ⌘/Ctrl held, a wheel
 * zooms (niivue zooms 2D only in pan mode) and a drag pans. Otherwise, once
 * zoomed, a drag pans and a click still moves the crosshair.
 */
export function primaryDragMode2D(zoom: number, isModified: boolean): number {
  if (isModified) return DRAG_MODE.pan
  return zoom === 1 ? DRAG_MODE.crosshair : DRAG_MODE.crosshairPan
}

/** Times a 2D control tip shows before it retires. */
export const TIP_SHOWS = 3

/** A tip's show count after a cue: a cue shows it, using its control retires it. */
export function tipShowsAfter(shows: number, isUsed: boolean): number {
  if (shows >= TIP_SHOWS) return shows
  return isUsed ? TIP_SHOWS : shows + 1
}
