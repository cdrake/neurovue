import { type NVSlide, SlideDrawing, type SlideView } from '@niivue/niivue'
import { UIKitImageOverlay } from '@niivue/uikit'
import { type DrawToolId, PEN_SHAPE_CIRCLE, pencilBrushSize } from './drawTools'
import { DRAW_COLORS } from './stageControls'

type Frame = Parameters<UIKitImageOverlay['drawOverlay']>[0]
type Rect = [x0: number, y0: number, x1: number, y1: number]

// shortcut: one raster for the whole slide, 4 MB of labels and 16 MB of colour
// at most, so ink is coarse zoomed far in; tile the raster if that matters.
const MAX_RASTER = 2048
// A fine brush at 1/700 of the slide's long side shows when it is fitted.
const BRUSH_UNIT = 700
const INK_ALPHA = 0.7
const TILE_WAIT_MS = 8000
// NVSlide.thumbnailBitmap fetches no more; the rest would read as black.
const MAX_TILES = 64

// What SlideDrawing keeps; undoing past its oldest would wrap to its newest.
const MAX_UNDO = 10
/** Undo steps left, kept with the drawing across a close and reopen. */
const undoSteps = new WeakMap<SlideDrawing, number>()

/** Colour by label, as ImageData's little-endian words; 0 is clear. */
const INK_COLORS = new Uint32Array(256)
for (let label = 1; label < 256; label++) {
  // A mask made elsewhere may hold labels past the pens': reuse their colours.
  const { css } = DRAW_COLORS[(label - 1) % DRAW_COLORS.length]
  const rgb = Number.parseInt(css.slice(1), 16)
  INK_COLORS[label] =
    ((Math.round(INK_ALPHA * 255) << 24) |
      ((rgb & 0xff) << 16) |
      (rgb & 0xff00) |
      (rgb >> 16)) >>>
    0
}

/** An empty drawing for a slide, in its shape and no finer than its pixels. */
export function emptySlideDrawing(slide: {
  width: number
  height: number
}): SlideDrawing {
  const scale = Math.min(1, MAX_RASTER / Math.max(slide.width, slide.height))
  return new SlideDrawing(
    Math.max(1, Math.round(slide.width * scale)),
    Math.max(1, Math.round(slide.height * scale)),
  )
}

/** The painted layer on a slide: what a pointer draws, and its picture. */
export class SlideInk {
  /** The tool in hand; null leaves the pointer to the slide. */
  tool: DrawToolId | null = null
  pen = 1
  /** The brush, in DRAW_SIZES. */
  size = 3
  /** The wand's reach in colour, 0 to 1. */
  tolerance = 0.1
  // Dropped with the last ink, so a cleared slide holds no texture.
  private overlay: UIKitImageOverlay | null = null
  private canvas: HTMLCanvasElement | null = null
  private uploads = 0
  private dirty: Rect | null = null
  private painted = false
  private stroke: {
    id: number
    points: [number, number][]
    brush: number
  } | null = null
  private isPencil = false
  private isDestroyed = false
  private reference: { bitmap: ImageBitmap; rgba: Uint8ClampedArray } | null =
    null
  private readonly removeOverlay: () => void

  constructor(
    private readonly view: SlideView,
    private readonly slide: NVSlide,
    private drawing: SlideDrawing | null,
    private readonly on: {
      /** Ink was added or taken away. */
      change(drawing: SlideDrawing): void
      /** A stroke by pencil ended, at client px. */
      pencil(at: { x: number; y: number }): void
      error(message: string): void
    },
  ) {
    this.removeOverlay = view.addOverlay({
      drawOverlay: (frame) => this.draw(frame),
    })
    const { canvas } = view
    // Bubbling, so the controls, minimap and lens take their presses first.
    canvas.addEventListener('pointerdown', this.onDown)
    canvas.addEventListener('pointermove', this.onMove)
    canvas.addEventListener('pointerup', this.onUp)
    canvas.addEventListener('pointercancel', this.onCancel)
    if (!drawing) return
    this.painted = drawing.img.some((label) => label !== 0)
    this.touch([0, 0, drawing.width, drawing.height])
  }

