import type { OverlayFrame, OverlayRenderer } from '@niivue/niivue'
import { UIKitControls, type UIKitFont, type UIKitHost } from '@niivue/uikit'
import {
  type ButtonSpec,
  type ButtonStyle,
  type SegmentedSpec,
  type SegmentedStyle,
  type SliderSpec,
  type SliderStyle,
  type ToolLook,
  type ToolPaletteStyle,
  UIKitButtonOverlay,
  UIKitSegmentedOverlay,
  UIKitSliderOverlay,
  UIKitToolPaletteOverlay,
} from '@niivue/uikit/controls'
import { provideStageControls } from './stageControlSurface'

type RGBA = readonly [number, number, number, number]

// A press that moves less than this (canvas px) is a tap, not a drag.
const TAP_SLOP = 10

/** Sliders that also report a tap (press and release in place). */
export class TappableSliderOverlay extends UIKitSliderOverlay {
  onTap: ((id: string, value: number) => void) | null = null
  private press: { id: string; x: number; y: number } | null = null

  override pointerDown(x: number, y: number): boolean {
    const id = this.hitEntry(x, y)?.spec.id
    const handled = super.pointerDown(x, y)
    this.press = handled && id ? { id, x, y } : null
    return handled
  }

  override pointerUp(x: number, y: number): boolean {
    const handled = super.pointerUp(x, y)
    const press = this.press
    this.press = null
    const value = press && this.getValue(press.id)
    if (
      press &&
      value != null &&
      Math.hypot(x - press.x, y - press.y) < TAP_SLOP
    )
      this.onTap?.(press.id, value)
    return handled
  }

  override pointerCancel(): void {
    this.press = null
    super.pointerCancel()
  }
}

// The app's dark palette (styles.css): panel, muted ink, amber accent.
const PANEL: RGBA = [0.067, 0.067, 0.059, 0.86]
const HOVER: RGBA = [0.13, 0.125, 0.09, 0.92]
const PRESSED: RGBA = [0.04, 0.04, 0.035, 1]
const ACTIVE: RGBA = [0.145, 0.129, 0.071, 0.96]
const AMBER: RGBA = [0.843, 0.651, 0.259, 1]
const AMBER_LINE: RGBA = [0.843, 0.651, 0.259, 0.32]
const MUTED: RGBA = [0.651, 0.631, 0.561, 1]
export const INK: RGBA = [0.941, 0.933, 0.886, 1]
/** Ruler and shape labels on scans and slides, in CSS px. */
export const LABEL_SIZE = 22
const DIM: RGBA = [0.651, 0.631, 0.561, 0.4]

// A finger needs Apple's 44 pt minimum target; a mouse keeps the compact
// row the HTML chips had.
export const COARSE_POINTER =
  typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
// Every control is one row high.
export const CONTROL_HEIGHT = COARSE_POINTER ? 44 : 28

export const BUTTON_STYLE: Partial<ButtonStyle> = {
  fill: PANEL,
  hoverFill: HOVER,
  pressedFill: PRESSED,
  disabledFill: [PANEL[0], PANEL[1], PANEL[2], 0.5],
  border: AMBER_LINE,
  borderWidth: 1,
  radius: 4,
  textColor: MUTED,
  disabledTextColor: DIM,
  textSizePx: 12,
  paddingX: 9,
  paddingY: 0,
}
// A tool that is on (Measure, Draw, Erase), as the HTML `is-active` was.
export const BUTTON_ON: Partial<ButtonStyle> = {
  fill: ACTIVE,
  hoverFill: ACTIVE,
  border: AMBER,
  textColor: AMBER,
}
export const SEGMENTED_STYLE: Partial<SegmentedStyle> = {
  height: CONTROL_HEIGHT,
  paddingX: 8,
  inset: 2,
  radius: 4,
  trackFill: PANEL,
  trackBorder: AMBER_LINE,
  trackBorderWidth: 1,
  selectedFill: ACTIVE,
  hoverFill: HOVER,
  pressedFill: PRESSED,
  textColor: MUTED,
  selectedTextColor: AMBER,
  disabledTextColor: DIM,
  textSizePx: 11,
  dividerColor: [0.2, 0.2, 0.15, 1],
  focusRing: AMBER,
}
const SLIDER_STYLE: Partial<SliderStyle> = {
  trackFill: [0.2, 0.2, 0.15, 0.94],
  trackActiveFill: AMBER,
  thumbFill: INK,
  thumbHoverFill: [1, 1, 1, 1],
  thumbActiveFill: AMBER,
  thumbBorder: AMBER_LINE,
  textColor: INK,
  disabledTextColor: DIM,
  textSizePx: 12,
  textOutlineWidth: 1.5,
  focusRing: AMBER,
}

// NiiVue's drawing palette (its `_draw` colormap): a pen's label value is
// its color, on the iPad and on the Mac the drawing goes back to.
export const DRAW_COLORS = [
  { value: 1, name: 'Red', css: '#ff0000' },
  { value: 2, name: 'Green', css: '#00ff00' },
  { value: 3, name: 'Blue', css: '#0000ff' },
  { value: 4, name: 'Yellow', css: '#ffff00' },
  { value: 5, name: 'Cyan', css: '#00ffff' },
  { value: 6, name: 'Magenta', css: '#ff00ff' },
  { value: 7, name: 'White', css: '#ffffff' },
] as const

/** A pen value's colour; red for one this build doesn't have. */
export const penColor = (pen: unknown): (typeof DRAW_COLORS)[number] =>
  DRAW_COLORS.find(({ value }) => value === pen) ?? DRAW_COLORS[0]

