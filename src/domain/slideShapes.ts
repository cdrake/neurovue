import type {
  NVSlideAnnotations,
  SlideAnnotation,
  SlideAnnotationTool,
} from '@niivue/niivue'
import { penColor } from './stageControls'

/** A shape on a slide as a bundle keeps it, in slide pixels. */
export type SlideShape = Pick<SlideAnnotation, 'tool' | 'points' | 'label'> & {
  /** Its colour, by the pen's value in DRAW_COLORS. */
  pen: number
  /** A measurement: cleared apart from the shapes. */
  isMeasure: boolean
}
type DrawnShape = SlideAnnotation & Pick<SlideShape, 'pen' | 'isMeasure'>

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
    type: 'added' | 'changed',
    next: (shape: SlideAnnotation) => DrawnShape[],
  ): void {
    this.annotations.addEventListener(type, (event) => {
      if (this.isReplacing) return
      this.record()
      this.now = next((event as CustomEvent<SlideAnnotation>).detail)
      this.onChange()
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
