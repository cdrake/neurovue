import {
  isClosedSlideTool,
  SlideDrawing,
  slideAnnotationOutline,
  slideAnnotationText,
} from '@niivue/niivue'
import { traceMaskSlice } from './maskTrace'
import { gzip } from './saveFile'
import type { DrawnShape, SlideShape } from './slideShapes'
import { penColor } from './stageControls'
import { centred, MAX_SVG_POINTS, svgPolygons } from './svgImport'

type Point = { x: number; y: number }
type Size = { width: number; height: number }

/** Drawn ink as a bundle carries it: gzipped labels, a byte a pixel, in base64. */
export interface PackedInk extends Size {
  data: string
}

// A drawing from another device; no build makes one larger.
const MAX_INK_SIDE = 4096
// Raster px: the wand leaves specks no one means as shapes.
const MIN_REGION = 16

const NIFTI_HEADER = 352

async function gunzip(
  data: Uint8Array<ArrayBuffer>,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(limit)
  let length = 0
  const reader = new Blob([data])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
    .getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out.subarray(0, length)
    if (length + value.length > limit) {
      await reader.cancel()
      throw new Error('That drawing holds more than its size says.')
    }
    out.set(value, length)
    length += value.length
  }
}

export async function packInk(drawing: SlideDrawing): Promise<PackedInk> {
  const bytes = await gzip(new Uint8Array(drawing.img))
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return { width: drawing.width, height: drawing.height, data: btoa(binary) }
}

/** The packed ink in a bundle, if it can be one: another device wrote it. */
export function parsePackedInk(value: unknown): PackedInk | null {
  const { width, height, data } = (value ?? {}) as Partial<PackedInk>
  const isSide = (side: unknown): side is number =>
    Number.isInteger(side) && Number(side) > 0 && Number(side) <= MAX_INK_SIDE
  return isSide(width) && isSide(height) && typeof data === 'string'
    ? { width, height, data }
    : null
}

export async function unpackInk(ink: PackedInk): Promise<SlideDrawing> {
  const size = ink.width * ink.height
  const bytes = Uint8Array.from(atob(ink.data), (c) => c.charCodeAt(0))
  const labels = await gunzip(bytes, size)
  if (labels.length !== size) throw new Error('That drawing is cut short.')
  const drawing = new SlideDrawing(ink.width, ink.height)
  drawing.img.set(labels)
  return drawing
}

/** The ink as a one-slice uint8 NIfTI, keeping each label's value. */
export async function maskFile(
  { width, height, img }: SlideDrawing,
  /** A raster pixel in mm; 1 when the slide states no scale. */
  [dx, dy]: readonly [number, number],
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(NIFTI_HEADER + img.length)
  const view = new DataView(bytes.buffer)
  view.setInt32(0, 348, true)
  for (const [i, dim] of [3, width, height, 1, 1, 1, 1, 1].entries())
    view.setInt16(40 + 2 * i, dim, true)
  view.setInt16(70, 2, true) // uint8
  view.setInt16(72, 8, true)
  for (const [i, size] of [1, dx, dy, 1].entries())
    view.setFloat32(76 + 4 * i, size, true)
  view.setFloat32(108, NIFTI_HEADER, true)
  view.setFloat32(112, 1, true)
  bytes[123] = 2 // mm
  view.setInt16(254, 1, true)
  // Rows run down the slide, so y falls: other viewers show it upright.
  const affine = [dx, 0, 0, 0, 0, -dy, 0, (height - 1) * dy, 0, 0, 1, 0]
  for (const [i, value] of affine.entries())
    view.setFloat32(280 + 4 * i, value, true)
  bytes.set([0x6e, 0x2b, 0x31, 0], 344) // "n+1"
  bytes.set(img, NIFTI_HEADER)
  return gzip(bytes)
}