export const PALETTE_STYLE: Partial<ToolPaletteStyle> = {
  // Tighter than uikit's 6/10 so five draw tools stay on one row on a
  // landscape phone (~750 px less insets); hit boxes keep their size.
  gap: 4,
  sectionGap: 6,
  fill: [0.067, 0.067, 0.059, 0.96],
  border: AMBER_LINE,
  hoverFill: [1, 1, 1, 0.1],
  selectedBorder: INK,
  textColor: INK,
  disabledTextColor: DIM,
}
const TOOL_LOOKS: Record<string, ToolLook> = {
  fill: 'marker',
  bucket: 'bucket',
  wand: 'wand',
  eraser: 'eraser',
  // NiiVue's shape tools, by annotation tool id.
  freehand: 'freehand',
  rectangle: 'rectangle',
  ellipse: 'ellipse',
  arrow: 'arrow',
  spline: 'spline',
  bezier: 'bezier',
  livewire: 'livewire',
  text: 'text',
  // uikit has no polygon icon; the click-to-place curve is the nearest.
  polygon: 'spline',
}

// Where the controls sit, in CSS pixels, as the HTML ones did.
const EDGE = 14
const ROW_GAP = 6
// A landscape phone has no height to spare: styles.css hides the viewer's title
// under this same query, and the first control row takes its place.
const SHORT_TOUCH =
  typeof matchMedia === 'function'
    ? matchMedia('(pointer: coarse) and (max-height: 500px)')
    : null
const rowTop = (): number => (SHORT_TOUCH?.matches ? EDGE : 56)
// There the view modes stop short of the viewer's buttons (split, cycle,
// close, full screen), as the title does.
const VIEWER_BUTTONS = 168
/** Below the first control row (the tools and the view modes). */
export const topClearance = (): number => rowTop() + CONTROL_HEIGHT + ROW_GAP
// The image a drawing palette must leave between itself and the tools.
const MIN_VIEW = 120
// A slide's name bar: 44 px, 8 off the edge, and a gap.
export const SLIDE_BAR = 60
const GAP = 2
const GROUP_GAP = 10
const SWATCH = CONTROL_HEIGHT
const WAND_SLIDER = 140
const WAND_SCOPES = [
  { value: 'slice', label: 'Slice' },
  { value: 'volume', label: 'Volume' },
] as const
// The tool buttons that open a group, with a wider gap before them.
const GROUP_STARTS = new Set(['shapes', 'draw', 'export-svg'])

export interface PenColor {
  value: number
  name: string
  /** CSS hex, as #rrggbb. */
  css: string
}

/** A tool button and, while it is on, its picker. */
export interface ToolGroup {
  active: boolean
  tools: readonly { id: string; label: string }[]
  tool: string
}

/** What the stage shows, from NiivueStage's state. Null hides a group. */
export interface StageControlsState {
  /** A slide: one flat image, so no view modes, Interpolate or wand reach. */
  isSlide?: boolean
  /** The slide's channels and planes panel: open or not; null hides the button. */
  display?: boolean | null
  /** The magnifying lens: on or off; null hides the button. */
  magnify: boolean | null
  /** The lens's enlargement while it is on; null hides the slider. */
  magnifyZoom: number | null
  /** Box: an editable sub-volume box to cut out; null hides the button. */
  box: { active: boolean; enabled: boolean } | null
  /** The sub-volume stack's levels, whole first, and the one shown; null hides it. */
  levels: {
    items: readonly { id: string; label: string }[]
    value: string
  } | null
  viewModes: readonly { id: string; label: string }[]
  viewMode: string
  /** False before a volume is selected: the view modes show, dimmed. */
  hasVolume: boolean
  /** The 3D render's shading presets; value is null for custom shading. */
  look: {
    presets: readonly { id: string; label: string }[]
    value: string | null
  } | null
  measure: ToolGroup | null
  shapes: (ToolGroup & { canUndo?: boolean; canRedo?: boolean }) | null
  draw:
    | (ToolGroup & {
        enabled: boolean
        hasDrawing: boolean
        /** Defaults to hasDrawing; a cleared slide can still be undone. */
        canUndo?: boolean
        canSend: boolean
      })
    | null
  /** Export SVG, while drawing or shaping on a slice. */
  canExport: boolean
  palette: {
    colors: readonly PenColor[]
    penValue: number
    /** Empty hides the brush sizes (shapes, the wand). */
    sizes: readonly { size: number; name: string }[]
    brushSize: number
    eraser: boolean
  } | null
  /** The magic wand's tolerance (a fraction of the window) and reach. */
  wand: { tolerance: number; volume: boolean } | null
  slice: {
    label: string
    value: number
    max: number
    /** Runs of slices holding a drawing, as inclusive [first, last]. */
    marks: readonly (readonly [number, number])[]
  } | null
  /** The 3D render's orthogonal slices, one slider each; `axis` is the voxel axis. */
  planes?:
    | readonly { axis: number; label: string; value: number; max: number }[]
    | null
  clip: {
    planes: readonly { id: string; label: string }[]
    /** The plane the slider moves, highlighted only while it is active. */
    activeId: string | null
    slider: { id: string; label: string; depth: number } | null
  } | null
}

/** What the controls do; NiivueStage passes fresh closures each render. */
export interface StageControlsActions {
  display?(): void
  magnify(): void
  magnifyZoom(zoom: number): void
  box(): void
  cutOutBox(): void
  level(id: string): void
  viewMode(id: string): void
  look(id: string): void
  measure(): void
  measureTool(id: string): void
  clearMeasurements(): void
  shapes(): void
  shapeTool(id: string): void
  shapeUndo(): void
  shapeRedo(): void
  clearShapes(): void
  draw(): void
  drawTool(id: string): void
  undo(): void
  clearDrawing(): void
  send(): void
  exportSVG(): void
  importSVG(): void
  saveMask(): void
  loadMask(): void
  interpolate(): void
  trace(): void
  pen(value: number): void
  brush(size: number): void
  wandTolerance(tolerance: number): void
  wandVolume(volume: boolean): void
  slice(index: number): void
  planeSlice(axis: number, index: number): void
  /** A tap on the slice slider: on a mark, go to that run's busiest slice. */
  sliceMarkTap(index: number): void
  clipPlane(id: string): void
  clipDepth(id: string, depth: number): void
}

