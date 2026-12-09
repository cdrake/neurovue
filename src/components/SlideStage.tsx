import {
  createSlideView,
  type NVSlide,
  type NVSlideAttribution,
  type SlideView,
} from '@niivue/niivue'
import { LoaderCircle, X } from 'lucide-react'
import { type JSX, useEffect, useRef, useState } from 'react'
import type { Backend } from '../domain/desktop'
import { openSlideUrl } from '../domain/slides'

// A 2D microscopy slide (OME-Zarr or Deep Zoom) on its own canvas, streamed
// tile by tile. Pan by drag, zoom by pinch or wheel (NVSlideController).
export function SlideStage({
  backend,
  url,
  onClose,
}: {
  backend: Backend
  url: string
  onClose: () => void
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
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
    setError(null)
    setAttribution(null)
    setLoading(true)
    void (async () => {
      try {
        slide = await openSlideUrl(url, abort.signal)
        if (abort.signal.aborted) return slide.dispose()
        view = await createSlideView(canvas, { backend, slide })
        if (abort.signal.aborted) return view.destroy()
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
          aria-label="Close slide"
          className="nv-slide-close"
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

function slideName(url: string): string {
  return url.replace(/\/+$/, '').split('/').pop() ?? url
}
