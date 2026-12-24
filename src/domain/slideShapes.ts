import type {
  NVSlideAnnotations,
  SlideAnnotation,
  SlideAnnotationTool,
} from '@niivue/niivue'

/** A shape on a slide as a bundle keeps it, in slide pixels. */
export type SlideShape = Pick<SlideAnnotation, 'tool' | 'points' | 'label'>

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
          },
        ]
      : [],
  )
}

/**
 * Undo for a slide's shapes. NiiVue's own covers handle drags only, not shapes
 * added or cleared. `initial` goes on the slide first and can't be undone.
 */
export class SlideShapeHistory {
  private readonly past: SlideAnnotation[][] = []
  private now: SlideAnnotation[]
  private isReplacing = false

  constructor(
    private readonly annotations: NVSlideAnnotations,
    initial: readonly SlideShape[],
    private readonly onChange: () => void,
  ) {
    this.now = this.replace(initial)
    // Steps share the shapes they don't change, so long outlines aren't copied.
    this.on('added', (shape) => [...this.now, shape])
    this.on('changed', (shape) =>
      this.now.map((old) => (old.id === shape.id ? shape : old)),
    )
  }

  get shapes(): SlideShape[] {
    return this.now.map(({ tool, points, label }) => ({ tool, points, label }))
  }

  get canUndo(): boolean {
    return this.past.length > 0
  }

  undo(): void {
    const last = this.past.pop()
    if (!last) return
    this.now = this.replace(last)
    this.onChange()
  }

  clear(): void {
    if (this.now.length === 0) return
    this.past.push(this.now)
    this.now = this.replace([])
    this.onChange()
  }

  private on(
    type: 'added' | 'changed',
    next: (shape: SlideAnnotation) => SlideAnnotation[],
  ): void {
    this.annotations.addEventListener(type, (event) => {
      if (this.isReplacing) return
      this.past.push(this.now)
      this.now = next((event as CustomEvent<SlideAnnotation>).detail)
      this.onChange()
    })
  }

  private replace(shapes: readonly SlideShape[]): SlideAnnotation[] {
    this.isReplacing = true
    this.annotations.clear()
    const added = shapes.flatMap(
      ({ tool, points, label }) =>
        this.annotations.add(tool, points, label) ?? [],
    )
    this.isReplacing = false
    return added
  }
}
