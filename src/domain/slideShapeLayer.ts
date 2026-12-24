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
import {
  DRAW_COLORS,
  hexColor,
  INK,
  LABEL_SIZE,
  SLIDE_BAR,
} from './stageControls'

type Frame = Parameters<UIKitLineOverlay['drawOverlay']>[0]

// CSS px.
const LINE_WIDTH = 2
const TEXT_OUTLINE = 2
const SCALE_TEXT = 13
const PAD = 4
const HANDLE_EDGE = [0.2, 0.2, 0.2, 1]

// A shape larger than the view labels its edge.
const onCanvas = (at: number, size: number, room: number) =>
  Math.max(0, Math.min(at, room - size))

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
    const { bounds } = frame
    const metrics = this.font?.metrics
    const sizePx = LABEL_SIZE * dpr
    const outlineWidthPx = TEXT_OUTLINE * dpr
    const pad = PAD * dpr
    const labelHeight = sizePx + 2 * pad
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
          sizePx,
          textOutlineWidthPx: outlineWidthPx,
          lineColor: color,
          textColor: color,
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
      if (!metrics) continue
      for (const { x, y, text, anchor } of content.labels) {
        const [ax, ay] = anchor ?? [0, 1]
        const labelWidth = measureWidth(metrics, text, sizePx) + 2 * pad
        texts.push({
          str: text,
          x: onCanvas(x - ax * labelWidth, labelWidth, bounds.width) + pad,
          y:
            onCanvas(y - ay * labelHeight, labelHeight, bounds.height) +
            pad +
            sizePx * 0.85,
          sizePx,
          color,
          outlineWidthPx,
        })
      }
    }

    // The slide's scale, just above the name bar.
    const { scaleBar } = slideOverlayContent(
      slide,
      this.view.screen(),
      { measurements: [], activeMeasurement: null, selection: null },
      { isRulerVisible: true },
    )
    if (scaleBar) {
      const y = bounds.height - (SLIDE_BAR + PAD) * dpr
      const x = scaleBar.x
      lines.push(
        buildLine(x, y, x + scaleBar.lengthPx, y, LINE_WIDTH * dpr, INK),
      )
      if (metrics)
        texts.push({
          str: scaleBar.label,
          x,
          y: y - 6 * dpr,
          sizePx: SCALE_TEXT * dpr,
          color: INK,
          outlineWidthPx,
        })
    }

    this.lines.setLines(lines)
    this.lines.drawOverlay(frame)
    this.text?.setItems(texts)
    this.rects.setRects(rects)
    this.rects.drawOverlay(frame)
    this.text?.drawOverlay(frame)
  }
}
