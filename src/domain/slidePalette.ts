import type { SlideView } from '@niivue/niivue'
import { clientToCanvas, UIKitControls, type UIKitFont } from '@niivue/uikit'
import {
  type ButtonSpec,
  type ToolPaletteOverlaySpec,
  UIKitButtonOverlay,
  UIKitSegmentedOverlay,
  UIKitToolPaletteOverlay,
} from '@niivue/uikit/controls'
import {
  BUTTON_ON,
  BUTTON_STYLE,
  CONTROL_HEIGHT,
  DRAW_COLORS,
  hexColor,
  PALETTE_STYLE,
  SEGMENTED_STYLE,
} from './stageControls'

export const SLIDE_SHAPE_TOOLS = [
  { id: 'freehand', label: 'Free', look: 'freehand' },
  { id: 'rectangle', label: 'Rect', look: 'rectangle' },
  { id: 'ellipse', label: 'Ellipse', look: 'ellipse' },
  { id: 'arrow', label: 'Arrow', look: 'arrow' },
] as const
export type SlideShapeTool = (typeof SLIDE_SHAPE_TOOLS)[number]['id']

export const SLIDE_MEASURE_TOOLS = [
  { id: 'line', label: 'Line' },
  { id: 'rectangle', label: 'Rect' },
  { id: 'ellipse', label: 'Ellipse' },
  { id: 'circle', label: 'Circle' },
  { id: 'bidirectional', label: 'Bidir' },
] as const
export type SlideMeasureTool = (typeof SLIDE_MEASURE_TOOLS)[number]['id']

// CSS px: the side margin, and the name bar (44 px, 8 off the edge) plus a gap.
const EDGE = 14
const BAR = 60
const GAP = 6

export interface SlidePaletteState {
  mode: 'measure' | 'shapes' | null
  /** Hide folds the palette and keeps the tool; Shapes brings it back. */
  isFolded: boolean
  tool: SlideShapeTool
  pen: number
  canUndo: boolean
  canRedo: boolean
  canClear: boolean
  measureTool: SlideMeasureTool
  canClearMeasure: boolean
  onMeasure(): void
  onMeasureTool(id: SlideMeasureTool): void
  onShapes(): void
  onTool(id: SlideShapeTool): void
  onPen(value: number): void
  onUndo(): void
  onRedo(): void
  onHide(): void
  /** Clear what the mode on draws. */
  onClear(): void
}

/** The scan viewer's Measure and Shapes controls, on a slide's canvas. */
export class SlidePalette {
  private readonly controls = new UIKitControls()
  private readonly palette: UIKitToolPaletteOverlay
  private readonly buttons: UIKitButtonOverlay
  private readonly segmenteds: UIKitSegmentedOverlay
  private readonly detach: () => void
  private isCapturing = false
  private placedFor = ''

  constructor(
    private readonly view: SlideView,
    font: UIKitFont,
  ) {
    const { canvas } = view
    this.palette = new UIKitToolPaletteOverlay(font, {
      cssUnits: true,
      style: PALETTE_STYLE,
    })
    this.buttons = new UIKitButtonOverlay(font, {
      cssUnits: true,
      style: BUTTON_STYLE,
    })
    this.segmenteds = new UIKitSegmentedOverlay(font, {
      cssUnits: true,
      style: SEGMENTED_STYLE,
    })
    this.controls.add(this.buttons).add(this.segmenteds).add(this.palette)
    const unwire = this.controls.attach({
      canvas,
      clientToCanvas: (x, y) => clientToCanvas(canvas, x, y),
      drawScene: () => view.requestRender(),
    })
    const removeOverlay = view.addOverlay({
      drawOverlay: (frame) => {
        if (this.isCapturing) return
        const width = frame.bounds.width / frame.dpr
        const height = frame.bounds.height / frame.dpr
        const size = `${width}x${height}`
        if (this.palette.isShown && size !== this.placedFor) {
          this.placedFor = size
          this.palette.update({ maxWidth: width - 2 * EDGE })
          const tray = this.palette.measure()
          if (tray)
            this.palette.update({
              x: Math.max(EDGE, (width - tray.width) / 2),
              y: Math.max(tray.reach, height - BAR - tray.height),
            })
        }
        this.controls.drawOverlay(frame)
      },
    })
    this.detach = () => {
      removeOverlay()
      unwire()
      this.controls.destroy()
    }
  }

