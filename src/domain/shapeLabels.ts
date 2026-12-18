import {
  computeAnnotationStats,
  type NVImage,
  type VectorAnnotation,
} from '@niivue/niivue'

// Closed shapes NiiVue anchors a label to; Arrow has no area. Free (and an
// imported SVG shape) has no shape box.
const AREA_TOOLS: ReadonlySet<string> = new Set([
  'freehand',
  'rectangle',
  'ellipse',
  'spline',
  'bezier',
  'livewire',
])

const ORIGIN = { x: 0, y: 0 }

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
  if (!AREA_TOOLS.has(annotation.shape?.type ?? 'freehand')) return null
  // Free is a brush band, so a closed loop is a ring: measure what its outer
  // edges enclose, not the ink. NiiVue measures only annotations with a shape.
  // shortcut: an imported SVG's own holes count as area too; flag imports if
  // that ever matters.
  const measured = annotation.shape
    ? annotation
    : {
        ...annotation,
        polygons: annotation.polygons.map(({ outer }) => ({
          outer,
          holes: [],
        })),
        shape: { type: 'freehand' as const, start: ORIGIN, end: ORIGIN },
      }
  const stats = computeAnnotationStats(measured, volume, isAreaGeometric)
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
