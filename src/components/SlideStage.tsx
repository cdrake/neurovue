import {
  createSlideView,
  DRAG_MODE,
  formatSlideSample,
  type NVSlide,
  type NVSlideAttribution,
  type SlideDrawing,
  type SlideView,
} from '@niivue/niivue'
import {
  attachSlideChannelPanel,
  attachSlideMinimap,
  attachSlidePlaneControl,
} from '@niivue/niivue/uikit'
import { clientToCanvas, UIKitMagnifierOverlay } from '@niivue/uikit'
import { LoaderCircle, X } from 'lucide-react'
import {
  type JSX,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { isTap } from '../domain/blockPick'
import { thumbnailPng } from '../domain/bundle'
import type { Backend } from '../domain/desktop'
import {
  DRAW_SIZES,
  DRAW_TOOLS,
  type DrawToolId,
  LONG_PRESS_MS,
  PICK_RADIUS,
} from '../domain/drawTools'
import { listenToPencil, pencilFeedback } from '../domain/pencil'
import { pickNifti, pickSVG, saveFile } from '../domain/saveFile'
import {
  maskFile,
  readMask,
  shapesFromSVG,
  slideSVG,
  traceInk,
} from '../domain/slideFiles'
import { SlideInk } from '../domain/slideInk'
import { SlideShapeLayer } from '../domain/slideShapeLayer'
import {
  type DrawnShape,
  type SlideShape,
  SlideShapeHistory,
} from '../domain/slideShapes'
import {
  applySlideDisplay,
  frameViewport,
  openSlideUrl,
  type SlideFrame,
  slideDisplay,
  slideFrame,
  slideName,
} from '../domain/slides'
import {
  DRAW_COLORS,
  SLIDE_BAR,
  StageControls,
  type StageControlsActions,
  type StageControlsState,
} from '../domain/stageControls'
import { pastedSVG } from '../domain/svgImport'
import { loadUIKitFont } from '../domain/uikitLayer'
import { useToolKeys } from '../hooks/useToolKeys'
import { isEditableTarget } from './ControlsHelp'
import { ShapeLabelMenu } from './ShapeLabelMenu'
import { StageControlsMirror } from './StageControlsMirror'

const SHAPE_TOOLS = [
  { id: 'freehand', label: 'Free' },
  { id: 'polygon', label: 'Polygon' },
  { id: 'rectangle', label: 'Rect' },
  { id: 'ellipse', label: 'Ellipse' },
  { id: 'arrow', label: 'Arrow' },
  // NiiVue's labelled point.
  { id: 'text', label: 'Text' },
] as const
type ShapeTool = (typeof SHAPE_TOOLS)[number]['id']

const MEASURE_TOOLS = [
  { id: 'line', label: 'Line' },
  { id: 'rectangle', label: 'Rect' },
  { id: 'ellipse', label: 'Ellipse' },
  { id: 'circle', label: 'Circle' },
  { id: 'bidirectional', label: 'Bidir' },
] as const
type MeasureTool = (typeof MEASURE_TOOLS)[number]['id']

const ERROR_MS = 6000
// The overview gives way to the tools below this width, and to a tiny pane.
const MINIMAP_BESIDE_TOOLS = 1200
const MINIMAP_LEAST = { width: 360, height: 300 }

/** What was drawn on a slide, kept while the app is open. */
export interface SlideWork {
  shapes: SlideShape[]
  drawing: SlideDrawing | null
}

export interface SlideCapture {
  frame(): SlideFrame | null
  thumbnail(): Promise<Blob>
}

/** A slide on show and what is drawn over it. */
interface LiveSlide {
  view: SlideView
  slide: NVSlide
  history: SlideShapeHistory
  ink: SlideInk
  /** These two wait for the font. */
  controls: StageControls | null
  lens: UIKitMagnifierOverlay | null
  /** Hides the controls and lens from a picture. */
  isCapturing: boolean
  dragMode: DRAG_MODE
}

type ShapeMenu = {
  id: string
  x: number
  y: number
  text: string
  isText: boolean
  /** Just placed, so left empty it goes. */
  isNew: boolean
  /** Null for a measurement: those are all red. */
  pen: number | null
}

const nothing = (): void => {}

// A 2D microscopy slide (OME-Zarr or Deep Zoom) on its own canvas, streamed
// tile by tile, with the scan viewer's controls. Pan by drag, zoom by pinch or
// wheel (NVSlideController). Opens on `frame` when given (a saved view), else
// fits the slide; `captureRef` reads the view on show and its picture, for a
// save. With a tool on, a drag draws; two fingers, the wheel or the right
// button still move. `workRef` keeps what is drawn on each slide, by URL.
export function SlideStage({
  backend,
  url,
  frame,
  captureRef,
  workRef,
  onClose,
}: {
  backend: Backend
  url: string
  frame: SlideFrame | null
  captureRef: RefObject<SlideCapture | null>
  workRef: RefObject<Map<string, SlideWork>>
  onClose: () => void
}): JSX.Element {
  const stageRef = useRef<HTMLElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const valueRef = useRef<HTMLSpanElement>(null)
  const displayRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [attribution, setAttribution] = useState<NVSlideAttribution | null>(
    null,
  )
  const [loading, setLoading] = useState(true)
  const [live, setLive] = useState<LiveSlide | null>(null)
  const [mode, setMode] = useState<'measure' | 'shapes' | 'draw' | null>(null)
  const [pen, setPen] = useState(1)
  const [shapeTool, setShapeTool] = useState<ShapeTool>('freehand')
  const [measureTool, setMeasureTool] = useState<MeasureTool>('line')
  const [drawTool, setDrawTool] = useState<DrawToolId>('pen')
  const [brushSize, setBrushSize] = useState<number>(DRAW_SIZES[1].size)
  const [wandTolerance, setWandTolerance] = useState(0.1)
  const [isDisplayOpen, setIsDisplayOpen] = useState(false)
  const [isMagnifying, setIsMagnifying] = useState(false)
  const isMagnifyingRef = useRef(false)
  isMagnifyingRef.current = isMagnifying
  const [magnifyZoom, setMagnifyZoom] = useState(3)
  const [menu, setMenu] = useState<ShapeMenu | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  // The shapes and ink change in place; this redraws what shows their state.
  const [, setRevision] = useState(0)
  const lastPressRef = useRef({ x: 0, y: 0 })

  const openMenu = useCallback((shape: DrawnShape, isNew: boolean): void => {
    const box = stageRef.current?.getBoundingClientRect()
    if (!box) return
    setMenu({
      id: shape.id,
      x: lastPressRef.current.x - box.left,
      y: lastPressRef.current.y - box.top,
      text: shape.label,
      isText: shape.tool === 'point',
      isNew,
      pen: shape.isMeasure ? null : shape.pen,
    })
  }, [])

  useEffect(() => {
    // A canvas per slide, outside React: a failed WebGPU start swaps it for a
    // fresh one, which cleanup must find and remove.
    const host = hostRef.current
    if (!host) return
    const canvas = document.createElement('canvas')
    canvas.className = 'nv-slide-canvas'
    host.append(canvas)
    const abort = new AbortController()
    let slide: NVSlide | null = null
    let opened: SlideView | null = null
    const releases: (() => void)[] = []
    let pending = frame
    setError(null)
    setAttribution(null)
    setLoading(true)
    void (async () => {
      try {
        slide = await openSlideUrl(url, abort.signal)
        if (abort.signal.aborted) return slide.dispose()
        const shown = slide
        opened = await createSlideView(canvas, {
          backend,
          slide,
          // SlideShapeLayer draws the shapes.
          controllerOverlay: false,
          // After the first fit, so the saved view wins; once, so later
          // resizes keep what's on show.
          onBeforeRender: (screen) => {
            if (!pending || screen.widthCss <= 0 || screen.heightCss <= 0)
              return
            shown.setViewport(frameViewport(pending, screen))
            pending = null
          },
        })
        if (abort.signal.aborted) {
          opened.destroy()
          return opened.canvas.remove()
        }
        const view = opened
        const { controller } = view
        if (!controller) return
        if (frame) applySlideDisplay(shown, frame)
        const kept = workRef.current.get(url)
        const work: SlideWork = {
          shapes: kept?.shapes ?? [],
          drawing: kept?.drawing ?? null,
        }
        const keep = (patch: Partial<SlideWork>): void => {
          workRef.current.set(url, Object.assign(work, patch))
          setRevision((revision) => revision + 1)
        }
        const ink = new SlideInk(view, shown, work.drawing, {
          change: () => keep({ drawing: ink.painting }),
          pencil: (at) => pencilFeedback('path', at),
          error: setNotice,
        })
        const history = new SlideShapeHistory(
          controller.annotations,
          work.shapes,
          () => {
            keep({ shapes: history.shapes })
            view.requestRender()
          },
          (shape) => {
            if (shape.tool === 'point') openMenu(shape, true)
          },
        )
        const layer = new SlideShapeLayer(view, history)
        releases.push(
          () => layer.destroy(),
          () => ink.destroy(),
        )
        const next: LiveSlide = {
          view,
          slide: shown,
          history,
          ink,
          controls: null,
          lens: null,
          isCapturing: false,
          dragMode: controller.primaryDragMode,
        }
        setLive(next)
        loadUIKitFont()
          .then((font) => {
            if (abort.signal.aborted) return
            layer.setFont(font)
            const controls = new StageControls(font)
            // Under the controls, so the lens never covers them.
            const lens = new UIKitMagnifierOverlay({
              // A press puts the lens away and unwires it: wire it again,
              // idle, for the next time it is turned on.
              onExit: () => {
                isMagnifyingRef.current = false
                setIsMagnifying(false)
                unwireLens = wireLens()
              },
            })
            const uikitHost = {
              canvas: view.canvas,
              clientToCanvas: (x: number, y: number) =>
                clientToCanvas(view.canvas, x, y),
              drawScene: () => view.requestRender(),
            }
            const wireLens = (): (() => void) =>
              lens.attach({
                ...uikitHost,
                // Over a control the pointer counts as off the canvas, so the
                // press reaches the control, not the lens.
                clientToCanvas: (x, y) =>
                  isMagnifyingRef.current && !controls.isOverControl(x, y)
                    ? uikitHost.clientToCanvas(x, y)
                    : null,
              })
            let unwireLens = wireLens()
            let toolsBottom = 0
            const removeLens = view.addOverlay({
              drawOverlay: (drawn) => {
                if (next.isCapturing) return
                lens.drawOverlay(drawn)
                setMagnifyZoom(lens.zoom)
              },
            })
            const detachControls = controls.attach(uikitHost, (renderer) =>
              view.addOverlay({
                drawOverlay: (drawn) => {
                  if (next.isCapturing) return
                  renderer.drawOverlay(drawn)
                  if (controls.toolsBottom === toolsBottom) return
                  toolsBottom = controls.toolsBottom
                  stageRef.current?.style.setProperty(
                    '--tools-bottom',
                    `${toolsBottom}px`,
                  )
                },
              }),
            )
            releases.push(() => {
              detachControls()
              controls.destroy()
              unwireLens()
              removeLens()
              lens.destroy()
            })
            next.controls = controls
            next.lens = lens
            setRevision((revision) => revision + 1)
          })
          .catch((cause: unknown) =>
            console.error('[neurovue] uikit font failed to load', cause),
          )
        captureRef.current = {
          frame: () => ({
            ...slideFrame(shown.viewport, view.screen()),
            ...slideDisplay(shown),
          }),
          thumbnail: async () => {
            next.isCapturing = true
            hideMinimapRef.current?.()
            try {
              view.renderNow()
              return await thumbnailPng(view.canvas)
            } finally {
              next.isCapturing = false
              showMinimapRef.current?.()
              view.requestRender()
            }
          },
        }
        setAttribution(shown.manifest.attribution ?? null)
      } catch (cause) {
        if (!abort.signal.aborted)
          setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        if (!abort.signal.aborted) setLoading(false)
      }
    })()
    return () => {
      abort.abort()
      captureRef.current = null
      hideMinimapRef.current?.()
      for (const release of releases.reverse()) release()
      setLive(null)
      setMenu(null)
      // The view disposes the slide it shows.
      if (opened) opened.destroy()
      else slide?.dispose()
      ;(opened?.canvas ?? canvas).remove()
    }
  }, [backend, url, frame, captureRef, workRef, openMenu])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const observer = new ResizeObserver(() =>
      setSize({ width: stage.clientWidth, height: stage.clientHeight }),
    )
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const controller = live?.view.controller
    if (!live || !controller) return
    const { history, ink } = live
    controller.annotationTool =
      mode === 'measure'
        ? measureTool
        : mode === 'shapes'
          ? shapeTool === 'text'
            ? 'point'
            : shapeTool
          : null
    history.isMeasuring = mode === 'measure'
    // Measurements are red, as on a scan.
    history.pen = mode === 'measure' ? 1 : pen
    ink.tool = mode === 'draw' ? drawTool : null
    ink.pen = pen
    ink.size = brushSize
    ink.tolerance = wandTolerance
    controller.primaryDragMode =
      mode === 'draw' ? DRAG_MODE.none : live.dragMode
    if (ink.tool === 'wand') ink.warmWand()
  }, [
    live,
    mode,
    shapeTool,
    measureTool,
    pen,
    drawTool,
    brushSize,
    wandTolerance,
  ])

  // Presses the slide's own listeners must not see first: which pointers
  // draw, and a hold or right-click on a shape.
  useEffect(() => {
    const host = hostRef.current
    if (!host || !live) return
    const { view, slide, history, ink } = live
    let press: { x: number; y: number; id: number } | null = null
    let timer = 0
    function open(at: { x: number; y: number }): void {
      const box = view.canvas.getBoundingClientRect()
      const shape = history.pick(
        slide.screenToSlide(at.x - box.left, at.y - box.top, view.screen()),
        PICK_RADIUS / slide.viewport.scale,
        mode === 'measure',
      )
      if (!shape) return
      // The hold began a drag or a new shape.
      view.controller?.cancelGesture()
      lastPressRef.current = at
      openMenu(shape, false)
    }
    function onDown(event: PointerEvent): void {
      window.clearTimeout(timer)
      press = null
      if (mode === 'draw' && view.controller) {
        if (event.pointerType === 'touch' && ink.isPencilDown) {
          event.stopPropagation()
          return
        }
        // A palm already resting was panning.
        if (event.pointerType === 'pen') view.controller.cancelGesture()
        if (event.isPrimary)
          view.controller.primaryDragMode = ink.isPanning(event)
            ? DRAG_MODE.pan
            : DRAG_MODE.none
      }
      if (mode !== 'shapes' && mode !== 'measure') return
      const at = { x: event.clientX, y: event.clientY }
      if (live?.controls?.isOverControl(at.x, at.y)) return
      const isMouse = event.pointerType === 'mouse'
      if (isMouse ? event.button !== 2 : !event.isPrimary) return
      press = { ...at, id: event.pointerId }
      if (!isMouse)
        timer = window.setTimeout(() => {
          press = null
          open(at)
        }, LONG_PRESS_MS)
    }
    function onMove(event: PointerEvent): void {
      if (!press || event.pointerId !== press.id) return
      if (isTap(press, { x: event.clientX, y: event.clientY })) return
      window.clearTimeout(timer)
      press = null
    }
    function onUp(event: PointerEvent): void {
      const at = { x: event.clientX, y: event.clientY }
      lastPressRef.current = at
      window.clearTimeout(timer)
      if (press && event.pointerType === 'mouse' && isTap(press, at)) open(at)
      press = null
    }
    const options = { capture: true }
    host.addEventListener('pointerdown', onDown, options)
    window.addEventListener('pointermove', onMove, options)
    window.addEventListener('pointerup', onUp, options)
    window.addEventListener('pointercancel', onUp, options)
    return () => {
      window.clearTimeout(timer)
      host.removeEventListener('pointerdown', onDown, options)
      window.removeEventListener('pointermove', onMove, options)
      window.removeEventListener('pointerup', onUp, options)
      window.removeEventListener('pointercancel', onUp, options)
    }
  }, [live, mode, openMenu])

  // The value under the pointer, or where a finger last touched. Written
  // straight to the page: it changes with every move.
  useEffect(() => {
    if (!live) return
    const { view, slide } = live
    const { canvas } = view
    const read = (event: PointerEvent): void => {
      const box = canvas.getBoundingClientRect()
      const { x, y } = slide.screenToSlide(
        event.clientX - box.left,
        event.clientY - box.top,
        view.screen(),
      )
      if (valueRef.current)
        valueRef.current.textContent = formatSlideSample(
          Math.floor(x),
          Math.floor(y),
          slide.sampleAt(x, y).filter(({ missing }) => missing !== 'hidden'),
        )
    }
    canvas.addEventListener('pointermove', read)
    canvas.addEventListener('pointerdown', read)
    return () => {
      canvas.removeEventListener('pointermove', read)
      canvas.removeEventListener('pointerdown', read)
    }
  }, [live])

  const hideMinimapRef = useRef<(() => void) | null>(null)
  const showMinimapRef = useRef<(() => void) | null>(null)
  const isMinimapShown =
    size.width >= MINIMAP_LEAST.width &&
    size.height >= MINIMAP_LEAST.height &&
    (mode === null || size.width >= MINIMAP_BESIDE_TOOLS)
  const minimapSize = Math.min(size.width, size.height) < 500 ? 96 : 160
  useEffect(() => {
    if (!live || !isMinimapShown) return
    const show = (): void => {
      const detach = attachSlideMinimap(live.view, {
        sizeCss: minimapSize,
        marginCss: SLIDE_BAR,
      })
      hideMinimapRef.current = () => {
        hideMinimapRef.current = null
        detach()
      }
      live.view.requestRender()
    }
    show()
    showMinimapRef.current = show
    return () => {
      showMinimapRef.current = null
      hideMinimapRef.current?.()
      live.view.requestRender()
    }
  }, [live, isMinimapShown, minimapSize])

  useEffect(() => {
    const panel = displayRef.current
    if (!live || !isDisplayOpen || !panel) return
    const detach = [
      attachSlidePlaneControl(live.view, panel.children[0] as HTMLElement),
      attachSlideChannelPanel(live.view, panel.children[1] as HTMLElement),
    ]
    return () => {
      for (const release of detach) release()
      for (const part of panel.children) part.replaceChildren()
    }
  }, [live, isDisplayOpen])

  // WebKit reports a trackpad pinch only as gesture events, which the slide's
  // controller doesn't take. On a touch screen its pointers do the pinching.
  useEffect(() => {
    const host = hostRef.current
    if (!host || !live || navigator.maxTouchPoints > 0) return
    const { view, slide } = live
    let last = 1
    const onGesture = (event: Event): void => {
      event.preventDefault()
      const { scale, clientX, clientY } = event as Event & {
        scale: number
        clientX: number
        clientY: number
      }
      if (event.type === 'gesturestart') last = 1
      const box = view.canvas.getBoundingClientRect()
      slide.zoomBy(
        scale / last,
        clientX - box.left,
        clientY - box.top,
        view.screen(),
      )
      last = scale
      view.requestRender()
    }
    for (const type of ['gesturestart', 'gesturechange'])
      host.addEventListener(type, onGesture)
    return () => {
      for (const type of ['gesturestart', 'gesturechange'])
        host.removeEventListener(type, onGesture)
    }
  }, [live])

  // Off the canvas, the lens is hidden until the pointer next moves.
  useEffect(() => {
    if (!isMagnifying) live?.lens?.pointerMove(-1, -1)
  }, [live, isMagnifying])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), ERROR_MS)
    return () => window.clearTimeout(timer)
  }, [notice])

  useToolKeys(mode !== null || isDisplayOpen, {
    leave: () => {
      setMode(null)
      setIsDisplayOpen(false)
    },
    undo: () => {
      if (mode === 'draw') live?.ink.undo()
      else if (mode) live?.history.undo()
    },
    redo: () => {
      if (mode && mode !== 'draw') live?.history.redo()
    },
  })

  // An Apple Pencil's double-tap or squeeze, as the person set it.
  useEffect(() => {
    if (mode !== 'draw' || !live) return
    return listenToPencil((action, at) => {
      if (action === 'switchEraser' || action === 'switchPrevious') {
        setDrawTool((current) => (current === 'eraser' ? 'pen' : 'eraser'))
        pencilFeedback('alignment', at)
      } else if (action.startsWith('show')) live.controls?.toggleTools()
    })
  }, [mode, live])

  const tryTo = (work: () => Promise<void> | void): void => {
    setNotice(null)
    void (async () => work())().catch((cause: unknown) =>
      setNotice(cause instanceof Error ? cause.message : String(cause)),
    )
  }
  const stem = slideName(url).replace(/(\.ome)?\.(zarr|dzi)$/i, '')

  function placeSVG(svg: string): void {
    if (!live) return
    const { slide, history } = live
    const { centerX, centerY, scale } = slide.viewport
    const shapes = shapesFromSVG(svg, {
      slide: slide.manifest,
      isYAxisUp: slide.isYAxisUp(),
      centre: { x: centerX, y: centerY },
      scale,
      pen,
    })
    if (shapes.length === 0)
      throw new Error('That SVG has no closed shapes to import.')
    history.addAll(shapes)
    // They are shapes to edit, whichever tool was in hand.
    setMode('shapes')
  }

  async function saveMask(): Promise<void> {
    const drawing = live?.ink.painting
    if (!live || !drawing) return
    const { width, height, pixelSpacingMM } = live.slide.manifest
    const [sx, sy] = pixelSpacingMM ?? [1, 1]
    await saveFile({
      title: 'Save mask',
      fileName: `${stem}-mask.nii.gz`,
      data: await maskFile(drawing, [
        (sx * width) / drawing.width,
        (sy * height) / drawing.height,
      ]),
    })
  }

  async function exportSVG(): Promise<void> {
    const svg =
      live &&
      slideSVG({
        slide: live.slide.manifest,
        isYAxisUp: live.slide.isYAxisUp(),
        drawing: live.ink.painting,
        shapes: live.history.drawn,
      })
    if (svg)
      await saveFile({
        title: 'Export SVG',
        fileName: `${stem}.svg`,
        data: svg,
      })
  }

  const placeSVGRef = useRef<(svg: string) => void>(nothing)
  placeSVGRef.current = (svg) => tryTo(() => placeSVG(svg))
  useEffect(() => {
    function onPaste(event: ClipboardEvent): void {
      if (isEditableTarget(event.target)) return
      const data = event.clipboardData
      if (data?.files.length) return // App opens pasted files
      const svg = pastedSVG(
        data?.getData('image/svg+xml') || data?.getData('text/plain') || '',
      )
      if (svg === null) return
      event.preventDefault()
      placeSVGRef.current(svg)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  const toggleMode = (next: NonNullable<typeof mode>): void =>
    setMode((current) => (current === next ? null : next))

  const history = live?.history
  const isShaping = mode === 'shapes'
  const isDrawing = mode === 'draw'
  const state: StageControlsState = {
    isSlide: true,
    display: isDisplayOpen,
    magnify: isMagnifying,
    magnifyZoom: isMagnifying ? magnifyZoom : null,
    box: null,
    levels: null,
    viewModes: [],
    viewMode: '',
    hasVolume: true,
    look: null,
    measure: {
      active: mode === 'measure',
      tools: MEASURE_TOOLS,
      tool: measureTool,
    },
    shapes: {
      active: isShaping,
      tools: SHAPE_TOOLS,
      tool: shapeTool,
      canUndo: history?.canUndo ?? false,
      canRedo: history?.canRedo ?? false,
    },
    draw: {
      active: isDrawing,
      enabled: true,
      tools: DRAW_TOOLS,
      tool: drawTool,
      hasDrawing: live?.ink.hasInk ?? false,
      canUndo: live?.ink.canUndo ?? false,
      canSend: false,
    },
    canExport: isShaping || isDrawing,
    palette:
      isShaping || isDrawing
        ? {
            colors: DRAW_COLORS,
            penValue: pen,
            sizes:
              isDrawing && drawTool !== 'wand' && drawTool !== 'bucket'
                ? DRAW_SIZES
                : [],
            brushSize,
            eraser: isDrawing && drawTool === 'eraser',
          }
        : null,
    wand:
      isDrawing && drawTool === 'wand'
        ? { tolerance: wandTolerance, volume: false }
        : null,
    slice: null,
    clip: null,
  }
  const actions: StageControlsActions = {
    display: () => setIsDisplayOpen((open) => !open),
    magnify: () => setIsMagnifying((on) => !on),
    magnifyZoom: (zoom) => {
      if (!live?.lens) return
      live.lens.zoom = zoom
      live.view.requestRender()
    },
    measure: () => toggleMode('measure'),
    measureTool: (id) => setMeasureTool(id as MeasureTool),
    clearMeasurements: () => history?.clear(true),
    shapes: () => toggleMode('shapes'),
    shapeTool: (id) => setShapeTool(id as ShapeTool),
    shapeUndo: () => history?.undo(),
    shapeRedo: () => history?.redo(),
    clearShapes: () => history?.clear(false),
    draw: () => toggleMode('draw'),
    drawTool: (id) => setDrawTool(id as DrawToolId),
    undo: () => live?.ink.undo(),
    clearDrawing: () => live?.ink.clear(),
    exportSVG: () => tryTo(exportSVG),
    importSVG: () =>
      tryTo(async () => {
        const svg = await pickSVG('Import SVG')
        if (svg !== null) placeSVG(svg)
      }),
    saveMask: () => tryTo(saveMask),
    loadMask: () =>
      tryTo(async () => {
        const file = await pickNifti('Load mask')
        if (file && live) live.ink.load(await readMask(file, live.ink.ensure()))
      }),
    trace: () =>
      tryTo(() => {
        const drawing = live?.ink.painting
        if (live && drawing)
          live.history.addAll(traceInk(drawing, live.slide.manifest))
      }),
    // A colour picks the pen back up from the eraser, keeping fill or wand.
    pen: (value) => {
      setPen(value)
      setDrawTool((current) => (current === 'eraser' ? 'pen' : current))
    },
    brush: setBrushSize,
    wandTolerance: setWandTolerance,
    // A slide has none of these; `state` leaves their controls out.
    box: nothing,
    cutOutBox: nothing,
    level: nothing,
    viewMode: nothing,
    look: nothing,
    send: nothing,
    interpolate: nothing,
    wandVolume: nothing,
    slice: nothing,
    sliceMarkTap: nothing,
    planeSlice: nothing,
    clipPlane: nothing,
    clipDepth: nothing,
  }
  const controls = live?.controls
  // Every render: the controls redraw only when the state has changed.
  useEffect(() => controls?.update(state, actions))

  const closeMenu = (): void => {
    if (menu?.isNew) history?.discardLast()
    setMenu(null)
  }
  return (
    <section
      className="nv-slide-stage"
      aria-label="Microscopy slide"
      ref={stageRef}
    >
      <div className="nv-slide-host" ref={hostRef} />
      {live ? <StageControlsMirror actions={actions} state={state} /> : null}
      {isDisplayOpen ? (
        <section
          aria-label="Channels and planes"
          className="nv-slide-display"
          ref={displayRef}
        >
          <div />
          <div />
        </section>
      ) : null}
      {menu ? (
        <ShapeLabelMenu
          key={menu.id}
          x={menu.x}
          y={menu.y}
          text={menu.text}
          area={null}
          isText={menu.isText}
          colors={menu.pen === null ? undefined : DRAW_COLORS}
          label={menu.pen ?? 1}
          onRestyle={({ label }) => {
            if (label === undefined) return
            history?.recolour(menu.id, label)
            setMenu({ ...menu, pen: label })
          }}
          onSave={(text) => {
            if (menu.isText && !text.trim()) {
              if (menu.isNew) return closeMenu()
              history?.remove(menu.id)
            } else history?.setLabel(menu.id, text.trim(), menu.isNew)
            setMenu(null)
          }}
          onDelete={() => {
            history?.remove(menu.id)
            setMenu(null)
          }}
          onClose={closeMenu}
        />
      ) : null}
      {notice ? (
        <div className="nv-render-status is-error" role="alert">
          {notice}
        </div>
      ) : null}
      <div className="nv-slide-bar">
        <span className="nv-slide-name" title={url}>
          {loading ? (
            <LoaderCircle aria-hidden="true" className="nv-spin" size={14} />
          ) : null}
          {error ?? attributionText(attribution) ?? slideName(url)}
        </span>
        <span className="nv-slide-value" ref={valueRef} />
        <button
          aria-label="Close slide"
          className="nv-slide-button"
          onClick={onClose}
          title="Close slide"
          type="button"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </div>
    </section>
  )
}

function attributionText(a: NVSlideAttribution | null): string | null {
  if (!a) return null
  const text = [a.title, a.credit, a.license && `License: ${a.license}`]
    .filter(Boolean)
    .join(' · ')
  return text || null
}