  update(state: SlidePaletteState): void {
    // A pick leaves focus on the control, which would keep the arrow keys.
    const picked = (act: () => void) => {
      this.buttons.blur()
      this.segmenteds.blur()
      this.palette.blur()
      act()
    }
    const { mode } = state
    let x = EDGE
    this.buttons.removeButton('clear-measure')
    this.buttons.removeButton('clear-shapes')
    const button = (
      spec: Pick<ButtonSpec, 'id' | 'label'> & {
        on?: boolean
        enabled?: boolean
        click: () => void
      },
    ) => {
      this.buttons.addButton({
        id: spec.id,
        label: spec.label,
        x,
        y: EDGE,
        height: CONTROL_HEIGHT,
        enabled: spec.enabled,
        style: spec.on ? BUTTON_ON : undefined,
        onClick: () => picked(spec.click),
      })
      x += (this.buttons.getLayout(spec.id)?.width ?? 0) + GAP
    }
    button({
      id: 'measure',
      label: 'Measure',
      on: mode === 'measure',
      click: state.onMeasure,
    })
    if (mode === 'measure')
      button({
        id: 'clear-measure',
        label: 'Clear ruler',
        enabled: state.canClearMeasure,
        click: state.onClear,
      })
    button({
      id: 'shapes',
      label: 'Shapes',
      on: mode === 'shapes',
      click: state.onShapes,
    })
    if (mode === 'shapes')
      button({
        id: 'clear-shapes',
        label: 'Clear shapes',
        enabled: state.canClear,
        click: state.onClear,
      })

    if (mode !== 'measure') this.segmenteds.removeSegmented('measure-tool')
    else
      this.segmenteds.addSegmented({
        id: 'measure-tool',
        x: EDGE,
        y: EDGE + CONTROL_HEIGHT + GAP,
        segments: SLIDE_MEASURE_TOOLS.map(({ id, label }) => ({
          value: id,
          label,
        })),
        value: state.measureTool,
        onChange: (id) =>
          picked(() => state.onMeasureTool(id as SlideMeasureTool)),
      })

    if (state.mode !== 'shapes' || state.isFolded) {
      this.palette.hide()
      this.view.requestRender()
      return
    }
    const actions = {
      undo: state.onUndo,
      redo: state.onRedo,
      hide: state.onHide,
    }
    const spec: Omit<ToolPaletteOverlaySpec, 'x' | 'y'> = {
      actions: [
        { id: 'undo', label: 'Undo', icon: 'undo', enabled: state.canUndo },
        { id: 'redo', label: 'Redo', icon: 'redo', enabled: state.canRedo },
        { id: 'hide', label: 'Hide' },
      ],
      tools: SLIDE_SHAPE_TOOLS,
      tool: state.tool,
      colors: DRAW_COLORS.map(({ value, name, css }) => ({
        id: String(value),
        label: name,
        color: hexColor(css),
      })),
      color: String(state.pen),
      onTool: (id) => picked(() => state.onTool(id as SlideShapeTool)),
      onColor: (id) => picked(() => state.onPen(Number(id))),
      onAction: (id) => picked(actions[id as keyof typeof actions]),
    }
    if (this.palette.isShown) this.palette.update(spec)
    else {
      this.placedFor = ''
      this.palette.show({ x: 0, y: 0, ...spec })
    }
    this.view.requestRender()
  }

  /** Read the canvas as drawn without the palette. */
  capture<T>(read: () => T): T {
    this.isCapturing = true
    this.view.renderNow()
    const result = read()
    this.isCapturing = false
    this.view.requestRender()
    return result
  }

  destroy(): void {
    this.detach()
  }
}