  get hasInk(): boolean {
    return this.painted
  }

  get canUndo(): boolean {
    return this.steps > 0
  }

  /** Whether a pencil is drawing now, so touches are a resting palm. */
  get isPencilDown(): boolean {
    return this.isPencil && this.stroke !== null
  }

  /** The layer when it holds ink. */
  get painting(): SlideDrawing | null {
    return this.painted ? this.drawing : null
  }

  /** Whether this pointer moves the slide while a tool is in hand: a finger
   *  once a pencil has drawn, so a resting palm leaves no marks. */
  isPanning(event: PointerEvent): boolean {
    return event.pointerType === 'touch' && this.isPencil
  }

  /** Ask for the tiles the wand compares, before the first tap. */
  warmWand(): void {
    this.slide.thumbnailBitmap(this.wandLevel(), MAX_RASTER)
  }

  undo(): void {
    if (!this.drawing || !this.canUndo) return
    undoSteps.set(this.drawing, this.steps - 1)
    this.drawing.undo()
    this.refresh()
  }

  clear(): void {
    if (!this.painted || !this.drawing) return
    this.begin()
    this.drawing.clear()
    this.refresh()
  }

  /** Swap in a mask's labels, as one undoable step. */
  load(labels: Uint8Array): void {
    const drawing = this.ensure()
    this.begin()
    drawing.img.set(labels)
    this.refresh()
  }

  /** The layer, made on first use. */
  ensure(): SlideDrawing {
    this.drawing ??= emptySlideDrawing(this.slide.manifest)
    return this.drawing
  }

  destroy(): void {
    this.isDestroyed = true
    const { canvas } = this.view
    canvas.removeEventListener('pointerdown', this.onDown)
    canvas.removeEventListener('pointermove', this.onMove)
    canvas.removeEventListener('pointerup', this.onUp)
    canvas.removeEventListener('pointercancel', this.onCancel)
    this.removeOverlay()
    this.overlay?.destroy()
    this.reference = null
    if (this.canvas) this.canvas.width = 0
  }

  // Raster px under a pointer; may lie off the slide.
  private at(event: PointerEvent): [number, number] {
    const drawing = this.ensure()
    const box = this.view.canvas.getBoundingClientRect()
    const { width, height } = this.slide.manifest
    const { x, y } = this.slide.screenToSlide(
      event.clientX - box.left,
      event.clientY - box.top,
      this.view.screen(),
    )
    return [
      Math.floor((x / width) * drawing.width),
      Math.floor((y / height) * drawing.height),
    ]
  }

  private isOn([x, y]: [number, number]): boolean {
    const { width, height } = this.ensure()
    return x >= 0 && y >= 0 && x < width && y < height
  }

  private brushFor(event: PointerEvent): number {
    const { width, height } = this.ensure()
    const unit = Math.max(1, Math.round(Math.max(width, height) / BRUSH_UNIT))
    return event.pointerType === 'pen'
      ? pencilBrushSize(this.size * unit, event)
      : this.size * unit
  }

  private readonly onDown = (event: PointerEvent): void => {
    if (this.stroke) {
      // A second finger pinches: the first one's mark was not meant. Nor was
      // a palm's that landed before the pencil.
      if (event.pointerType === 'mouse' || this.isPencilDown) return
      this.cancelStroke()
      if (event.pointerType === 'touch') return
    }
    if (event.pointerType === 'pen') this.isPencil = true
    if (
      !this.tool ||
      event.button !== 0 ||
      !event.isPrimary ||
      this.isPanning(event)
    )
      return
    const start = this.at(event)
    // The controller captures too; without it a stroke off the canvas sticks.
    this.view.canvas.setPointerCapture(event.pointerId)
    this.stroke = {
      id: event.pointerId,
      points: [start],
      brush: this.brushFor(event),
    }
    if (this.isTapTool) return
    this.begin()
    this.mark(start, start)
  }

