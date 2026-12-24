import {
  addChannelColormap,
  lookupColorMap,
  NVSlide,
  type NVSlideScreen,
  type NVSlideViewport,
} from '@niivue/niivue'
import { DziSource } from '@niivue/nv-ext-tile/url'

// 2D OME-Zarr microscopy stores mirrored on Hugging Face at a pinned commit
// (the same set as niivue's demo-ext-tile); each store states its own credit.
const ZARR =
  'https://huggingface.co/datasets/neurodeskorg/webapps/resolve/f7cb7ad92d8ceacb1f922ecb17b0a60fd9710c71/omezarr2d/'

export interface SampleSlide {
  label: string
  hint: string
  url: string
}

export const SAMPLE_SLIDES: readonly SampleSlide[] = [
  ['idr0033-cell-painting', 'Cell Painting', 'Fluorescence, 5 channels, 28 MB'],
  ['idr0054-tonsil-imc', 'Tonsil (IMC)', 'Imaging mass cytometry, 27 channels'],
  [
    'idr0158-lymphoma-mxif',
    'Lymphoma (MxIF)',
    'Multiplexed immunofluorescence',
  ],
  ['idr0073-lung-tlo', 'Lung (IHC)', 'Brightfield immunohistochemistry'],
  ['idr0066-chick-embryo-mip', 'Chick embryo', 'Light-sheet projection'],
  [
    'empiar10404-sars-cov-2-organoid',
    'SARS-CoV-2 organoid',
    'Electron microscopy',
  ],
].map(([name, label, hint]) => ({
  label,
  hint,
  url: `${ZARR}${name}.ome.zarr`,
}))

/** A slide view as a bundle keeps it: the centre and the extent on show, in
 *  slide pixels, so it reopens on any screen size showing the same region. */
export interface SlideFrame {
  center: [number, number]
  extent: [number, number]
  /** The depth and time on show, and each channel's look; absent, the slide's own. */
  plane?: { z: number; t: number }
  channels?: SlideChannel[]
  blend?: 'max' | 'additive'
}

export interface SlideChannel {
  visible: boolean
  colormap: string
  /** Null: the slide's automatic window. */
  calMin: number | null
  calMax: number | null
}

type SlideDisplay = Pick<SlideFrame, 'plane' | 'channels' | 'blend'>

/** The planes and channel looks as `slide` shows them now. */
export function slideDisplay(slide: NVSlide): SlideDisplay {
  const { z, t } = slide.planeIndex
  const orNull = (value: number) => (Number.isFinite(value) ? value : null)
  return {
    plane: { z, t },
    channels: slide.channels.map(({ visible, colormap, calMin, calMax }) => ({
      visible,
      colormap,
      calMin: orNull(calMin),
      calMax: orNull(calMax),
    })),
    blend: slide.channelBlend,
  }
}

/** The usable part of a bundle's planes and channels; another device wrote it. */
export function parseSlideDisplay(value: {
  plane?: unknown
  channels?: unknown
  blend?: unknown
}): SlideDisplay {
  const plane = value.plane as SlideFrame['plane']
  const { channels, blend } = value
  const isBound = (v: unknown) => v === null || Number.isFinite(v)
  const isIndex = (i: unknown) => Number.isInteger(i) && Number(i) >= 0
  return {
    ...(isIndex(plane?.z) && isIndex(plane?.t)
      ? { plane: { z: Number(plane?.z), t: Number(plane?.t) } }
      : {}),
    ...(Array.isArray(channels) &&
    channels.every(
      (c) =>
        typeof c?.visible === 'boolean' &&
        typeof c.colormap === 'string' &&
        isBound(c.calMin) &&
        isBound(c.calMax) &&
        (c.calMin === null || c.calMax === null || c.calMin < c.calMax),
    )
      ? { channels }
      : {}),
    ...(blend === 'max' || blend === 'additive' ? { blend } : {}),
  }
}

/** Show the saved planes and channels; a store changed since keeps its own. */
export function applySlideDisplay(slide: NVSlide, frame: SlideFrame): void {
  if (frame.channels?.length === slide.channels.length)
    frame.channels.forEach(({ visible, colormap, calMin, calMax }, c) => {
      // The colour picker's maps are made as picked, and named by colour.
      if (/^#[0-9a-f]{6}$/.test(colormap))
        addChannelColormap([
          Number.parseInt(colormap.slice(1, 3), 16),
          Number.parseInt(colormap.slice(3, 5), 16),
          Number.parseInt(colormap.slice(5, 7), 16),
        ])
      slide.setChannel(c, {
        visible,
        calMin: calMin ?? Number.NaN,
        calMax: calMax ?? Number.NaN,
        ...(lookupColorMap(colormap) ? { colormap } : {}),
      })
    })
  if (frame.blend) slide.setChannelBlend(frame.blend)
  const { plane } = frame
  if (plane && plane.z < slide.planes.z && plane.t < slide.planes.t)
    // One that won't load leaves the slide on its own plane.
    slide.setPlaneIndex(plane).catch(() => {})
}

export function slideFrame(
  viewport: NVSlideViewport,
  screen: NVSlideScreen,
): SlideFrame {
  return {
    center: [viewport.centerX, viewport.centerY],
    extent: [
      screen.widthCss / viewport.scale,
      screen.heightCss / viewport.scale,
    ],
  }
}

/** The viewport showing all of `frame` on `screen` (scale: CSS px per slide px). */
export function frameViewport(
  frame: SlideFrame,
  screen: NVSlideScreen,
): NVSlideViewport {
  const [width, height] = frame.extent
  return {
    centerX: frame.center[0],
    centerY: frame.center[1],
    scale: Math.min(screen.widthCss / width, screen.heightCss / height),
  }
}

/** The last path segment, without the query or fragment. */
export function slideName(url: string): string {
  let path = url
  try {
    path = new URL(url).pathname
  } catch {}
  return path.replace(/\/+$/, '').split('/').pop() || url
}

/** A slide by URL: Deep Zoom (.dzi) in core, else an OME-Zarr store. */
export async function openSlideUrl(
  url: string,
  signal?: AbortSignal,
): Promise<NVSlide> {
  if (/\.dzi$/i.test(new URL(url).pathname))
    return NVSlide.fromSource(await DziSource.fromUrl(url, undefined, signal))
  const { ZarrSlideSource } = await import('@niivue/nv-ext-tile/zarr')
  return NVSlide.fromSource(await ZarrSlideSource.fromUrl(url, { signal }))
}
