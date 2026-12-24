import { COARSE_POINTER } from './stageControls'

// The scan and slide viewers' shared drawing tools.

// Brush widths in voxels; a pencil varies each with pressure and tilt.
export const DRAW_SIZES = [
  { size: 1, name: 'Fine', shortName: 'Fine' },
  { size: 3, name: 'Medium', shortName: 'Med' },
  { size: 7, name: 'Broad', shortName: 'Broad' },
] as const

export const DRAW_TOOLS = [
  { id: 'pen', label: 'Pen' },
  { id: 'fill', label: 'Fill' },
  { id: 'bucket', label: 'Bucket' },
  { id: 'wand', label: 'Wand' },
  { id: 'eraser', label: 'Erase' },
] as const
export type DrawToolId = (typeof DRAW_TOOLS)[number]['id']

// PEN_SHAPE.CIRCLE: a round brush, as a pencil makes.
export const PEN_SHAPE_CIRCLE = 1

/** How long a finger holds a shape to open its menu. */
export const LONG_PRESS_MS = 500
/** How near a press must be to a shape, in CSS px. */
export const PICK_RADIUS = COARSE_POINTER ? 22 : 10

/**
 * The brush for one point of a pencil stroke: from a third of `size` at the
 * lightest touch to twice it pressed hard, and up to twice that again with
 * the pencil laid on its side (altitude 0; upright is π/2).
 */
export function pencilBrushSize(size: number, event: PointerEvent): number {
  const pressure = event.pressure > 0 ? event.pressure : 0.5
  const altitude =
    (event as PointerEvent & { altitudeAngle?: number }).altitudeAngle ??
    Math.PI / 2
  const tilt = 1 - Math.min(1, Math.max(0, altitude / (Math.PI / 2)))
  const scaled = size * (0.35 + 1.65 * pressure) * (1 + tilt)
  return Math.max(1, Math.round(scaled))
}
