import { useEffect, useRef, useState } from 'react'
import type { BundleCamera } from '../domain/bundle'
import type { Backend } from '../domain/desktop'
import { fillMaskBlocks } from '../domain/maskBlocks'
import {
  DRAW_LABEL_COLORMAP,
  loadNiiVue,
  type NiiVueLike,
  type NiivueRenderLayer,
  renderVolumeLevels,
  styleAnnotations,
  VIEW_MODES,
  type ViewModeId,
  windowOptionForLayer,
} from './NiivueStage'

/** A viewer beside the stage: the view it held when focus left it, kept in sync
 *  with the stage's crosshair and camera. Tapping it brings it to the stage.
 *  shortcut: no meshes, atlas labels or clip planes here;
 *  they return when the pane takes focus. Draw them here if side-by-side review needs them. */
export function PaneViewer({
  backend,
  layers,
  viewMode,
  camera,
  crosshairMm,
  drawing,
  shapes,
  label,
  coarse,
  onViewer,
  onFocus,
}: {
  backend: Backend
  layers: NiivueRenderLayer[]
  viewMode: string
  camera: BundleCamera | null
  crosshairMm: [number, number, number] | null
  drawing: () => Promise<Blob | null>
  shapes: unknown[]
  label: string
  /** Load one level below the finest, an eighth of the memory (phones and tablets). */
  coarse: boolean
  onViewer: (nv: NiiVueLike | null) => void
  onFocus: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [error, setError] = useState<string | null>(null)

  // A pane's view is fixed while it is unfocused; the parent keys it by pane, so mount once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loaded once per pane
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    return startPane(
      canvas,
      {
        backend,
        layers,
        viewMode,
        camera,
        crosshairMm,
        drawing,
        shapes,
        coarse,
      },
      onViewer,
      setError,
    )
  }, [])

  return (
    <button
      aria-label={
        error
          ? `${label} couldn't load: ${error}`
          : `Show ${label} on the stage`
      }
      className="nv-pane-viewer"
      onClick={onFocus}
      // A finger or Pencil that moves makes no click.
      onPointerUp={onFocus}
      type="button"
    >
      <canvas ref={canvasRef} />
      <span className="nv-pane-viewer-label">
        {error ? `${label} couldn't load: ${error}` : label}
      </span>
    </button>
  )
}

type PaneView = {
  backend: Backend
  layers: NiivueRenderLayer[]
  viewMode: string
  camera: BundleCamera | null
  crosshairMm: [number, number, number] | null
  drawing: () => Promise<Blob | null>
  shapes: unknown[]
  coarse: boolean
}

/** Loads the pane's view into `canvas`; returns its teardown. */
export function startPane(
  canvas: HTMLCanvasElement,
  {
    backend,
    layers,
    viewMode,
    camera,
    crosshairMm,
    drawing,
    shapes,
    coarse,
  }: PaneView,
  onViewer: (nv: NiiVueLike | null) => void,
  onError: (message: string) => void,
  load = loadNiiVue,
): () => void {
  let nv: NiiVueLike | null = null
  let cancelled = false
  let loaded = false
  void (async () => {
    const [{ NiiVue }, mask] = await Promise.all([
      load(backend),
      drawing().then((ink) => {
        if (!ink) return null
        const [base] = layers
        const shape = paneLevel(base, coarse).shape ?? base.item.shape
        return fillMaskBlocks(ink, shape[0])
      }),
    ])
    if (cancelled) return
    nv = new NiiVue({
      backend,
      isDragDropEnabled: false,
      isAntiAlias: backend !== 'webgpu',
      backgroundColor: [0.02, 0.024, 0.018, 1],
      isResizeCanvas: true,
      isOrientCubeVisible: true,
      show3Dcrosshair: false,
      showRender: 1,
      sliceType: (
        VIEW_MODES.find((mode) => mode.id === (viewMode as ViewModeId)) ??
        VIEW_MODES[VIEW_MODES.length - 1]
      ).sliceType,
      loadingText: '',
    })
    await nv.attachToCanvas(canvas)
    if (cancelled) return
    // One level: a pane does not refine in steps like the stage.
    await nv.loadVolumes([
      ...layers.map((layer, index) => ({
        url: paneLevel(layer, coarse).url,
        name: layer.item.label,
        colormap: layer.colormap,
        colormapNegative: layer.colormapNegative ?? '',
        opacity: layer.opacity,
        isColorbarVisible: index === 0,
        ...(layer.calMin !== undefined ? { calMin: layer.calMin } : {}),
        ...(layer.calMax !== undefined ? { calMax: layer.calMax } : {}),
      })),
      // A layer, since loadDrawing refuses a mask finer than the pane's level.
      ...(mask
        ? [
            {
              url: new File([mask], 'drawing.nii'),
              name: 'Drawing',
              colormap: nv.addColormap?.(
                'NeuroVue drawing',
                DRAW_LABEL_COLORMAP,
              ),
              opacity: 0.8,
              isColorbarVisible: false,
              isLegendVisible: false,
            },
          ]
        : []),
    ])
    if (cancelled) return
    // The stage's window (robust range, overlay half-max), so panes match it.
    await Promise.all(
      layers.map((layer, index) =>
        nv?.setVolume?.(
          index,
          windowOptionForLayer(layer, nv.volumes?.[index]),
        ),
      ),
    )
    if (cancelled) return
    if (shapes.length) {
      styleAnnotations(nv, window.devicePixelRatio)
      nv.loadAnnotationsJSON?.(JSON.stringify(shapes))
    }
    if (camera) {
      nv.azimuth = camera.azimuth
      nv.elevation = camera.elevation
      nv.scaleMultiplier = camera.scaleMultiplier
      nv.pan2Dxyzmm = Float32Array.from(camera.pan2Dxyzmm)
    }
    if (crosshairMm) nv.setCrosshairPos?.(crosshairMm)
    nv.drawScene()
    loaded = true
    onViewer(nv)
  })()
    .catch((error) => {
      if (!cancelled)
        onError(error instanceof Error ? error.message : String(error))
    })
    // Failed or unmounted mid-load: tear down once the load has stopped, not under it.
    // A live NiiVue keeps a window keydown listener, which pins its GPU context.
    .finally(() => {
      if (!loaded) nv?.destroy?.()
    })
  return () => {
    cancelled = true
    onViewer(null)
    if (loaded) nv?.destroy?.()
  }
}

function paneLevel(layer: NiivueRenderLayer, coarse: boolean) {
  const levels = renderVolumeLevels(layer.item)
  return levels[Math.max(0, levels.length - (coarse ? 2 : 1))]
}