/** Where NiiVue draws its region list, in device pixels (its LegendLayout). */
export type RegionList = {
  x: number
  y: number
  margin: number
  visibleRows: number
  pitch: number
  gap: number
}

/**
 * The render stage's own controls (view mode, measure and draw tools, the pen
 * palette, the slice and clip sliders), drawn on the canvas with uikit. One
 * per NiiVue instance: `attach` registers it as an overlay and routes the
 * canvas's pointer and key events to it; `update` takes NiivueStage's state.
 *
 * Layout is in CSS pixels from the canvas edges and is redone when the state
 * or the canvas size changes.
 */
export class StageControls implements OverlayRenderer {
  private readonly controls = new UIKitControls()
  private readonly buttons: UIKitButtonOverlay
  private readonly segmenteds: UIKitSegmentedOverlay
  private readonly sliders: TappableSliderOverlay
  private readonly palette: UIKitToolPaletteOverlay
  private state: StageControlsState | null = null
  private actions: StageControlsActions | null = null
  private stateSignature = ''
  private layoutSignature = ''
  // The tools fold away to show the image (a phone's pane is mostly tools).
  private toolsHidden = false
  // A pane too narrow for one tool row folds the tools when it narrows, so
  // they don't wrap over the image, and unfolds them when it widens again.
  private toolRowWidth = 0
  private toolsCrowded = false
  private toolsAutoFolded = false
  // A short pane can't fit both the tool palette and the tool row it covers
  // (Draw, Send, Save mask): there Hide folds only the palette.
  private paletteCrowds = false
  private paletteFolded = false
  private host: UIKitHost | null = null
  /** Where the tools at the top end, for a panel placed under them. */
  toolsBottom = 0
  /** How far up the wheel badge must sit to clear the colorbars and clip row. */
  badgeFloor = 0
  /** How far the region list reaches in from the right above the colorbars. */
  regionListInset = 0
  private countColorbars = () => 1
  private regionList: () => RegionList | null | undefined = () => null

  constructor(font: UIKitFont) {
    this.buttons = new UIKitButtonOverlay(font, {
      cssUnits: true,
      style: BUTTON_STYLE,
    })
    this.segmenteds = new UIKitSegmentedOverlay(font, {
      cssUnits: true,
      style: SEGMENTED_STYLE,
    })
    this.sliders = new TappableSliderOverlay(font, {
      cssUnits: true,
      style: SLIDER_STYLE,
    })
    this.sliders.onTap = (id, value) => {
      if (id === 'slice') this.actions?.sliceMarkTap(value)
    }
    this.palette = new UIKitToolPaletteOverlay(font, {
      cssUnits: true,
      style: PALETTE_STYLE,
    })
    this.controls
      .add(this.sliders)
      .add(this.segmenteds)
      .add(this.buttons)
      .add(this.palette)
  }

  /**
   * Draw through `register` (NiiVue's registerOverlayRenderer) and take the
   * host canvas's pointer and key events. `countColorbars` says how many bars
   * NiiVue draws, which the bottom controls sit above; `regionList` where its
   * list of regions is, which they stay left of. Returns the detach function.
   */
  attach(
    host: UIKitHost,
    register: (renderer: OverlayRenderer) => () => void,
    countColorbars = this.countColorbars,
    regionList = this.regionList,
  ): () => void {
    this.host = host
    this.countColorbars = countColorbars
    this.regionList = regionList
    const unregister = register(this)
    const unwire = this.controls.attach(host)
    // Let an agent's list_controls / set_control reach these same controls.
    const unprovide = provideStageControls(() =>
      this.state && this.actions
        ? { state: this.state, actions: this.actions }
        : null,
    )
    return () => {
      unprovide()
      unwire()
      unregister()
      this.host = null
    }
  }

  /** Take the stage's state; a frame is drawn only when it has changed. */
  update(state: StageControlsState, actions: StageControlsActions): void {
    this.actions = actions
    const signature = JSON.stringify(state)
    if (signature === this.stateSignature) return
    this.state = state
    this.stateSignature = signature
    this.controls.requestRedraw()
  }

  /** Fold the tools away to show the image, or bring them back. */
  toggleTools(): void {
    if (this.paletteFolded) this.paletteFolded = false
    else this.toolsHidden = !this.toolsHidden
    this.toolsAutoFolded = false
    this.layoutSignature = ''
    this.controls.requestRedraw()
  }

  /** Fold the tools away or bring them back, as the Tools button does. */
  setToolsHidden(hidden: boolean): void {
    this.paletteFolded = false
    this.toolsHidden = hidden
    this.toolsAutoFolded = false
    this.layoutSignature = ''
    this.controls.requestRedraw()
  }

  private foldPalette(): void {
    this.paletteFolded = true
    this.layoutSignature = ''
    this.controls.requestRedraw()
  }

  /** Whether a pointer at client (CSS) coordinates is over a control. */
  isOverControl(clientX: number, clientY: number): boolean {
    const point = this.host?.clientToCanvas(clientX, clientY)
    if (!point) return false
    return this.controls.widgets.some((widget) =>
      widget.hitTest(point[0], point[1]),
    )
  }

  drawOverlay(frame: OverlayFrame): void {
    const state = this.state
    if (!state) return
    const width = frame.bounds.width / frame.dpr
    const height = frame.bounds.height / frame.dpr
    const list = this.regionList()
    const signature = `${width}x${height}x${frame.dpr}|${this.countColorbars()}|${list?.x},${list?.y},${list?.visibleRows}|${this.stateSignature}`
    if (signature !== this.layoutSignature) {
      this.layoutSignature = signature
      this.layout(state, width, height, frame)
    }
    this.controls.drawOverlay(frame)
  }

