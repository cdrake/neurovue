// NiiVue's single-plane slice types and their RAS axes: the two in-plane axes
// (as drawingToSVG's rect x/y and annotationsToSVG's mm x/y) and the depth.
export const PLANES = {
  0: { u: 0, h: 1, depth: 2 }, // axial
  1: { u: 0, h: 2, depth: 1 }, // coronal
  2: { u: 1, h: 2, depth: 0 }, // sagittal
} as const

export type PlaneSliceType = keyof typeof PLANES

export function isPlaneSliceType(
  sliceType: number,
): sliceType is PlaneSliceType {
  return sliceType in PLANES
}

/**
 * The RAS voxel index of the slice through `depthMm`.
 * shortcut: reads the depth axis off matRAS's diagonal, so an oblique volume
 * can pick a neighbouring slice; solve the full affine if that matters.
 */
export function sliceIndexAt(
  sliceType: PlaneSliceType,
  matRAS: ArrayLike<number>,
  depthMm: number,
): number {
  const d = PLANES[sliceType].depth
  return Math.round((depthMm - matRAS[d * 4 + 3]) / matRAS[d * 4 + d])
}

/** The world-mm depth of a slice's centre, sliceIndexAt's inverse. */
export function sliceDepthMm(
  sliceType: PlaneSliceType,
  matRAS: ArrayLike<number>,
  sliceIndex: number,
): number {
  const d = PLANES[sliceType].depth
  return matRAS[d * 4 + d] * sliceIndex + matRAS[d * 4 + 3]
}

const fmt = (value: number) => String(Math.round(value * 1000) / 1000)

const PLANE_NAMES = { 0: 'Axial', 1: 'Coronal', 2: 'Sagittal' } as const
const GAP_MM = 10

export interface SliceLayers {
  sliceIndex: number
  /** drawingToSVG's voxel runs for this slice. */
  drawing: string | null
  /** annotationsToSVG's shapes on this slice. */
  shapes: string | null
}

export interface PlaneStack {
  sliceType: PlaneSliceType
  /** The slice left visible; the others are hidden layers. */
  shownIndex: number
  slices: SliceLayers[]
}

/**
 * One slice's painted mask (voxel units) and vector shapes (plane mm) in world
 * mm, y up: x = first in-plane mm axis, y = −second. Null when it holds neither.
 */
function sliceLayers(
  sliceType: PlaneSliceType,
  matRAS: ArrayLike<number>,
  dimsRAS: ArrayLike<number>,
  slice: SliceLayers,
): { box: number[]; body: string } | null {
  const { u, h, depth } = PLANES[sliceType]
  const m = (row: number, col: number) => matRAS[row * 4 + col]
  const drawing = slice.drawing?.includes('<rect') ? slice.drawing : null
  const origin = slice.shapes?.match(/data-origin-mm="([^ "]+) ([^"]+)"/)
  if (!drawing && !origin) return null

  // Rect (x, y) is voxel (u, h) = (x − ½, y − ½) at depth k: its edge, not centre.
  const k = slice.sliceIndex
  const a = m(u, u)
  const c = m(u, h)
  const e = m(u, depth) * k + m(u, 3) - 0.5 * (m(u, u) + m(u, h))
  const b = -m(h, u)
  const d = -m(h, h)
  const f = -(m(h, depth) * k + m(h, 3) - 0.5 * (m(h, u) + m(h, h)))
  const width = dimsRAS[u + 1]
  const height = dimsRAS[h + 1]
  const xs: number[] = []
  const ys: number[] = []
  for (const [x, y] of [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ]) {
    xs.push(a * x + c * y + e)
    ys.push(b * x + d * y + f)
  }

  const inner = (svg: string) => svg.replace(/^\s*<svg[^>]*>|<\/svg>\s*$/g, '')
  const layers: string[] = []
  if (drawing) {
    layers.push(
      `<g class="mask" transform="matrix(${[a, b, c, d, e, f].map(fmt).join(' ')})" shape-rendering="crispEdges">${inner(drawing)}</g>`,
    )
  }
  if (origin && slice.shapes) {
    // Paths are panel-local: x − originX, originY − y.
    layers.push(
      `<g class="shapes" transform="translate(${fmt(Number(origin[1]))} ${fmt(-Number(origin[2]))})">${inner(slice.shapes)}</g>`,
    )
  }
  return {
    box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    body: layers.join('\n'),
  }
}

/**
 * Slices of each plane as one SVG: a panel per plane, side by side, in that
 * plane's world mm, and a layer per slice (an Inkscape layer, `data-slice-mm`
 * its depth) holding its mask and shapes. Null when no slice holds either.
 */
export function composeStackSVG(params: {
  /** Row-major RAS voxel → world mm. */
  matRAS: ArrayLike<number>
  /** [n, x, y, z], as NiiVue's dimsRAS. */
  dimsRAS: ArrayLike<number>
  stacks: PlaneStack[]
}): string | null {
  const { matRAS, dimsRAS } = params
  const panels: string[] = []
  let x = 0
  let height = 0
  for (const { sliceType, shownIndex, slices } of params.stacks) {
    const laid = slices.flatMap((slice) => {
      const layers = sliceLayers(sliceType, matRAS, dimsRAS, slice)
      return layers ? [{ slice, layers }] : []
    })
    if (laid.length === 0) continue
    const shown = laid.some(({ slice }) => slice.sliceIndex === shownIndex)
      ? shownIndex
      : laid[0].slice.sliceIndex
    const box = laid.map(({ layers }) => layers.box)
    const minX = Math.min(...box.map((b) => b[0]))
    const minY = Math.min(...box.map((b) => b[1]))
    const spanX = Math.max(...box.map((b) => b[2])) - minX
    const spanY = Math.max(...box.map((b) => b[3])) - minY
    const groups = laid.map(({ slice, layers }) => {
      const mm = fmt(sliceDepthMm(sliceType, matRAS, slice.sliceIndex))
      const hidden = slice.sliceIndex === shown ? '' : ' display="none"'
      return `<g inkscape:groupmode="layer" inkscape:label="${PLANE_NAMES[sliceType]} ${mm} mm" data-slice-mm="${mm}"${hidden}>\n${layers.body}\n</g>`
    })
    panels.push(
      `<svg x="${fmt(x)}" y="0" width="${fmt(spanX)}" height="${fmt(spanY)}" viewBox="${[minX, minY, spanX, spanY].map(fmt).join(' ')}" data-slice-type="${sliceType}">\n${groups.join('\n')}\n</svg>`,
    )
    x += spanX + GAP_MM
    height = Math.max(height, spanY)
  }
  if (panels.length === 0) return null
  const width = x - GAP_MM
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" viewBox="0 0 ${fmt(width)} ${fmt(height)}" width="${fmt(width)}mm" height="${fmt(height)}mm">
${panels.join('\n')}
</svg>
`
}