  private readonly onMove = (event: PointerEvent): void => {
    const { stroke } = this
    if (!stroke || event.pointerId !== stroke.id || this.isTapTool) return
    const events = event.getCoalescedEvents?.() ?? []
    for (const step of events.length ? events : [event]) {
      const from = stroke.points[stroke.points.length - 1]
      const to = this.at(step)
      if (from[0] === to[0] && from[1] === to[1]) continue
      stroke.brush = this.brushFor(step)
      stroke.points.push(to)
      this.mark(from, to)
    }
  }

  private readonly onUp = (event: PointerEvent): void => {
    const { stroke, tool } = this
    if (!stroke || event.pointerId !== stroke.id) return
    this.stroke = null
    const drawing = this.ensure()
    if (tool === 'fill') drawing.fillPen(stroke.points, this.pen, true)
    else if (this.isTapTool) {
      const [x, y] = this.at(event)
      if (!this.isOn([x, y])) return
      if (tool === 'wand') return void this.wand(x, y)
      this.begin()
      drawing.bucketFill(x, y, this.pen)
    }
    // A pen stroke is on show already; a fill or flood reaches past it.
    if (tool === 'fill' || this.isTapTool) this.refresh()
    else this.settle(drawing)
    if (event.pointerType === 'pen')
      this.on.pencil({ x: event.clientX, y: event.clientY })
  }

  private readonly onCancel = (event: PointerEvent): void => {
    if (event.pointerId === this.stroke?.id) this.cancelStroke()
  }

  // These act where the press is let go, so a pinch's first finger does nothing.
  private get isTapTool(): boolean {
    return this.tool === 'wand' || this.tool === 'bucket'
  }

  private get steps(): number {
    return (this.drawing && undoSteps.get(this.drawing)) ?? 0
  }

  private begin(): void {
    const drawing = this.ensure()
    drawing.beginStroke()
    undoSteps.set(drawing, Math.min(MAX_UNDO, this.steps + 1))
  }

  private cancelStroke(): void {
    const { stroke } = this
    this.stroke = null
    if (stroke && !this.isTapTool) this.undo()
  }

  private mark(from: [number, number], to: [number, number]): void {
    const drawing = this.ensure()
    const pen = this.tool === 'eraser' ? 0 : this.pen
    const size = this.tool === 'fill' ? 1 : (this.stroke?.brush ?? 1)
    // A line leaves its first point out, so a dab needs its own.
    drawing.point(...from, pen, size, true, PEN_SHAPE_CIRCLE)
    drawing.line(...from, ...to, pen, size, true, PEN_SHAPE_CIRCLE)
    this.painted = true
    this.touch([
      Math.min(from[0], to[0]) - size,
      Math.min(from[1], to[1]) - size,
      Math.max(from[0], to[0]) + size + 1,
      Math.max(from[1], to[1]) + size + 1,
    ])
  }

  // The most detailed level the raster can hold and one request can fetch.
  private wandLevel() {
    const { levels } = this.slide.manifest
    const byWidth = [...levels].sort((a, b) => b.width - a.width)
    return (
      byWidth.find(
        ({ width, height, tiles }) =>
          Math.max(width, height) <= MAX_RASTER && tiles.length <= MAX_TILES,
      ) ?? byWidth[byWidth.length - 1]
    )
  }

