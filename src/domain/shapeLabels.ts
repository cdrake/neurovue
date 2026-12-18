import {
  computeAnnotationStats,
  type NVImage,
  type VectorAnnotation,
} from '@niivue/niivue'

// Closed shapes NiiVue anchors a label to; Arrow has no area.
const AREA_TOOLS: ReadonlySet<string> = new Set([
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

// Imported SVG and traced mask shapes are outlines; Free (also without a shape box) is a brush
// band. shortcut: the id carries the difference, as VectorAnnotation has no
// field for it; add one upstream if ids ever need to stay plain UUIDs.
const IMPORTED_ID = 'svg-'

/** An id for a shape imported from SVG. */
export function importedShapeId(): string {
  return `${IMPORTED_ID}${crypto.randomUUID()}`
}

/** The area label for a closed shape, or null for one without an area. */
export function areaLabel(
  annotation: VectorAnnotation,
  volume: NVImage,
  isAreaGeometric = false,
): string | null {
  const area = (polygons: VectorAnnotation['polygons']) =>
    computeAnnotationStats(
      // NiiVue measures only annotations with a shape.
      {
        ...annotation,
        polygons,
        shape: { type: 'freehand', start: ORIGIN, end: ORIGIN },
      },
      volume,
      isAreaGeometric,
    )?.area
  let mm2: number | undefined
  if (annotation.shape) {
    if (!AREA_TOOLS.has(annotation.shape.type)) return null
    mm2 = computeAnnotationStats(annotation, volume, isAreaGeometric)?.area
  } else if (annotation.id.startsWith(IMPORTED_ID)) {
    mm2 = area(annotation.polygons)
  } else {
    // A closed Free loop is a ring of ink; an open stroke has no hole, and no area.
    if (!annotation.polygons.some((p) => p.holes.length > 0)) return null
    const enclosed = area(
      annotation.polygons.map(({ outer }) => ({ outer, holes: [] })),
    )
    const ink = area(annotation.polygons)
    // Enclosed minus half the ink is the stroke's centreline area (+ πr²),
    // so the label doesn't grow with the loop's perimeter.
    if (enclosed !== undefined && ink !== undefined) mm2 = enclosed - ink / 2
  }
  return mm2 === undefined ? null : `Area: ${mm2.toFixed(1)} mm²`
}

/** Annotation changes after which a shape's automatic label is refreshed. */
export const RELABEL_ACTIONS: ReadonlySet<string> = new Set([
  'draw',
  'resize',
  'erase',
  'undo',
  'redo',
  // An SVG import.
  'replace',
])