/** A mask file's labels, when it is on this drawing's grid. */
export async function readMask(
  file: File,
  { width, height }: Size,
): Promise<Uint8Array> {
  const refuse = () =>
    new Error(
      `${file.name} isn't a mask for this slide: it needs to be a ${width} × ${height} uint8 NIfTI, as Save mask writes.`,
    )
  const raw = new Uint8Array(await file.arrayBuffer())
  // Room for a header extension, which other tools add.
  const limit = width * height + 65536
  const bytes =
    raw[0] === 0x1f && raw[1] === 0x8b
      ? await gunzip(raw, limit).catch(() => {
          throw refuse()
        })
      : raw
  if (bytes.length < NIFTI_HEADER) throw refuse()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const dims = [0, 1, 2, 3, 4].map((i) => view.getInt16(40 + 2 * i, true))
  const start = view.getFloat32(108, true)
  if (
    view.getInt32(0, true) !== 348 ||
    view.getInt16(70, true) !== 2 ||
    dims[1] !== width ||
    dims[2] !== height ||
    (dims[0] > 2 && dims[3] > 1) ||
    (dims[0] > 3 && dims[4] > 1) ||
    !(start >= NIFTI_HEADER) ||
    bytes.length < start + width * height
  )
    throw refuse()
  return bytes.slice(start, start + width * height)
}

const ringArea = (ring: readonly Point[]): number => {
  let twice = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    twice += ring[j].x * ring[i].y - ring[i].x * ring[j].y
  return twice / 2
}

/**
 * An outline and its holes as one ring, cut through to each hole: a slide's
 * polygons have no holes, and filling them in would overstate the area.
 */
export function withHoles(outer: Point[], holes: Point[][]): Point[] {
  let ring = outer
  for (const hole of holes) {
    const inner =
      ringArea(hole) > 0 === ringArea(outer) > 0 ? [...hole].reverse() : hole
    let best = Infinity
    let at = 0
    let from = 0
    for (let i = 0; i < ring.length; i++)
      for (let j = 0; j < inner.length; j++) {
        const gap =
          (ring[i].x - inner[j].x) ** 2 + (ring[i].y - inner[j].y) ** 2
        if (gap >= best) continue
        best = gap
        at = i
        from = j
      }
    ring = [
      ...ring.slice(0, at + 1),
      ...inner.slice(from),
      ...inner.slice(0, from + 1),
      ...ring.slice(at),
    ]
  }
  return ring
}

/** The ink's regions, as outline shapes in slide px in their pens' colours. */
export function traceInk(drawing: SlideDrawing, slide: Size): SlideShape[] {
  const { width, height, img } = drawing
  const sx = slide.width / width
  const sy = slide.height / height
  const outlines = traceMaskSlice({
    img,
    dimsRAS: [3, width, height, 1],
    // Pixel centres sit half a pixel in.
    matRAS: [sx, 0, 0, sx / 2, 0, sy, 0, sy / 2, 0, 0, 1, 0, 0, 0, 0, 1],
    sliceType: 0,
    sliceIndex: 0,
  })
  const least = MIN_REGION * sx * sy
  const isRegion = (ring: Point[]) => Math.abs(ringArea(ring)) >= least
  const shapes: SlideShape[] = []
  let points = 0
  for (const [label, polygons] of outlines)
    for (const { outer, holes } of polygons) {
      if (!isRegion(outer)) continue
      const kept = holes.filter(isRegion)
      points += kept.reduce((sum, hole) => sum + hole.length, outer.length)
      if (points > MAX_SVG_POINTS)
        throw new Error(
          'That ink is too detailed to trace. Try a lower wand tolerance.',
        )
      shapes.push(polygonShape(withHoles(outer, kept), penColor(label).value))
    }
  return shapes
}

const polygonShape = (points: Point[], pen: number): SlideShape => ({
  tool: 'polygon',
  points,
  label: '',
  pen,
  isMeasure: false,
})

const fmt = (value: number) => String(Math.round(value * 100) / 100)
const escapeXML = (text: string) =>
  text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

