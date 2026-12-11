import {
  createSlideView,
  type NVSlide,
  type NVSlideAttribution,
  type SlideView,
} from '@niivue/niivue'
import { Download, LoaderCircle, X } from 'lucide-react'
import { type JSX, useEffect, useRef, useState } from 'react'
import type { Backend } from '../domain/desktop'
import {
  frameViewport,
  openSlideUrl,
  type SlideFrame,
  slideFrame,
  slideName,
} from '../domain/slides'

// A 2D microscopy slide (OME-Zarr or Deep Zoom) on its own canvas, streamed
// tile by tile. Pan by drag, zoom by pinch or wheel (NVSlideController).
// Opens on `frame` when given (a saved view), else fits the slide.
export function SlideStage({
  backend,
  url,
  frame,
  onClose,
  onSave,
}: {
  backend: Backend
  url: string
  frame: SlideFrame | null
  onClose: () => void
  onSave: (frame: SlideFrame) => void
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const viewRef = useRef<SlideView | null>(null)
  // Read when a slide opens, so a frame passed later doesn't move this one.
  const startFrameRef = useRef(frame)
  startFrameRef.current = frame
  const [error, setError] = useState<string | null>(null)
  const [attribution, setAttribution] = useState<NVSlideAttribution | null>(
    null,
  )
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const abort = new AbortController()
    let slide: NVSlide | null = null
    let view: SlideView | null = null
    let pending = startFrameRef.current
    setError(null)
    setAttribution(null)
    setLoading(true)
    void (async () => {
      try {
        slide = await openSlideUrl(url, abort.signal)
        if (abort.signal.aborted) return slide.dispose()
        const shown = slide
        view = await createSlideView(canvas, {
          backend,
          slide,
          // After the first fit, so the saved view wins; once, so later
          // resizes keep what's on show.
          onBeforeRender: (screen) => {
            if (!pending || screen.widthCss <= 0) return
            shown.setViewport(frameViewport(pending, screen))
            pending = null
          },
        })
        if (abort.signal.aborted) return view.destroy()
        viewRef.current = view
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
      viewRef.current = null
      // The view disposes the slide it shows.
      if (view) view.destroy()
      else slide?.dispose()
    }
  }, [backend, url])

  return (
    <section className="nv-slide-stage" aria-label="Microscopy slide">
      <canvas className="nv-slide-canvas" ref={canvasRef} />
      <div className="nv-slide-bar">
        <span className="nv-slide-name" title={url}>
          {loading ? (
            <LoaderCircle aria-hidden="true" className="nv-spin" size={14} />
          ) : null}
          {error ?? attributionText(attribution) ?? slideName(url)}
        </span>
        <button
          aria-label="Save slide view"
          className="nv-slide-button"
          disabled={!!error || loading}
          onClick={() => {
            const view = viewRef.current
            if (view?.slide)
              onSave(slideFrame(view.slide.viewport, view.screen()))
          }}
          title="Save this view as a bundle"
          type="button"
        >
          <Download aria-hidden="true" size={16} />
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

function attributionText(a: NVSlideAttribution | null): string | null {
  if (!a) return null
  const text = [a.title, a.credit, a.license && `License: ${a.license}`]
    .filter(Boolean)
    .join(' · ')
  return text || null
}