  destroy(): void {
    this.controls.destroy()
  }

  private layout(
    state: StageControlsState,
    width: number,
    height: number,
    frame: OverlayFrame,
    trimmed = false,
  ): void {
    const buttons: ButtonSpec[] = []
    const segmenteds: SegmentedSpec[] = []
    const sliders: SliderSpec[] = []
    const { isSlide = false } = state
    const firstRow = isSlide ? EDGE : rowTop()

    // View mode, top right.
    if (!isSlide)
      segmenteds.push({
        id: 'view-mode',
        x: 0,
        y: firstRow,
        segments: state.viewModes.map((mode) => ({
          value: mode.id,
          label: mode.label,
        })),
        value: state.viewMode,
        enabled: state.hasVolume,
        onChange: (value) => {
          this.segmenteds.blur()
          this.actions?.viewMode(value)
        },
      })

    // The render's look, then measure, then draw, along the top left.
    const shown = !this.toolsHidden
    const look = shown ? state.look : null
    if (look) {
      segmenteds.push({
        id: 'look',
        x: EDGE,
        y: firstRow,
        segments: look.presets.map((preset) => ({
          value: preset.id,
          label: preset.label,
        })),
        value: look.value,
        onChange: (value) => {
          this.segmenteds.blur()
          this.actions?.look(value)
        },
      })
    }
    const row: ButtonSpec[] = []
    if (state.display != null) {
      row.push(
        this.toolButton('display', 'Display', true, {
          on: state.display,
          click: () => this.actions?.display?.(),
        }),
      )
    }
    if (state.magnify !== null) {
      row.push(
        this.toolButton('magnify', 'Magnify', true, {
          on: state.magnify,
          click: () => this.actions?.magnify(),
        }),
      )
    }
    if (state.box) {
      row.push(
        this.toolButton('box', 'Box', state.box.enabled, {
          on: state.box.active,
          click: () => this.actions?.box(),
        }),
      )
      if (state.box.active) {
        row.push(
          this.toolButton('box-cut', 'Cut out', true, {
            click: () => this.actions?.cutOutBox(),
          }),
        )
      }
    }
    if (state.measure) {
      row.push(
        this.toolButton('measure', 'Measure', true, {
          on: state.measure.active,
          click: () => this.actions?.measure(),
        }),
        this.toolButton('clear-measure', 'Clear ruler', true, {
          click: () => this.actions?.clearMeasurements(),
        }),
      )
    }
    const { shapes } = state
    if (shapes) {
      row.push(
        this.toolButton('shapes', 'Shapes', true, {
          on: shapes.active,
          click: () => this.actions?.shapes(),
        }),
      )
      if (shapes.active) {
        row.push(
          this.toolButton('clear-shapes', 'Clear shapes', true, {
            click: () => this.actions?.clearShapes(),
          }),
        )
        if (state.canExport) {
          row.push(
            this.toolButton('import-svg', 'Import SVG', true, {
              click: () => this.actions?.importSVG(),
            }),
          )
        }
      }
    }
    const { draw } = state
    if (draw) {
      row.push(
        this.toolButton('draw', 'Draw', draw.enabled, {
          on: draw.active,
          click: () => this.actions?.draw(),
        }),
      )
      if (draw.active) {
        row.push(
          this.toolButton('clear-drawing', 'Clear ink', draw.hasDrawing, {
            click: () => this.actions?.clearDrawing(),
          }),
          ...(isSlide
            ? []
            : [
                this.toolButton('interpolate', 'Interpolate', draw.hasDrawing, {
                  click: () => this.actions?.interpolate(),
                }),
              ]),
          this.toolButton('trace', 'Trace', draw.hasDrawing, {
            click: () => this.actions?.trace(),
          }),
          this.toolButton('save-mask', 'Save mask', draw.hasDrawing, {
            click: () => this.actions?.saveMask(),
          }),
          this.toolButton('load-mask', 'Load mask', true, {
            click: () => this.actions?.loadMask(),
          }),
        )
      }
    }
    if (state.canExport) {
      row.push(
        this.toolButton('export-svg', 'Export SVG', true, {
          click: () => this.actions?.exportSVG(),
        }),
      )
    }
    if (draw) {
      if (draw.canSend) {
        row.push(
          this.toolButton('send', 'Send', true, {
            click: () => this.actions?.send(),
            style: { textColor: AMBER, border: AMBER },
          }),
        )
      }
    }
    if (!shown) row.length = 0
    // A short pane with the palette up keeps only the active tool; the rest
    // return when Hide folds the palette.
    if (trimmed) {
      const active = draw?.active ? 'draw' : 'shapes'
      row.splice(0, row.length, ...row.filter((spec) => spec.id === active))
    }
    row.unshift(
      this.toolButton('tools', 'Tools', true, {
        on: shown && !this.paletteFolded,
        click: () => this.toggleTools(),
      }),
    )
    buttons.push(...row)

    // The active tool's picker, under the tools.
    const picked = [
      {
        id: 'measure-tool',
        group: state.measure,
        pick: this.actions?.measureTool,
      },
    ].find((candidate) => shown && candidate.group?.active)
    if (picked?.group) {
      segmenteds.push({
        id: picked.id,
        x: 0,
        y: 0,
        segments: picked.group.tools.map((tool) => ({
          value: tool.id,
          label: tool.label,
        })),
        value: picked.group.tool,
        onChange: (value) => {
          this.segmenteds.blur()
          picked.pick?.(value)
        },
      })
    }

    // The pen's colors and brush sizes (or the wand's settings), under that.
    // Drawing and shapes get the tool palette, bottom centre, instead.
    const drawing = shown && draw?.active ? draw : null
    const shaping = shown && shapes?.active ? shapes : null
    const tooling = drawing ?? shaping
    if (!tooling) this.paletteFolded = false
    const toolPalette = tooling && !this.paletteFolded ? state.palette : null
    const palette = shown && !tooling ? state.palette : null
    if (toolPalette) {
      // Next to the thumb: the Tools button brings the palette back.
      const hide = { id: 'hide', label: 'Hide' }
      const spec = {
        x: 0,
        y: 0,
        maxWidth: width - 2 * EDGE,
        actions: drawing
          ? [
              {
                id: 'undo',
                label: 'Undo',
                icon: 'undo' as const,
                enabled: drawing.canUndo ?? drawing.hasDrawing,
              },
              hide,
            ]
          : [
              {
                id: 'undo',
                label: 'Undo',
                icon: 'undo' as const,
                enabled: shapes?.canUndo ?? true,
              },
              {
                id: 'redo',
                label: 'Redo',
                icon: 'redo' as const,
                enabled: shapes?.canRedo ?? true,
              },
              hide,
            ],
        tools:
          tooling?.tools.map((tool) => ({
            id: tool.id,
            label: tool.label,
            look: TOOL_LOOKS[tool.id] ?? ('pen' as const),
          })) ?? [],
        tool: tooling?.tool ?? '',
        colors: toolPalette.colors.map((color) => ({
          id: String(color.value),
          label: color.name,
          color: hexColor(color.css),
        })),
        color: String(toolPalette.penValue),
        widths: toolPalette.sizes.map((size) => ({
          id: String(size.size),
          label: size.name,
        })),
        width: String(toolPalette.brushSize),
        // A pick leaves focus on the palette, which would keep the arrow keys.
        onTool: (id: string) => {
          this.palette.blur()
          if (drawing) this.actions?.drawTool(id)
          else this.actions?.shapeTool(id)
        },
        onColor: (id: string) => {
          this.palette.blur()
          this.actions?.pen(Number(id))
        },
        onWidth: (id: string) => {
          this.palette.blur()
          this.actions?.brush(Number(id))
        },
        onAction: (id: string) => {
          this.palette.blur()
          if (id === 'hide') {
            if (this.paletteCrowds) this.foldPalette()
            else this.toggleTools()
          } else if (drawing) this.actions?.undo()
          else if (id === 'undo') this.actions?.shapeUndo()
          else this.actions?.shapeRedo()
        },
      }
      if (this.palette.isShown) this.palette.update(spec)
      else this.palette.show(spec)
    } else {
      this.palette.hide()
    }
    if (palette) {
      for (const color of palette.colors) {
        const fill = hexColor(color.css)
        const on = !palette.eraser && palette.penValue === color.value
        buttons.push({
          id: `pen-${color.value}`,
          label: '',
          x: 0,
          y: 0,
          width: SWATCH,
          height: SWATCH,
          style: {
            fill: [fill[0], fill[1], fill[2], on ? 1 : 0.7],
            hoverFill: fill,
            pressedFill: fill,
            border: on ? INK : AMBER_LINE,
            borderWidth: on ? 2 : 1,
          },
          onClick: () => this.actions?.pen(color.value),
        })
      }
      if (palette.sizes.length > 0) {
        segmenteds.push({
          id: 'brush',
          x: 0,
          y: 0,
          segments: palette.sizes.map((size) => ({
            value: String(size.size),
            label: size.name,
          })),
          value: String(palette.brushSize),
          onChange: (value) => {
            this.segmenteds.blur()
            this.actions?.brush(Number(value))
          },
        })
      }
    }
    const levels = shown ? state.levels : null
    if (levels) {
      segmenteds.push({
        id: 'levels',
        x: 0,
        y: 0,
        segments: levels.items.map((level) => ({
          value: level.id,
          label: level.label,
        })),
        value: levels.value,
        onChange: (value) => {
          this.segmenteds.blur()
          this.actions?.level(value)
        },
      })
    }
    const magnifyZoom = shown ? state.magnifyZoom : null
    if (magnifyZoom !== null) {
      sliders.push({
        id: 'magnify-zoom',
        label: 'Zoom',
        x: 0,
        y: 0,
        width: WAND_SLIDER,
        // The lens's own pinch range.
        min: 1.5,
        max: 10,
        step: 0.1,
        value: magnifyZoom,
        showValue: true,
        format: (value) => `${value.toFixed(1)}×`,
        onInput: (value) => this.actions?.magnifyZoom(value),
      })
    }
    const wand = shown ? state.wand : null
    if (wand) {
      sliders.push({
        id: 'wand-tolerance',
        label: 'Tolerance',
        x: 0,
        y: 0,
        width: WAND_SLIDER,
        min: 0.01,
        max: 0.5,
        step: 0.01,
        value: wand.tolerance,
        showValue: true,
        format: (value) => `${Math.round(value * 100)}%`,
        onInput: (value) => this.actions?.wandTolerance(value),
      })
      if (!isSlide)
        segmenteds.push({
          id: 'wand-scope',
          x: 0,
          y: 0,
          segments: WAND_SCOPES.map((scope) => ({ ...scope })),
          value: wand.volume ? 'volume' : 'slice',
          onChange: (value) => {
            this.segmenteds.blur()
            this.actions?.wandVolume(value === 'volume')
          },
        })
    }

    // The slice slider, docked above the colorbar.
    const clearance = overlayClearance(
      frame.bounds.width,
      frame.bounds.height,
      frame.dpr,
      this.countColorbars(),
    )
    // The canvas width a control has at this height: up to the region list where
    // the list reaches it. NiiVue's backing is half a margin outside the text.
    const list = this.regionList()
    const widthAt = (top: number, controlHeight = CONTROL_HEIGHT): number => {
      if (!list) return width
      const pad = list.margin / 2
      const listTop = (list.y - pad) / frame.dpr
      const listBottom =
        (list.y + list.visibleRows * list.pitch - list.gap + pad) / frame.dpr
      return top < listBottom && top + controlHeight > listTop
        ? (list.x + pad) / frame.dpr
        : width
    }
    const placeBadge = (floor: number): void => {
      this.badgeFloor = floor
      this.regionListInset = width - widthAt(height - floor - CONTROL_HEIGHT)
    }
    placeBadge(clearance.colorbar)
    const { slice } = state
    if (slice) {
      const max = slice.max
      sliders.push({
        id: 'slice',
        label: slice.label,
        x: 0,
        y: 0,
        width: Math.min(560, width * 0.82),
        min: 0,
        max,
        step: 1,
        value: slice.value,
        // UIKit's default mark red is the first pen's, so it reads as "drawing here".
        marks: slice.marks,
        showValue: true,
        format: (value) => `${value + 1} / ${max + 1}`,
        onInput: (value) => this.actions?.slice(value),
      })
    }

    const planes = state.planes ?? []
    for (const { axis, label, value, max } of planes) {
      sliders.push({
        id: `slice-${axis}`,
        label,
        x: 0,
        y: 0,
        width: 160,
        min: 0,
        max,
        step: 1,
        value,
        showValue: true,
        format: (index) => `${index + 1} / ${max + 1}`,
        onInput: (index) => this.actions?.planeSlice(axis, index),
      })
    }

    // The clip planes and the active one's depth, in the same place.
    const { clip } = state
    if (clip) {
      segmenteds.push({
        id: 'clip-planes',
        x: 0,
        y: 0,
        segments: clip.planes.map((plane) => ({
          value: plane.id,
          label: plane.label,
        })),
        value: clip.activeId,
        onChange: (value) => {
          this.segmenteds.blur()
          this.actions?.clipPlane(value)
        },
      })
      const plane = clip.slider
      sliders.push({
        id: 'clip-depth',
        label: plane ? `${plane.label} clip` : 'Clip',
        x: 0,
        y: 0,
        width: 120,
        min: -1,
        max: 1,
        step: 0.02,
        value: plane?.depth ?? 0,
        enabled: plane !== null,
        showValue: plane !== null,
        format: (value) => value.toFixed(2),
        onInput: (value) => {
          if (plane) this.actions?.clipDepth(plane.id, value)
        },
      })
    }

    this.reconcile(buttons, segmenteds, sliders)

    // A segmented control can't wrap, so one wider than the stage (a tool
    // picker in a phone's pane) squeezes its segments to fit.
    const fitWidth = width - 2 * EDGE
    for (const spec of segmenteds) {
      const layout = this.segmenteds.getLayout(spec.id)
      if (!layout || layout.width <= fitWidth) continue
      const faces = layout.segments.length * (layout.segments[0]?.width ?? 0)
      const inset = layout.width - faces
      this.segmenteds.updateSegmented(spec.id, {
        segmentWidth: Math.floor((fitWidth - inset) / spec.segments.length),
      })
    }

    // Positions, now the auto-sized controls have measured themselves.
    const modes = this.segmenteds.getLayout('view-mode')
    const modesRight = width - (SHORT_TOUCH?.matches ? VIEWER_BUTTONS : EDGE)
    if (modes) {
      this.segmenteds.updateSegmented('view-mode', {
        x: Math.max(EDGE, modesRight - modes.width),
      })
    }
    const lookWidth = look ? (this.segmenteds.getLayout('look')?.width ?? 0) : 0
    const buttonWidth = (spec: (typeof row)[number]): number =>
      this.buttons.getLayout(spec.id)?.width ?? 0
    const gapBefore = (spec: (typeof row)[number]): number =>
      GROUP_STARTS.has(spec.id) || row[0] === spec || row[1] === spec
        ? GROUP_GAP
        : GAP
    const right = (top: number): number => widthAt(top) - EDGE
    const rowEnd = { x: EDGE + lookWidth, y: 0 }
    for (const spec of row) flow(rowEnd, buttonWidth(spec), gapBefore(spec))
    if (shown) this.toolRowWidth = rowEnd.x + EDGE
    const crowded = this.toolRowWidth > width
    const narrowed =
      crowded && !this.toolsCrowded && shown && !tooling && !picked
    const widened = !crowded && this.toolsAutoFolded
    this.toolsCrowded = crowded
    if (narrowed || widened) {
      this.toolsHidden = narrowed
      this.toolsAutoFolded = narrowed
      this.layout(state, width, height, frame)
      return
    }
    // A row that would run into the view modes (a narrow pane) drops below
    // them, and wraps where even the full width is too narrow (a phone).
    const modesLeft = modesRight - (modes?.width ?? 0)
    const rowY =
      modes && rowEnd.x + GROUP_GAP > modesLeft ? topClearance() : firstRow
    const tools = { x: EDGE + lookWidth, y: rowY }
    for (const spec of row) {
      this.buttons.updateButton(
        spec.id,
        flow(tools, buttonWidth(spec), gapBefore(spec), right),
      )
    }
    if (look) this.segmenteds.updateSegmented('look', { x: EDGE, y: rowY })
    let nextY = tools.y + CONTROL_HEIGHT + ROW_GAP
    if (picked) {
      this.segmenteds.updateSegmented(picked.id, { x: EDGE, y: nextY })
      nextY += CONTROL_HEIGHT + ROW_GAP
    }
    if (levels) {
      this.segmenteds.updateSegmented('levels', { x: EDGE, y: nextY })
      nextY += CONTROL_HEIGHT + ROW_GAP
    }
    if (magnifyZoom !== null) {
      const sliderHeight =
        this.sliders.getLayout('magnify-zoom')?.height ?? CONTROL_HEIGHT
      this.sliders.updateSlider('magnify-zoom', {
        x: EDGE,
        y: nextY + (CONTROL_HEIGHT - sliderHeight) / 2,
      })
      nextY += CONTROL_HEIGHT + ROW_GAP
    }
    // The pen's settings wrap like the tool row: a phone can't fit them in one.
    const settings = { x: EDGE, y: nextY }
    if (palette) {
      for (const color of palette.colors) {
        this.buttons.updateButton(
          `pen-${color.value}`,
          flow(settings, SWATCH, GAP, right),
        )
      }
      if (palette.sizes.length > 0) {
        const brushWidth = this.segmenteds.getLayout('brush')?.width ?? 0
        this.segmenteds.updateSegmented(
          'brush',
          flow(settings, brushWidth, GROUP_GAP, right),
        )
      }
    }
    if (wand) {
      const sliderHeight =
        this.sliders.getLayout('wand-tolerance')?.height ?? CONTROL_HEIGHT
      const at = flow(settings, WAND_SLIDER, GROUP_GAP, right)
      this.sliders.updateSlider('wand-tolerance', {
        x: at.x,
        y: at.y + (CONTROL_HEIGHT - sliderHeight) / 2,
      })
      const scope = this.segmenteds.getLayout('wand-scope')
      if (scope)
        this.segmenteds.updateSegmented(
          'wand-scope',
          flow(settings, scope.width, GROUP_GAP, right),
        )
    }
    // A short pane can't fit the tools above the bottom controls: they give
    // way while the tools are shown, and return when the tools fold away.
    const stackBottom =
      settings.x > EDGE ? settings.y + CONTROL_HEIGHT : nextY - ROW_GAP
    this.toolsBottom = stackBottom
    const bottom = height - (isSlide ? SLIDE_BAR : clearance.colorbar + 8)
    // The palette sits above the slice slider, which gives way first.
    let floor = bottom
    if (slice) {
      const layout = this.sliders.getLayout('slice')
      const sliderHeight = layout?.height ?? CONTROL_HEIGHT
      const top = bottom - sliderHeight
      const free = widthAt(top, sliderHeight)
      const sliderWidth = Math.min(560, free * 0.82)
      const size = this.palette.measure()
      const above = size ? size.height + size.reach + MIN_VIEW : 0
      if (stackBottom + ROW_GAP > top - above) {
        this.sliders.removeSlider('slice')
      } else {
        this.sliders.updateSlider('slice', {
          x: (free - sliderWidth) / 2,
          y: top,
          width: sliderWidth,
        })
        floor = top - ROW_GAP
      }
    }
    const size = this.palette.measure()
    if (size) {
      this.palette.update({
        x: (width - size.width) / 2,
        y: floor - size.height,
      })
    }
    this.paletteCrowds =
      trimmed ||
      (size !== null &&
        stackBottom + MIN_VIEW + size.reach > floor - size.height)
    if (this.paletteCrowds && !trimmed) {
      this.layout(state, width, height, frame, true)
      return
    }
    const besideCube = (free: number): number => free - 2 * clearance.cube - 24
    if (planes.length > 0) {
      const sliderHeight =
        this.sliders.getLayout(`slice-${planes[0].axis}`)?.height ??
        CONTROL_HEIGHT
      const step = sliderHeight + ROW_GAP
      const stackTop = bottom - sliderHeight - (planes.length - 1) * step
      // Side by side where each gets a usable track, else stacked. A pane too
      // short for the stack takes tracks just wide enough for their labels.
      const minTrack = stackBottom + ROW_GAP > stackTop ? 110 : 140
      const isRow =
        besideCube(widthAt(bottom - sliderHeight, sliderHeight)) >=
        planes.length * (minTrack + GROUP_GAP)
      const top = isRow ? bottom - sliderHeight : stackTop
      const free = widthAt(top, bottom - top)
      const total = Math.max(160, Math.min(isRow ? 840 : 560, besideCube(free)))
      const sliderWidth = isRow
        ? (total - (planes.length - 1) * GROUP_GAP) / planes.length
        : total
      const fits = stackBottom + ROW_GAP <= top
      planes.forEach(({ axis }, index) => {
        const id = `slice-${axis}`
        if (!fits) this.sliders.removeSlider(id)
        else
          this.sliders.updateSlider(id, {
            x:
              (free - total) / 2 +
              (isRow ? index * (sliderWidth + GROUP_GAP) : 0),
            y: top + (isRow ? 0 : index * step),
            width: sliderWidth,
          })
      })
    }
    if (clip) {
      const chips = this.segmenteds.getLayout('clip-planes')
      const chipsWidth = chips?.width ?? 0
      const sliderLayout = this.sliders.getLayout('clip-depth')
      const rowHeight = Math.max(
        chips?.height ?? CONTROL_HEIGHT,
        sliderLayout?.height ?? CONTROL_HEIGHT,
      )
      const totalIn = (free: number): number =>
        Math.max(160, Math.min(560, besideCube(free)))
      // The slider goes under the chips where the two don't fit side by side.
      const rowFree = widthAt(bottom - rowHeight, rowHeight)
      const isRow =
        (rowFree - totalIn(rowFree)) / 2 + chipsWidth + GROUP_GAP + 80 <=
        rowFree
      const top = bottom - rowHeight - (isRow ? 0 : rowHeight + ROW_GAP)
      const free = widthAt(top, bottom - top)
      const total = totalIn(free)
      const left = (free - total) / 2
      if (stackBottom + ROW_GAP > top) {
        this.segmenteds.removeSegmented('clip-planes')
        this.sliders.removeSlider('clip-depth')
        return
      }
      placeBadge(height - top)
      this.segmenteds.updateSegmented('clip-planes', {
        x: isRow ? left : (free - chipsWidth) / 2,
        y: top + (rowHeight - (chips?.height ?? rowHeight)) / 2,
      })
      this.sliders.updateSlider('clip-depth', {
        x: isRow ? left + chipsWidth + GROUP_GAP : left,
        y:
          bottom -
          rowHeight +
          (rowHeight - (sliderLayout?.height ?? rowHeight)) / 2,
        width: isRow ? Math.max(80, total - chipsWidth - GROUP_GAP) : total,
      })
    }
  }

