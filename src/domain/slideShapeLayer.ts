import {
  type SlideOverlaySource,
  type SlideView,
  slideOverlayContent,
} from '@niivue/niivue'
import {
  buildLine,
  buildRect,
  buildRuler,
  type LineData,
  measureWidth,
  type RectData,
  type UIKitFont,
  UIKitLineOverlay,
  UIKitRectOverlay,
  type UIKitTextItem,
  UIKitTextOverlay,
} from '@niivue/uikit'
import type { SlideShapeHistory } from './slideShapes'
import { DRAW_COLORS, hexColor, INK } from './stageControls'

type Frame = Parameters<UIKitLineOverlay['drawOverlay']>[0]

// CSS px.
const LINE_WIDTH = 2
const TEXT_SIZE = 13
// Outlined over the tissue, with no backing.
const RULER_TEXT_SIZE = 16
const PAD = 4
const LABEL_BACK = [0.067, 0.067, 0.059, 0.85]
const HANDLE_EDGE = [0.2, 0.2, 0.2, 1]

/**
 * A slide's shapes drawn with UIKit, each in its pen's colour; NiiVue's own
 * slide overlay has one colour for all. Geometry stays NiiVue's.
 */
export class SlideShapeLayer {
  private readonly lines = new UIKitLineOverlay()
  private readonly rects = new UIKitRectOverlay()
  private text: UIKitTextOverlay | null = null
  private font: UIKitFont | null = null
  private readonly removeOverlay: () => void

  constructor(
    private readonly view: SlideView,
    private readonly history: SlideShapeHistory,
  ) {
    this.removeOverlay = view.addOverlay({
      drawOverlay: (frame) => this.draw(frame),
    })
  }

  /** Labels wait for the font; outlines don't. */
  setFont(font: UIKitFont): void {
    this.font = font
    this.text = new UIKitTextOverlay(font)
    this.view.requestRender()
  }

  destroy(): void {
    this.removeOverlay()
    this.lines.destroy()
    this.rects.destroy()
    this.text?.destroy()
  }

  private draw(frame: Frame): void {
    const { slide, controller } = this.view
    if (!slide || !controller) return
    const { dpr } = frame
    const { draft, edit, selectedAnnotation } = controller

    const lines: LineData[] = []
    const rects: RectData[] = []
    const texts: UIKitTextItem[] = []
    const labels: ReturnType<typeof slideOverlayContent>['labels'] = []
    for (const { value, css } of DRAW_COLORS) {
      const shapes = this.history.drawn.filter(({ pen }) => pen === value)
      const isDrafting = draft !== null && value === this.history.pen
      if (shapes.length === 0 && !isDrafting) continue
      const content = slideOverlayContent(slide, this.view.screen(), {
        measurements: [],
        activeMeasurement: null,
        selection: null,
        // slideOverlayContent only lists them.
        annotations: { list: () => shapes } as unknown as NonNullable<
          SlideOverlaySource['annotations']
        >,
        draft: isDrafting ? draft : null,
        edit,
        selectedAnnotation,
      })
      const color = hexColor(css)
      const width = LINE_WIDTH * dpr
      const { segments, handles } = content
      for (let i = 0; i < segments.length; i += 4)
        lines.push(
          buildLine(
            segments[i],
            segments[i + 1],
            segments[i + 2],
            segments[i + 3],
            width,
            color,
          ),
        )
      for (const { sx, sy, ex, ey, distance, label } of content.rulers) {
        // Sub-millimetre rulers tick in the micrometres they read in.
        const ruler = buildRuler({
          a: [sx, sy],
          b: [ex, ey],
          length: distance < 1 ? distance * 1000 : distance,
          label: label ?? `${distance.toFixed(2)} mm`,
          sizePx: RULER_TEXT_SIZE * dpr,
          textOutlineWidthPx: 2 * dpr,
          lineColor: color,
          textColor: INK,
          thickness: width,
          tickLength: 4 * dpr,
        })
        lines.push(...ruler.lines)
        texts.push(...ruler.text)
      }
      for (let i = 0; i < handles.length; i += 3) {
        const half = handles[i + 2] + dpr
        rects.push(
          buildRect({
            x: handles[i] - half,
            y: handles[i + 1] - half,
            width: 2 * half,
            height: 2 * half,
            borderWidth: dpr,
            fill: [1, 1, 1, 1],
            border: HANDLE_EDGE,
          }),
        )
      }
      labels.push(...content.labels)
    }

    this.lines.setLines(lines)
    this.lines.drawOverlay(frame)
    if (this.font && this.text) {
      const sizePx = TEXT_SIZE * dpr
      const pad = PAD * dpr
      const height = sizePx + 2 * pad
      const { metrics } = this.font
      for (const { x, y, text, anchor } of labels) {
        const [ax, ay] = anchor ?? [0, 1]
        const width = measureWidth(metrics, text, sizePx) + 2 * pad
        // Kept on the canvas: a shape larger than the view labels its edge.
        const fit = (at: number, size: number, room: number) =>
          Math.max(0, Math.min(at, room - size))
        const left = fit(x - ax * width, width, frame.bounds.width)
        const top = fit(y - ay * height, height, frame.bounds.height)
        rects.push(
          buildRect({
            x: left,
            y: top,
            width,
            height,
            radius: pad,
            fill: LABEL_BACK,
          }),
        )
        texts.push({
          str: text,
          x: left + pad,
          y: top + pad + sizePx * 0.85,
          sizePx,
          color: INK,
        })
      }
      this.text.setItems(texts)
    }
    this.rects.setRects(rects)
    this.rects.drawOverlay(frame)
    this.text?.drawOverlay(frame)
  }
}
