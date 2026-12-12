import {
  createSlideView,
  type NVSlide,
  type NVSlideAttribution,
  type SlideView,
} from '@niivue/niivue'
import { LoaderCircle, X } from 'lucide-react'
import { type JSX, type RefObject, useEffect, useRef, useState } from 'react'
import { thumbnailPng } from '../domain/bundle'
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
// Opens on `frame` when given (a saved view), else fits the slide;
// `captureRef` reads the view on show and its picture, for a save.
export function SlideStage({
  backend,
  url,
  frame,
  captureRef,
  onClose,
}: {
  backend: Backend
  url: string
  frame: SlideFrame | null
  captureRef: RefObject<SlideCapture | null>
  onClose: () => void
}): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [attribution, setAttribution] = useState<NVSlideAttribution | null>(
    null,
  )
  const [loading, setLoading] = useState(true)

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
    let view: SlideView | null = null
    let pending = frame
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
            if (!pending || screen.widthCss <= 0 || screen.heightCss <= 0)
              return
            shown.setViewport(frameViewport(pending, screen))
            pending = null
          },
        })
        if (abort.signal.aborted) {
          view.destroy()
          return view.canvas.remove()
        }
        const live = view
        captureRef.current = {
          frame: () =>
            live.slide && slideFrame(live.slide.viewport, live.screen()),
          thumbnail: async () => {
            live.renderNow()
            return thumbnailPng(live.canvas)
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
      // The view disposes the slide it shows.
      if (view) view.destroy()
      else slide?.dispose()
      ;(view?.canvas ?? canvas).remove()
    }
  }, [backend, url, frame, captureRef])

  return (
    <section className="nv-slide-stage" aria-label="Microscopy slide">
      <div className="nv-slide-host" ref={hostRef} />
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
