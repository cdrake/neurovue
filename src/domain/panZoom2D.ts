import { DRAG_MODE } from '@niivue/niivue'

/** pan2Dxyzmm at fit: no pan, zoom 1. */
export const FIT_2D = [0, 0, 0, 1]

/**
 * The 2D primary drag mode for the next gesture. niivue zooms 2D on the wheel
 * only in pan mode; once zoomed, a drag pans and a click still moves the crosshair.
 */
export function primaryDragMode2D(zoom: number, isZoomWheel: boolean): number {
  if (isZoomWheel) return DRAG_MODE.pan
  return zoom === 1 ? DRAG_MODE.crosshair : DRAG_MODE.crosshairPan
}

/** Times the "⌘ + scroll to zoom" tip shows before it retires. */
export const ZOOM_TIP_SHOWS = 3

/** The tip's show count after a 2D wheel: a plain wheel shows it, a zoom retires it. */
export function zoomTipShowsAfter(shows: number, isZoomWheel: boolean): number {
  if (shows >= ZOOM_TIP_SHOWS) return shows
  return isZoomWheel ? ZOOM_TIP_SHOWS : shows + 1
}
