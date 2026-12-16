import {
  computeAnnotationStats,
  type NVImage,
  type VectorAnnotation,
} from '@niivue/niivue'

// Closed shapes NiiVue anchors a label to. Free has no shape box, so NiiVue
// draws no label for it; Arrow has no area.
const AREA_TOOLS: ReadonlySet<string> = new Set([
  'rectangle',
  'ellipse',
  'spline',
  'bezier',
  'livewire',
])

// shortcut: a label in this form counts as automatic and follows the shape,
// even if typed; add a flag on the annotation if that ever bites.
const AREA_LABEL = /^Area: [\d.]+ mm²$/

/** Whether a shape's label is the automatic one (none, or its area). */
export function isAutoLabel(text: string | undefined): boolean {
  return !text || AREA_LABEL.test(text)
}

/** The area label for a closed shape, or null for one without an area. */
export function areaLabel(
  annotation: VectorAnnotation,
  volume: NVImage,
  isAreaGeometric = false,
): string | null {
  if (!annotation.shape || !AREA_TOOLS.has(annotation.shape.type)) return null
  const stats = computeAnnotationStats(annotation, volume, isAreaGeometric)
  return stats ? `Area: ${stats.area.toFixed(1)} mm²` : null
}

/** Annotation changes after which a shape's automatic label is refreshed. */
export const RELABEL_ACTIONS: ReadonlySet<string> = new Set([
  'draw',
  'resize',
  'erase',
  'undo',
  'redo',
])
