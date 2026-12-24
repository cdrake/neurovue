import {
  createSlideView,
  type NVSlide,
  type NVSlideAttribution,
  type SlideView,
} from '@niivue/niivue'
import { LoaderCircle, X } from 'lucide-react'
import {
  type JSX,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { thumbnailPng } from '../domain/bundle'
import type { Backend } from '../domain/desktop'
import {
  SLIDE_MEASURE_TOOLS,
  SLIDE_SHAPE_TOOLS,
  type SlideMeasureTool,
  SlidePalette,
  type SlideShapeTool,
} from '../domain/slidePalette'
import { SlideShapeLayer } from '../domain/slideShapeLayer'
import { type SlideShape, SlideShapeHistory } from '../domain/slideShapes'
import {
  frameViewport,
  openSlideUrl,
  type SlideFrame,
  slideFrame,
  slideName,
} from '../domain/slides'
import { DRAW_COLORS } from '../domain/stageControls'
import { loadUIKitFont } from '../domain/uikitLayer'

// A 2D microscopy slide (OME-Zarr or Deep Zoom) on its own canvas, streamed
// tile by tile. Pan by drag, zoom by pinch or wheel (NVSlideController).
// Opens on `frame` when given (a saved view), else fits the slide;
// `captureRef` reads the view on show and its picture, for a save. With Measure
// or Shapes on, a drag draws; two fingers, the wheel or the right button still move.
// `shapesRef` keeps each slide's shapes, by URL.
export function SlideStage({
  backend,
  url,
  frame,
  captureRef,
  shapesRef,
  onClose,
}: {
  backend: Backend
  url: string
  frame: SlideFrame | null
  captureRef: RefObject<SlideCapture | null>
  shapesRef: RefObject<Map<string, SlideShape[]>>
  onClose: () => void
}): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [attribution, setAttribution] = useState<NVSlideAttribution | null>(
    null,
  )
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<SlideView | null>(null)
  const [history, setHistory] = useState<SlideShapeHistory | null>(null)
  const [palette, setPalette] = useState<SlidePalette | null>(null)
  const paletteRef = useRef<SlidePalette | null>(null)
  const [mode, setMode] = useState<'measure' | 'shapes' | null>(null)
  const [isFolded, setIsFolded] = useState(false)
  const [pen, setPen] = useState(1)
  const [tool, setTool] = useState<SlideShapeTool>('freehand')
  const [measureTool, setMeasureTool] = useState<SlideMeasureTool>('line')
  // The history changes in place; this redraws what shows its state.
  const [, setRevision] = useState(0)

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
    let layer: SlideShapeLayer | null = null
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
        const live = opened
        const shapes = live.controller?.annotations
        if (shapes) {
          const drawn = new SlideShapeHistory(
            shapes,
            shapesRef.current.get(url) ?? [],
            () => {
              shapesRef.current.set(url, drawn.shapes)
              setRevision((revision) => revision + 1)
            },
          )
          const drawing = new SlideShapeLayer(live, drawn)
          layer = drawing
          setHistory(drawn)
          setView(live)
          loadUIKitFont()
            .then((font) => {
              if (abort.signal.aborted) return
              drawing.setFont(font)
              paletteRef.current = new SlidePalette(live, font)
              setPalette(paletteRef.current)
            })
            .catch((cause: unknown) =>
              console.error('[neurovue] uikit font failed to load', cause),
            )
        }
        captureRef.current = {
          frame: () =>
            live.slide && slideFrame(live.slide.viewport, live.screen()),
          thumbnail: async () => {
            const read = () => thumbnailPng(live.canvas)
            if (paletteRef.current) return paletteRef.current.capture(read)
            live.renderNow()
            return read()
          },
        }
        setAttribution(slide.manifest.attribution ?? null)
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
      paletteRef.current?.destroy()
      paletteRef.current = null
      layer?.destroy()
      setPalette(null)
      setHistory(null)
      setView(null)
      // The view disposes the slide it shows.
      if (opened) opened.destroy()
      else slide?.dispose()
      ;(opened?.canvas ?? canvas).remove()
    }
  }, [backend, url, frame, captureRef, shapesRef])

  useEffect(() => {
    if (view?.controller)
      view.controller.annotationTool =
        mode === 'measure' ? measureTool : mode && tool
  }, [view, mode, tool, measureTool])

  useEffect(() => {
    if (!history) return
    history.isMeasuring = mode === 'measure'
    // Measurements are red, as on a scan.
    history.pen = mode === 'measure' ? 1 : pen
  }, [history, mode, pen])

  const onShapes = useCallback(() => {
    setIsFolded(false)
    setMode(mode === 'shapes' && !isFolded ? null : 'shapes')
  }, [mode, isFolded])
  const onMeasure = useCallback(() => {
    setIsFolded(false)
    setMode(mode === 'measure' ? null : 'measure')
  }, [mode])

  const canUndo = history?.canUndo ?? false
  const canRedo = history?.canRedo ?? false
  const canClear = history?.drawn.some((s) => !s.isMeasure) ?? false
  const canClearMeasure = history?.drawn.some((s) => s.isMeasure) ?? false
  useEffect(() => {
    if (!history) return
    palette?.update({
      mode,
      isFolded,
      tool,
      pen,
      canUndo,
      canRedo,
      canClear,
      measureTool,
      canClearMeasure,
      onMeasure,
      onMeasureTool: setMeasureTool,
      onShapes,
      onTool: setTool,
      onPen: setPen,
      onUndo: () => history.undo(),
      onRedo: () => history.redo(),
      onHide: () => setIsFolded(true),
      onClear: () => history.clear(mode === 'measure'),
    })
  }, [
    palette,
    history,
    mode,
    isFolded,
    tool,
    pen,
    canUndo,
    canRedo,
    canClear,
    measureTool,
    canClearMeasure,
    onMeasure,
    onShapes,
  ])

  // Escape leaves Measure or Shapes, as on a scan.
  useEffect(() => {
    if (!mode) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setMode(null)
      setIsFolded(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode])

  return (
    <section className="nv-slide-stage" aria-label="Microscopy slide">
      <div className="nv-slide-host" ref={hostRef} />
      {history ? (
        // The canvas controls as hidden DOM, for VoiceOver and keyboards.
        <div
          aria-label="Slide tools"
          className="nv-visually-hidden"
          role="toolbar"
        >
          <button
            aria-pressed={mode === 'measure'}
            onClick={onMeasure}
            type="button"
          >
            Measure
          </button>
          {mode === 'measure' ? (
            <>
              {SLIDE_MEASURE_TOOLS.map(({ id, label }) => (
                <button
                  aria-pressed={id === measureTool}
                  key={id}
                  onClick={() => setMeasureTool(id)}
                  type="button"
                >
                  {label}
                </button>
              ))}
              <button
                disabled={!canClearMeasure}
                onClick={() => history.clear(true)}
                type="button"
              >
                Clear ruler
              </button>
            </>
          ) : null}
          <button
            aria-pressed={mode === 'shapes'}
            onClick={onShapes}
            type="button"
          >
            Shapes
          </button>
          {mode === 'shapes' ? (
            <>
              {SLIDE_SHAPE_TOOLS.map(({ id, label }) => (
                <button
                  aria-pressed={id === tool}
                  key={id}
                  onClick={() => setTool(id)}
                  type="button"
                >
                  {label}
                </button>
              ))}
              {DRAW_COLORS.map(({ value, name }) => (
                <button
                  aria-pressed={value === pen}
                  key={value}
                  onClick={() => setPen(value)}
                  type="button"
                >
                  {name}
                </button>
              ))}
              <button
                disabled={!canUndo}
                onClick={() => history.undo()}
                type="button"
              >
                Undo
              </button>
              <button
                disabled={!canRedo}
                onClick={() => history.redo()}
                type="button"
              >
                Redo
              </button>
              <button
                disabled={!canClear}
                onClick={() => history.clear(false)}
                type="button"
              >
                Clear shapes
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <div className="nv-slide-bar">
        <span className="nv-slide-name" title={url}>
          {loading ? (
            <LoaderCircle aria-hidden="true" className="nv-spin" size={14} />
          ) : null}
          {error ?? attributionText(attribution) ?? slideName(url)}
        </span>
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

export interface SlideCapture {
  frame(): SlideFrame | null
  thumbnail(): Promise<Blob>
}

function attributionText(a: NVSlideAttribution | null): string | null {
  if (!a) return null
  const text = [a.title, a.credit, a.license && `License: ${a.license}`]
    .filter(Boolean)
    .join(' · ')
  return text || null
}