  private toolButton(
    id: string,
    label: string,
    enabled: boolean,
    options: {
      on?: boolean
      click: () => void
      style?: Partial<ButtonStyle>
    },
  ): ButtonSpec {
    return {
      id,
      label,
      x: 0,
      y: 0,
      height: CONTROL_HEIGHT,
      enabled,
      style: options.on ? BUTTON_ON : options.style,
      onClick: () => {
        // Leave the keyboard to the viewer (arrows page slices).
        this.buttons.blur()
        options.click()
      },
    }
  }

  // Add, patch or remove each control so one being pressed or dragged keeps
  // its state. A slider being dragged keeps its value too: it is the source.
  private reconcile(
    buttons: readonly ButtonSpec[],
    segmenteds: readonly SegmentedSpec[],
    sliders: readonly SliderSpec[],
  ): void {
    const buttonIds = new Set(buttons.map((spec) => spec.id))
    for (const id of this.buttons.ids) {
      if (!buttonIds.has(id)) this.buttons.removeButton(id)
    }
    const existingButtons = new Set(this.buttons.ids)
    for (const spec of buttons) {
      if (existingButtons.has(spec.id)) {
        const { id, ...patch } = spec
        // A spec without a style override clears the last one.
        this.buttons.updateButton(id, { ...patch, style: spec.style ?? {} })
      } else {
        this.buttons.addButton(spec)
      }
    }

    const segmentedIds = new Set(segmenteds.map((spec) => spec.id))
    for (const id of this.segmenteds.ids) {
      if (!segmentedIds.has(id)) this.segmenteds.removeSegmented(id)
    }
    const existingSegmenteds = new Set(this.segmenteds.ids)
    for (const spec of segmenteds) {
      if (existingSegmenteds.has(spec.id)) {
        const { id, value, ...patch } = spec
        // Drop a squeeze from a narrower stage; layout re-applies it if needed.
        this.segmenteds.updateSegmented(id, {
          segmentWidth: undefined,
          ...patch,
        })
        this.segmenteds.setValue(id, value)
      } else {
        this.segmenteds.addSegmented(spec)
      }
    }

    const sliderIds = new Set(sliders.map((spec) => spec.id))
    for (const id of this.sliders.ids) {
      if (!sliderIds.has(id)) this.sliders.removeSlider(id)
    }
    const existingSliders = new Set(this.sliders.ids)
    for (const spec of sliders) {
      if (existingSliders.has(spec.id)) {
        const { id, value, ...patch } = spec
        this.sliders.updateSlider(id, patch)
        if (!this.sliders.isDragging) this.sliders.setValue(id, value)
      } else {
        this.sliders.addSlider(spec)
      }
    }
  }
}

