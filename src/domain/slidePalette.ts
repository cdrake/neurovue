import type { SlideView } from '@niivue/niivue'
import { clientToCanvas, UIKitControls, type UIKitFont } from '@niivue/uikit'
import {
  type ToolPaletteOverlaySpec,
  UIKitToolPaletteOverlay,
} from '@niivue/uikit/controls'
import { PALETTE_STYLE } from './stageControls'

export const SLIDE_SHAPE_TOOLS = [
  { id: 'freehand', label: 'Free', look: 'freehand' },
  { id: 'rectangle', label: 'Rect', look: 'rectangle' },
  { id: 'ellipse', label: 'Ellipse', look: 'ellipse' },
  { id: 'arrow', label: 'Arrow', look: 'arrow' },
] as const
export type SlideShapeTool = (typeof SLIDE_SHAPE_TOOLS)[number]['id']

// CSS px: the side margin, and the name bar (44 px, 8 off the edge) plus a gap.
const EDGE = 14
const BAR = 60

export interface SlidePaletteState {
  tool: SlideShapeTool
  canUndo: boolean
  canClear: boolean
  onTool(id: SlideShapeTool): void
  onUndo(): void
  onClear(): void
}

/** The scan viewer's shape palette, on a slide's canvas above its name bar. */
export class SlidePalette {
  private readonly controls = new UIKitControls()
  private readonly palette: UIKitToolPaletteOverlay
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
    this.controls.add(this.palette)
    const unwire = this.controls.attach({
      canvas,
      clientToCanvas: (x, y) => clientToCanvas(canvas, x, y),
      drawScene: () => view.requestRender(),
    })
    const removeOverlay = view.addOverlay({
      drawOverlay: (frame) => {
        if (this.isCapturing || !this.palette.isShown) return
        const width = frame.bounds.width / frame.dpr
        const height = frame.bounds.height / frame.dpr
        const size = `${width}x${height}`
        if (size !== this.placedFor) {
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

  /** Show the palette, or hide it with null. */
  update(state: SlidePaletteState | null): void {
    if (!state) {
      this.palette.hide()
      this.view.requestRender()
      return
    }
    // A pick leaves focus on the palette, which would keep the arrow keys.
    const picked = (act: () => void) => {
      this.palette.blur()
      act()
    }
    const spec: Omit<ToolPaletteOverlaySpec, 'x' | 'y'> = {
      actions: [
        { id: 'undo', label: 'Undo', icon: 'undo', enabled: state.canUndo },
        { id: 'clear', label: 'Clear', enabled: state.canClear },
      ],
      tools: SLIDE_SHAPE_TOOLS,
      tool: state.tool,
      onTool: (id) => picked(() => state.onTool(id as SlideShapeTool)),
      onAction: (id) => picked(id === 'undo' ? state.onUndo : state.onClear),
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