  private async wand(x: number, y: number): Promise<void> {
    const { slide, pen, tolerance } = this
    const level = this.wandLevel()
    // Missing tiles read as black, which the wand would flood.
    const deadline = performance.now() + TILE_WAIT_MS
    let bitmap = slide.thumbnailBitmap(level, MAX_RASTER)
    while (slide.pendingCount > 0 && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      if (this.isDestroyed) return
      if (slide.pendingCount === 0)
        bitmap = slide.thumbnailBitmap(level, MAX_RASTER)
    }
    if (!bitmap || slide.pendingCount > 0)
      return this.on.error('The slide is still loading. Try the wand again.')
    const drawing = this.ensure()
    this.begin()
    const count = drawing.magicWand(
      this.colours(bitmap, drawing),
      x,
      y,
      // The distance from black to white.
      tolerance * Math.sqrt(3) * 255,
      pen,
      true,
    )
    if (count === 0) this.undo()
    else this.refresh()
  }

  private colours(
    bitmap: ImageBitmap,
    { width, height }: SlideDrawing,
  ): Uint8ClampedArray {
    if (this.reference?.bitmap === bitmap) return this.reference.rgba
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('No 2D canvas')
    context.drawImage(bitmap, 0, 0, width, height)
    const rgba = context.getImageData(0, 0, width, height).data
    this.reference = { bitmap, rgba }
    return rgba
  }

  private refresh(): void {
    const { drawing } = this
    if (!drawing) return
    this.touch([0, 0, drawing.width, drawing.height])
    this.settle(drawing)
  }

  private settle(drawing: SlideDrawing): void {
    this.painted = drawing.img.some((label) => label !== 0)
    if (!this.painted) {
      this.overlay?.destroy()
      this.overlay = null
    }
    this.on.change(drawing)
  }

  private touch([x0, y0, x1, y1]: Rect): void {
    const old = this.dirty
    this.dirty = old
      ? [
          Math.min(old[0], x0),
          Math.min(old[1], y0),
          Math.max(old[2], x1),
          Math.max(old[3], y1),
        ]
      : [x0, y0, x1, y1]
    this.view.requestRender()
  }

  private draw(frame: Frame): void {
    const { drawing, slide } = this
    if (!drawing || !this.painted) return
    this.recolour(drawing)
    const screen = this.view.screen()
    const { width, height } = slide.manifest
    const a = slide.slideToScreen(0, 0, screen)
    const b = slide.slideToScreen(width, height, screen)
    const { dpr } = frame
    this.overlay ??= new UIKitImageOverlay()
    this.overlay.setImage(this.canvas, this.uploads, {
      x: Math.min(a.xCss, b.xCss) * dpr,
      y: Math.min(a.yCss, b.yCss) * dpr,
      width: Math.abs(b.xCss - a.xCss) * dpr,
      height: Math.abs(b.yCss - a.yCss) * dpr,
    })
    this.overlay.drawOverlay(frame)
  }

  // Once a frame at most, and only the part drawn on since the last.
  private recolour({ width, height, img }: SlideDrawing): void {
    if (!this.dirty) return
    if (!this.canvas) {
      this.canvas = document.createElement('canvas')
      this.canvas.width = width
      this.canvas.height = height
      this.dirty = [0, 0, width, height]
    }
    const x0 = Math.max(0, this.dirty[0])
    const y0 = Math.max(0, this.dirty[1])
    const columns = Math.min(width, this.dirty[2]) - x0
    const rows = Math.min(height, this.dirty[3]) - y0
    this.dirty = null
    if (columns <= 0 || rows <= 0) return
    // On the CPU: it is read back for each upload.
    const context = this.canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return
    const patch = new ImageData(columns, rows)
    const words = new Uint32Array(patch.data.buffer)
    // A slide whose rows run up the screen shows its last row first.
    const isUp = this.slide.isYAxisUp()
    const first = isUp ? height - y0 - rows : y0
    for (let row = 0; row < rows; row++) {
      let from = (y0 + row) * width + x0
      let to = (isUp ? rows - 1 - row : row) * columns
      const end = from + columns
      while (from < end) words[to++] = INK_COLORS[img[from++]]
    }
    context.putImageData(patch, x0, first)
    this.uploads++
  }
}