/** The ink and shapes on a slide as an SVG in slide pixels; null when bare. */
export function slideSVG(params: {
  slide: Size
  /** The slide's rows run up the screen. */
  isYAxisUp: boolean
  drawing: SlideDrawing | null
  shapes: readonly DrawnShape[]
}): string | null {
  const { slide, isYAxisUp, drawing, shapes } = params
  if (!drawing && shapes.length === 0) return null
  const pt = ({ x, y }: Point) =>
    `${fmt(x)},${fmt(isYAxisUp ? slide.height - y : y)}`
  const path = (ring: readonly Point[]) => `M${ring.map(pt).join('L')}Z`
  const layers: string[] = []
  if (drawing) {
    const ink = traceInk(drawing, slide).map(
      ({ points, pen }) =>
        `<path d="${path(points)}" fill="${penColor(pen).css}" fill-opacity="0.7"/>`,
    )
    // Class "mask": Import SVG skips it, as it does a scan's ink.
    layers.push(`<g class="mask">\n${ink.join('\n')}\n</g>`)
  }
  const textSize = Math.max(slide.width, slide.height) / 80
  const drawn = shapes.map(({ tool, points, label, stats, pen }) => {
    const { css } = penColor(pen)
    const outline = slideAnnotationOutline(tool, points)
    const line = (ends: readonly Point[]) =>
      `<polyline points="${ends.map(pt).join(' ')}"/>`
    const marks =
      tool === 'point'
        ? ''
        : isClosedSlideTool(tool)
          ? `<path d="${path(outline)}"/>`
          : tool === 'bidirectional'
            ? line(points.slice(0, 2)) + line(points.slice(2, 4))
            : tool === 'arrow'
              ? line(points) + arrowHead(points, textSize).map(line).join('')
              : line(outline)
    const text = slideAnnotationText(label, stats)
    const at = pt(outline[0] ?? points[0]).split(',')
    return `<g fill="none" stroke="${css}" stroke-width="${fmt(textSize / 10)}">${marks}${
      text
        ? `<text x="${at[0]}" y="${at[1]}" fill="${css}" stroke="none" font-family="sans-serif" font-size="${fmt(textSize)}">${escapeXML(text)}</text>`
        : ''
    }</g>`
  })
  if (drawn.length) layers.push(`<g class="shapes">\n${drawn.join('\n')}\n</g>`)
  const { width, height } = slide
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" data-origin-mm="0 0" data-slide="${width} ${height}">
${layers.join('\n')}
</svg>
`
}

// Two strokes, not one bent line, which an import would take for a triangle.
function arrowHead([from, to]: readonly Point[], size: number): Point[][] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  return [0.5, -0.5].map((turn) => [
    to,
    {
      x: to.x - size * Math.cos(angle + turn),
      y: to.y - size * Math.sin(angle + turn),
    },
  ])
}

/**
 * An SVG's closed shapes in slide px. One Export SVG wrote for a slide this
 * size lands where it was drawn; any other is centred at `centre`, its units
 * being CSS px on screen at `scale` (CSS px per slide px).
 */
export function shapesFromSVG(
  svg: string,
  params: {
    slide: Size
    isYAxisUp: boolean
    centre: Point
    scale: number
    pen: number
  },
): SlideShape[] {
  const { slide, isYAxisUp, centre, scale, pen } = params
  const isOwn = svg.includes(`data-slide="${slide.width} ${slide.height}"`)
  // svgPolygons turns y up.
  const down = isYAxisUp ? -1 : 1
  const place = ({ x, y }: Point): Point =>
    isOwn
      ? { x, y: isYAxisUp ? slide.height + y : -y }
      : { x: centre.x + x / scale, y: centre.y - (down * y) / scale }
  const origin = { x: 0, y: 0 }
  const shapes = svgPolygons(svg, origin)
  // A scan's or another slide's export keeps its own place: centre it too.
  return (isOwn ? shapes : centred(shapes, origin)).flatMap(({ polygons }) =>
    polygons.map(({ outer, holes }) =>
      polygonShape(
        withHoles(
          outer.map(place),
          holes.map((hole) => hole.map(place)),
        ),
        pen,
      ),
    ),
  )
}