/**
 * How far NiiVue's colorbar reaches up from the bottom, and how wide its
 * orientation cube is, in CSS pixels, so the bottom controls stay clear of
 * both. NiiVue exposes neither, so this mirrors its layout math:
 * colorbarTotalHeight (packages/niivue/src/view/NVColorbar.ts: default margin
 * 20, heightRatio 1.2 and gap 16, one more bar a row per 42 bar heights of
 * width; font the larger of calculateFontSizePx in NVFont.ts, at the default
 * size and scale, and estimateFontSize in NVUILayout.ts, which ignores the
 * density) and orientCubePosition (NVUILayout.ts: size 5% of the tile, centred
 * 1.8 sizes in). Width and height are device pixels.
 */
export function overlayClearance(
  width: number,
  height: number,
  density: number,
  colorbars: number,
): { colorbar: number; cube: number } {
  const fontAt = (scale: number) =>
    13 * scale * Math.max((width * height) / scale ** 2 / (800 * 600), 1) ** 0.4
  const fontSize = Math.max(fontAt(density), fontAt(1))
  const barHeight = Math.ceil(1.2 * fontSize)
  const columns = Math.floor(width / barHeight / 42) + 1
  const rows = Math.max(1, Math.ceil(colorbars / columns))
  const colorbar =
    20 +
    rows * barHeight +
    (rows - 1) * 16 +
    Math.ceil(0.7 * fontSize + Math.max(1, 0.1 * fontSize))
  const cubeEdge = 2.8 * 0.05 * Math.min(width, height - colorbar)
  return {
    colorbar: Math.ceil(colorbar / density),
    cube: Math.ceil(Math.max(0, cubeEdge) / density),
  }
}

/**
 * Places a control `width` wide `gap` after the last one at `at` (none at a
 * row's start, x === EDGE), wrapping to a new row where it would cross
 * `right` (by height); moves `at` past it and returns its position.
 */
function flow(
  at: { x: number; y: number },
  width: number,
  gap: number,
  right: (top: number) => number = () => Number.POSITIVE_INFINITY,
): { x: number; y: number } {
  let x = at.x === EDGE ? EDGE : at.x + gap
  if (x > EDGE && x + width > right(at.y)) {
    x = EDGE
    at.y += CONTROL_HEIGHT + ROW_GAP
  }
  at.x = x + width
  return { x, y: at.y }
}

export function hexColor(css: string): RGBA {
  const value = Number.parseInt(css.slice(1), 16)
  return [
    ((value >> 16) & 255) / 255,
    ((value >> 8) & 255) / 255,
    (value & 255) / 255,
    1,
  ]
}
