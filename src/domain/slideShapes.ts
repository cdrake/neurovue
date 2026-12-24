import {
  isClosedSlideTool,
  type NVSlideAnnotations,
  type SlideAnnotation,
  type SlideAnnotationTool,
  slideAnnotationOutline,
} from '@niivue/niivue'
import { penColor } from './stageControls'

type Point = { x: number; y: number }

/** A shape on a slide as a bundle keeps it, in slide pixels. */
export type SlideShape = Pick<SlideAnnotation, 'tool' | 'points' | 'label'> & {
  /** Its colour, by the pen's value in DRAW_COLORS. */
  pen: number
  /** A measurement: cleared apart from the shapes. */
  isMeasure: boolean
}
export type DrawnShape = SlideAnnotation & Pick<SlideShape, 'pen' | 'isMeasure'>

// All NiiVue's, not just those on the palette, so a newer build's shapes load.
const KNOWN_TOOLS: ReadonlySet<unknown> = new Set<SlideAnnotationTool>([
  'point',
  'line',
  'arrow',
  'bidirectional',
  'rectangle',
  'ellipse',
  'circle',
  'polygon',
  'freehand',
  'freehandLine',
])

/** The usable shapes in a bundle's list; another device wrote it. */
export function parseSlideShapes(value: unknown): SlideShape[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((shape: Partial<SlideShape> | null) =>
    shape &&
    KNOWN_TOOLS.has(shape.tool) &&
    Array.isArray(shape.points) &&
    shape.points.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))
      ? [
          {
            tool: shape.tool as SlideAnnotationTool,
            points: shape.points.map(({ x, y }) => ({ x, y })),
            label: typeof shape.label === 'string' ? shape.label : '',
            pen: penColor(shape.pen).value,
            isMeasure: shape.isMeasure === true,
          },
        ]
      : [],
  )
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const along = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)
  const t = Math.max(0, Math.min(1, along))
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

/**
 * A slide's shapes with their colours, which NiiVue doesn't keep, and undo and
 * redo: NiiVue's own covers handle drags only, not shapes added or cleared.
 * `initial` goes on the slide first and can't be undone.
 */
export class SlideShapeHistory {
  /** The colour new shapes get. */
  pen = 1
  /** Whether new shapes are measurements. */
  isMeasuring = false
  private readonly past: DrawnShape[][] = []
  private readonly future: DrawnShape[][] = []
  private now: DrawnShape[]
  private isReplacing = false

  constructor(
    private readonly annotations: NVSlideAnnotations,
    initial: readonly SlideShape[],
    private readonly onChange: () => void,
    /** A shape was drawn, rather than loaded or brought back. */
    private readonly onDrawn?: (shape: DrawnShape) => void,
  ) {
    this.now = this.replace(initial)
    // Steps share the shapes they don't change, so long outlines aren't copied.
    this.on('added', (shape) => [
      ...this.now,
      { ...shape, pen: this.pen, isMeasure: this.isMeasuring },
    ])
    this.on('changed', (shape) =>
      this.now.map((old) => (old.id === shape.id ? { ...old, ...shape } : old)),
    )
    this.on('removed', (shape) => this.now.filter(({ id }) => id !== shape.id))
  }

  get drawn(): readonly DrawnShape[] {
    return this.now
  }

  get shapes(): SlideShape[] {
    return this.now.map(({ tool, points, label, pen, isMeasure }) => ({
      tool,
      points,
      label,
      pen,
      isMeasure,
    }))
  }

  get canUndo(): boolean {
    return this.past.length > 0
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  undo(): void {
    this.step(this.past, this.future)
  }

  redo(): void {
    this.step(this.future, this.past)
  }

  /** Clear the measurements, or the shapes. */
  clear(isMeasure: boolean): void {
    const kept = this.now.filter((shape) => shape.isMeasure !== isMeasure)
    if (kept.length === this.now.length) return
    this.record()
    this.now = this.replace(kept)
    this.onChange()
  }

  /** Add several shapes as one step. */
  addAll(shapes: readonly SlideShape[]): void {
    if (shapes.length === 0) return
    this.record()
    this.now = this.replace([...this.now, ...shapes])
    this.onChange()
  }

  recolour(id: string, pen: number): void {
    this.record()
    this.now = this.now.map((shape) =>
      shape.id === id ? { ...shape, pen } : shape,
    )
    this.onChange()
  }

  /** Name a shape; `isNew` keeps it one step with the drawing of it. */
  setLabel(id: string, label: string, isNew: boolean): void {
    if (this.annotations.setLabel(id, label) && isNew) this.past.pop()
  }

  remove(id: string): void {
    this.annotations.remove(id)
  }

  /** Take back the last step for good: a text left empty. */
  discardLast(): void {
    this.undo()
    this.future.pop()
  }

  /** The shape or measurement nearest `at`, within `radius` slide px. */
  pick(at: Point, radius: number, isMeasure: boolean): DrawnShape | null {
    let best = radius
    let picked: DrawnShape | null = null
    // Topmost first: the last drawn.
    for (const shape of [...this.now].reverse()) {
      if (shape.isMeasure !== isMeasure) continue
      const isClosed = isClosedSlideTool(shape.tool)
      const ring = slideAnnotationOutline(shape.tool, shape.points)
      const points = ring.length ? ring : shape.points
      let isInside = false
      for (let i = 0; i < points.length; i++) {
        const b = points[i]
        const a = points[i - 1] ?? (isClosed ? points[points.length - 1] : b)
        const gap = segmentDistance(at, a, b)
        if (gap < best) {
          best = gap
          picked = shape
        }
        if (
          a.y > at.y !== b.y > at.y &&
          at.x < ((b.x - a.x) * (at.y - a.y)) / (b.y - a.y) + a.x
        )
          isInside = !isInside
      }
      // An outline near the press wins over a shape around it.
      if (isClosed && isInside && !picked) picked = shape
    }
    return picked
  }

  private record(): void {
    this.past.push(this.now)
    this.future.length = 0
  }

  private step(from: DrawnShape[][], to: DrawnShape[][]): void {
    const shapes = from.pop()
    if (!shapes) return
    to.push(this.now)
    this.now = this.replace(shapes)
    this.onChange()
  }

  private on(
    type: 'added' | 'changed' | 'removed',
    next: (shape: SlideAnnotation) => DrawnShape[],
  ): void {
    this.annotations.addEventListener(type, (event) => {
      if (this.isReplacing) return
      this.record()
      this.now = next((event as CustomEvent<SlideAnnotation>).detail)
      this.onChange()
      if (type === 'added') this.onDrawn?.(this.now[this.now.length - 1])
    })
  }

  private replace(shapes: readonly SlideShape[]): DrawnShape[] {
    this.isReplacing = true
    this.annotations.clear()
    const added = shapes.flatMap(({ tool, points, label, pen, isMeasure }) => {
      const shape = this.annotations.add(tool, points, label)
      return shape ? [{ ...shape, pen, isMeasure }] : []
    })
    this.isReplacing = false
    return added
  }
}
