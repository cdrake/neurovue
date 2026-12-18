import { expect, test } from 'bun:test'
import { composeStackSVG } from './svgExport'
import { pastedSVG, svgPolygons } from './svgImport'

const matRAS = [2, 0, 0, -10, 0, 2, 0, -20, 0, 0, 2, -30, 0, 0, 0, 1]
const far = { x: 500, y: 500 }

test('Export SVG reads back as the same plane-mm polygons on their slices, mask left out', () => {
  // As annotationsToSVG writes a square with a triangular hole, origin (-4, 6).
  const shapes =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 6" width="8" height="6">\n  <g data-slice-type="0" data-slice-plane="AXIAL" data-origin-mm="-4 6" transform="translate(0 0)">\n    <path d="M 0 6 L 8 6 L 8 0 L 0 0 Z M 3 4 L 5 4 L 5 2 Z" fill="rgba(255,0,0,0)" fill-rule="evenodd" />\n  </g>\n</svg>\n'
  const drawing =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20" width="10" height="20">\n  <rect x="1" y="2" width="3" height="1" fill="#ff0000" />\n</svg>\n'
  const svg = composeStackSVG({
    matRAS,
    dimsRAS: [3, 10, 20, 30],
    stacks: [
      {
        sliceType: 0,
        shownIndex: 5,
        slices: [
          { sliceIndex: 5, drawing, shapes },
          { sliceIndex: 7, drawing, shapes },
        ],
      },
    ],
  })
  const xy = (points: { x: number; y: number }[]) =>
    points.map(({ x, y }) => [x, y])
  const imported = svgPolygons(svg ?? '', far)
  expect(imported.map(({ slice }) => slice)).toEqual([
    { sliceType: 0, mm: -20 },
    { sliceType: 0, mm: -16 },
  ])
  const [{ polygons }] = imported
  expect(polygons).toHaveLength(1)
  expect(xy(polygons[0].outer)).toEqual([
    [-4, 0],
    [4, 0],
    [4, 6],
    [-4, 6],
  ])
  expect(polygons[0].holes.map(xy)).toEqual([
    [
      [-1, 2],
      [1, 2],
      [1, 4],
    ],
  ])
})

test('a drawing from elsewhere lands centred, its curves and transforms applied', () => {
  // A unit circle as two relative arcs with run-together flags, scaled 10×.
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg"><defs><rect width="99" height="99"/></defs><g transform="translate(100 100) scale(10)"><path d="m-1 0a1 1 0 011 1 1 1 0 01-1-1a1 1 0 1 1 2 0z"/></g><rect x="0" y="0" width="0" height="5"/></svg>'
  const [
    {
      polygons: [{ outer, holes }],
      slice,
    },
  ] = svgPolygons(svg, { x: 3, y: 7 })
  expect(slice).toBeUndefined()
  expect(holes).toEqual([])
  const xs = outer.map((p) => p.x)
  const ys = outer.map((p) => p.y)
  expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(3)
  expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(7)
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(20)
})

test('pasted path data becomes a shape; other pasted text is left alone', () => {
  const svg = pastedSVG(' M0 0 h10 v10 h-10 z\n')
  expect(svg).not.toBeNull()
  expect(
    svgPolygons(svg ?? '', { x: 0, y: 0 })[0].polygons[0].outer,
  ).toHaveLength(4)
  expect(pastedSVG('Monday')).toBeNull()
})
