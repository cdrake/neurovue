import { type PolygonWithHoles, polygonBoolean } from '@niivue/niivue'
import { PLANES, type PlaneSliceType } from './svgExport'

/**
 * One slice of a RAS drawing bitmap as outlines in plane mm (x = first in-plane
 * axis, y = second, as annotation polygons are), one region set per label:
 * each row's runs of a label as voxel-edged rectangles, unioned.
 */
export function traceMaskSlice(params: {
  img: ArrayLike<number>
  /** [n, x, y, z], as NiiVue's dimsRAS. */
  dimsRAS: ArrayLike<number>
  /** Row-major RAS voxel → world mm. */
  matRAS: ArrayLike<number>
  sliceType: PlaneSliceType
  sliceIndex: number
}): Map<number, PolygonWithHoles[]> {
  const { img, dimsRAS, matRAS, sliceType, sliceIndex } = params
  const { u, h, depth } = PLANES[sliceType]
  const steps = [1, dimsRAS[1], dimsRAS[1] * dimsRAS[2]]
  const uStep = steps[u]
  const hStep = steps[h]
  const width = dimsRAS[u + 1]
  const height = dimsRAS[h + 1]
  const m = (row: number, col: number) => matRAS[row * 4 + col]
  // Voxel (i, j) on this slice spans i ± ½, j ± ½: its edges in plane mm.
  const point = (i: number, j: number) => ({
    x: m(u, u) * i + m(u, h) * j + m(u, depth) * sliceIndex + m(u, 3),
    y: m(h, u) * i + m(h, h) * j + m(h, depth) * sliceIndex + m(h, 3),
  })
  const runs = new Map<number, PolygonWithHoles[]>()
  const base = sliceIndex * steps[depth]
  for (let j = 0; j < height; j++) {
    const row = base + j * hStep
    let i = 0
    while (i < width) {
      const label = img[row + i * uStep]
      const start = i
      while (i < width && img[row + i * uStep] === label) i++
      if (label === 0) continue
      const rect = {
        outer: [
          point(start - 0.5, j - 0.5),
          point(i - 0.5, j - 0.5),
          point(i - 0.5, j + 0.5),
          point(start - 0.5, j + 0.5),
        ],
        holes: [],
      }
      const list = runs.get(label)
      if (list) list.push(rect)
      else runs.set(label, [rect])
    }
  }
  const outlines = new Map<number, PolygonWithHoles[]>()
  for (const [label, rects] of runs)
    outlines.set(
      label,
      polygonBoolean('union', rects, []).map(({ outer, holes }) => ({
        outer: dropCollinear(outer),
        holes: holes.map(dropCollinear),
      })),
    )
  return outlines
}

type Point = { x: number; y: number }

// The union keeps a vertex at every voxel step along a straight edge.
function dropCollinear(ring: Point[]): Point[] {
  return ring.filter((point, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length]
    const next = ring[(i + 1) % ring.length]
    const ax = point.x - prev.x
    const ay = point.y - prev.y
    const bx = next.x - point.x
    const by = next.y - point.y
    return (
      Math.abs(ax * by - ay * bx) >
      1e-9 * Math.hypot(ax, ay) * Math.hypot(bx, by)
    )
  })
}
