import {
  createSlideView,
  type NVSlide,
  type NVSlideAttribution,
  type SlideView,
} from '@niivue/niivue'
import { LoaderCircle, Shapes, X } from 'lucide-react'
import { type JSX, type RefObject, useEffect, useRef, useState } from 'react'
import { thumbnailPng } from '../domain/bundle'
import type { Backend } from '../domain/desktop'
import {
  SLIDE_SHAPE_TOOLS,
  SlidePalette,
  type SlideShapeTool,
} from '../domain/slidePalette'
import { type SlideShape, SlideShapeHistory } from '../domain/slideShapes'
import {
  frameViewport,
  openSlideUrl,
  type SlideFrame,
  slideFrame,
  slideName,
} from '../domain/slides'
import { loadUIKitFont } from '../domain/uikitLayer'

// A 2D microscopy slide (OME-Zarr or Deep Zoom) on its own canvas, streamed
// tile by tile. Pan by drag, zoom by pinch or wheel (NVSlideController).
// Opens on `frame` when given (a saved view), else fits the slide;
// `captureRef` reads the view on show and its picture, for a save. With Shapes
// on, a drag draws; two fingers, the wheel or the right button still move.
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
  const [isDrawing, setIsDrawing] = useState(false)
  const [tool, setTool] = useState<SlideShapeTool>('freehand')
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
          setHistory(drawn)
          setView(live)
          loadUIKitFont()
            .then((font) => {
              if (abort.signal.aborted) return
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
      view.controller.annotationTool = isDrawing ? tool : null
  }, [view, isDrawing, tool])

  const canUndo = history?.canUndo ?? false
  const canClear = (history?.shapes.length ?? 0) > 0
  useEffect(() => {
    palette?.update(
      isDrawing && history
        ? {
            tool,
            canUndo,
            canClear,
            onTool: setTool,
            onUndo: () => history.undo(),
            onClear: () => history.clear(),
          }
        : null,
    )
  }, [palette, history, isDrawing, tool, canUndo, canClear])

  // Escape leaves the shapes, as on a scan.
  useEffect(() => {
    if (!isDrawing) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setIsDrawing(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isDrawing])

  return (
    <section className="nv-slide-stage" aria-label="Microscopy slide">
      <div className="nv-slide-host" ref={hostRef} />
      {isDrawing && history ? (
        // The canvas palette as hidden DOM, for VoiceOver and keyboards.
        <div
          aria-label="Shape tools"
          className="nv-visually-hidden"
          role="toolbar"
        >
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
          <button
            disabled={!canUndo}
            onClick={() => history.undo()}
            type="button"
          >
            Undo
          </button>
          <button
            disabled={!canClear}
            onClick={() => history.clear()}
            type="button"
          >
            Clear
          </button>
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
          aria-label="Shapes"
          aria-pressed={isDrawing}
          className="nv-slide-button"
          disabled={!history}
          onClick={() => setIsDrawing((on) => !on)}
          title="Draw shapes"
          type="button"
        >
          <Shapes aria-hidden="true" size={16} />
        </button>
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
