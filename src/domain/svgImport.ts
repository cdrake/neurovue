// An SVG's closed shapes as annotation polygons. Reads geometry only: the
// markup is tokenised here, never parsed into or rendered by the page.

export interface Point {
  x: number
  y: number
}
export interface Polygon {
  outer: Point[]
  holes: Point[][]
}
/** One shape element; `slice` when an Export SVG layer says where it was drawn. */
export interface ImportedShape {
  polygons: Polygon[]
  slice?: { sliceType: 0 | 1 | 2; mm: number }
}

/** Bounds what an untrusted file can make us hold (iOS memory is tight). */
export const MAX_SVG_POINTS = 100_000

type Matrix = [number, number, number, number, number, number]
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]
const CURVE_STEPS = 16
const ELLIPSE_STEPS = 64

// Content that isn't drawn where it stands; Export SVG's mask is voxel runs.
const SKIPPED = new Set([
  'defs',
  'clipPath',
  'mask',
  'symbol',
  'pattern',
  'marker',
  'text',
  'style',
  'script',
  'metadata',
])

/**
 * Each shape element's closed subpaths as polygons, in plane mm: user units as
 * mm, y flipped (x = X, y = −Y), as Export SVG writes them. A subpath starting
 * inside an earlier one of the same element is its hole. A file Export SVG
 * didn't write is centred on `centre`, since its origin means nothing here.
 */
export function svgPolygons(svg: string, centre: Point): ImportedShape[] {
  const exported = /data-origin-mm|data-slice-mm/.test(svg)
  const shapes: ImportedShape[] = []
  let pointCount = 0
  const stack: {
    matrix: Matrix
    skip: boolean
    sliceType?: string
    sliceMm?: string
  }[] = [{ matrix: IDENTITY, skip: false }]
  const markup = svg.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '')
  for (const tag of markup.matchAll(
    /<(\/?)([\w:-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g,
  )) {
    const [, closing, name, rawAttributes, selfClosing] = tag
    if (closing) {
      if (stack.length > 1) stack.pop()
      continue
    }
    const parent = stack[stack.length - 1]
    const attributes = parseAttributes(rawAttributes)
    const sliceType = attributes['data-slice-type'] ?? parent.sliceType
    const sliceMm = attributes['data-slice-mm'] ?? parent.sliceMm
    const skip =
      parent.skip ||
      SKIPPED.has(name) ||
      // Export SVG hides all but one slice's layer.
      (attributes.display === 'none' && !attributes['data-slice-mm']) ||
      (name === 'g' &&
        (attributes.id === 'mask' || attributes.class === 'mask') &&
        exported)
    const matrix = attributes.transform
      ? multiply(parent.matrix, parseTransform(attributes.transform))
      : parent.matrix
    if (!skip) {
      const subpaths = elementSubpaths(name, attributes)
      const polygons: Polygon[] = []
      for (const subpath of subpaths) {
        if (subpath.length < 3) continue
        pointCount += subpath.length
        if (pointCount > MAX_SVG_POINTS) {
          throw new Error(
            `That SVG has more than ${MAX_SVG_POINTS} points to import.`,
          )
        }
        // 0 − keeps a 0 from turning −0.
        const ring = subpath.map(([x, y]) => ({
          x: matrix[0] * x + matrix[2] * y + matrix[4],
          y: 0 - (matrix[1] * x + matrix[3] * y + matrix[5]),
        }))
        const outer = polygons.find((p) => contains(p.outer, ring[0]))
        if (outer) outer.holes.push(ring)
        else polygons.push({ outer: ring, holes: [] })
      }
      if (polygons.length) {
        const type = Number(sliceType)
        const mm = Number(sliceMm)
        shapes.push(
          (type === 0 || type === 1 || type === 2) &&
            sliceMm !== undefined &&
            Number.isFinite(mm)
            ? { polygons, slice: { sliceType: type, mm } }
            : { polygons },
        )
      }
    }
    if (!selfClosing) stack.push({ matrix, skip, sliceType, sliceMm })
  }
  return exported ? shapes : centred(shapes, centre)
}

/** Pasted text as SVG markup: an SVG as is, bare path data ("M0 0 …") wrapped in one. */
export function pastedSVG(text: string): string | null {
  if (/<svg[\s>]/i.test(text)) return text
  const d = text.trim()
  return /^[Mm][\sMmLlHhVvCcSsQqTtAaZz\d.,eE+-]*$/.test(d)
    ? `<svg><path d="${d}"/></svg>`
    : null
}

export function centred(
  shapes: ImportedShape[],
  centre: Point,
): ImportedShape[] {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const { polygons } of shapes)
    for (const { outer } of polygons)
      for (const { x, y } of outer) {
        minX = Math.min(minX, x)
        minY = Math.min(minY, y)
        maxX = Math.max(maxX, x)
        maxY = Math.max(maxY, y)
      }
  const dx = centre.x - (minX + maxX) / 2
  const dy = centre.y - (minY + maxY) / 2
  const shift = (ring: Point[]) =>
    ring.map(({ x, y }) => ({ x: x + dx, y: y + dy }))
  return shapes.map((shape) => ({
    ...shape,
    polygons: shape.polygons.map(({ outer, holes }) => ({
      outer: shift(outer),
      holes: holes.map(shift),
    })),
  }))
}

function parseAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  for (const [, key, doubleQuoted, singleQuoted] of raw.matchAll(
    /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
  )) {
    attributes[key] = doubleQuoted ?? singleQuoted
  }
  // An inline style wins over the attribute, as in a browser.
  for (const [, key, value] of (attributes.style ?? '').matchAll(
    /([\w-]+)\s*:\s*([^;]+)/g,
  )) {
    attributes[key] = value.trim()
  }
  return attributes
}

const numbers = (text = '') =>
  (text.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number)

// Lengths in user units; a unit suffix (mm, px) is read as user units.
const length = (text: string | undefined) => numbers(text)[0] ?? 0

function elementSubpaths(
  name: string,
  attributes: Record<string, string>,
): [number, number][][] {
  switch (name) {
    case 'path':
      return pathSubpaths(attributes.d ?? '')
    case 'polygon':
    case 'polyline': {
      const values = numbers(attributes.points)
      const ring: [number, number][] = []
      for (let i = 0; i + 1 < values.length; i += 2)
        ring.push([values[i], values[i + 1]])
      return [ring]
    }
    case 'rect': {
      const x = length(attributes.x)
      const y = length(attributes.y)
      const w = length(attributes.width)
      const h = length(attributes.height)
      if (w <= 0 || h <= 0) return []
      return [
        [
          [x, y],
          [x + w, y],
          [x + w, y + h],
          [x, y + h],
        ],
      ]
    }
    case 'circle':
    case 'ellipse': {
      const rx = length(attributes.r ?? attributes.rx)
      const ry = length(attributes.r ?? attributes.ry)
      if (rx <= 0 || ry <= 0) return []
      const cx = length(attributes.cx)
      const cy = length(attributes.cy)
      return [
        Array.from({ length: ELLIPSE_STEPS }, (_, i) => {
          const angle = (2 * Math.PI * i) / ELLIPSE_STEPS
          return [cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)]
        }),
      ]
    }
    default:
      return []
  }
}

/** Path data as point lists, one per subpath, with curves and arcs flattened. */
export function pathSubpaths(d: string): [number, number][][] {
  const subpaths: [number, number][][] = []
  let current: [number, number][] = []
  let index = 0
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  // The last curve's second control point, for S and T reflections.
  let controlX = 0
  let controlY = 0
  let previous = ''

  const skipSeparators = () => {
    while (index < d.length && /[\s,]/.test(d[index])) index++
  }
  const readNumber = () => {
    skipSeparators()
    const match = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(
      d.slice(index),
    )
    if (!match) throw new Error('That SVG has path data it can’t read.')
    index += match[0].length
    return Number(match[0])
  }
  // Arc flags may run together with no separator ("a1 1 0 011 1").
  const readFlag = () => {
    skipSeparators()
    return d[index++] === '1'
  }
  // A subpath drawn on from a Z starts where that one did.
  const lineTo = (nextX: number, nextY: number) => {
    if (!current.length) current.push([x, y])
    x = nextX
    y = nextY
    current.push([x, y])
  }
  const flush = () => {
    if (current.length) subpaths.push(current)
    current = []
  }

  while (index < d.length) {
    skipSeparators()
    if (index >= d.length) break
    let command = d[index]
    if (/[a-zA-Z]/.test(command)) index++
    else if (/[^Zz]/.test(previous))
      command = previous === 'M' ? 'L' : previous === 'm' ? 'l' : previous
    else throw new Error('That SVG has path data it can’t read.')
    const relative = command === command.toLowerCase()
    const ox = relative ? x : 0
    const oy = relative ? y : 0
    const upper = command.toUpperCase()
    if (upper !== 'C' && upper !== 'S' && upper !== 'Q' && upper !== 'T') {
      controlX = x
      controlY = y
    }
    switch (upper) {
      case 'M':
        flush()
        x = ox + readNumber()
        y = oy + readNumber()
        current.push([x, y])
        startX = x
        startY = y
        break
      case 'L':
        lineTo(ox + readNumber(), oy + readNumber())
        break
      case 'H':
        lineTo(ox + readNumber(), y)
        break
      case 'V':
        lineTo(x, oy + readNumber())
        break
      case 'C':
      case 'S': {
        const [x1, y1] =
          upper === 'C'
            ? [ox + readNumber(), oy + readNumber()]
            : /[CcSs]/.test(previous)
              ? [2 * x - controlX, 2 * y - controlY]
              : [x, y]
        const x2 = ox + readNumber()
        const y2 = oy + readNumber()
        const endX = ox + readNumber()
        const endY = oy + readNumber()
        const [x0, y0] = [x, y]
        for (let i = 1; i <= CURVE_STEPS; i++) {
          const t = i / CURVE_STEPS
          const s = 1 - t
          lineTo(
            s * s * s * x0 +
              3 * s * s * t * x1 +
              3 * s * t * t * x2 +
              t * t * t * endX,
            s * s * s * y0 +
              3 * s * s * t * y1 +
              3 * s * t * t * y2 +
              t * t * t * endY,
          )
        }
        controlX = x2
        controlY = y2
        break
      }
      case 'Q':
      case 'T': {
        const [x1, y1] =
          upper === 'Q'
            ? [ox + readNumber(), oy + readNumber()]
            : /[QqTt]/.test(previous)
              ? [2 * x - controlX, 2 * y - controlY]
              : [x, y]
        const endX = ox + readNumber()
        const endY = oy + readNumber()
        const [x0, y0] = [x, y]
        for (let i = 1; i <= CURVE_STEPS; i++) {
          const t = i / CURVE_STEPS
          const s = 1 - t
          lineTo(
            s * s * x0 + 2 * s * t * x1 + t * t * endX,
            s * s * y0 + 2 * s * t * y1 + t * t * endY,
          )
        }
        controlX = x1
        controlY = y1
        break
      }
      case 'A': {
        const rx = Math.abs(readNumber())
        const ry = Math.abs(readNumber())
        const rotation = (readNumber() * Math.PI) / 180
        const large = readFlag()
        const sweep = readFlag()
        const endX = ox + readNumber()
        const endY = oy + readNumber()
        for (const [px, py] of arcPoints(
          x,
          y,
          rx,
          ry,
          rotation,
          large,
          sweep,
          endX,
          endY,
        ))
          lineTo(px, py)
        break
      }
      case 'Z':
        x = startX
        y = startY
        flush()
        break
      default:
        throw new Error('That SVG has path data it can’t read.')
    }
    previous = command
  }
  flush()
  return subpaths
}

// The SVG spec's endpoint-to-centre conversion (F.6.5), flattened.
function arcPoints(
  x0: number,
  y0: number,
  rx: number,
  ry: number,
  rotation: number,
  large: boolean,
  sweep: boolean,
  x: number,
  y: number,
): [number, number][] {
  if (rx === 0 || ry === 0) return [[x, y]]
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  const dx = (x0 - x) / 2
  const dy = (y0 - y) / 2
  const x1 = cos * dx + sin * dy
  const y1 = -sin * dx + cos * dy
  const scale = Math.max(
    1,
    Math.sqrt((x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)),
  )
  rx *= scale
  ry *= scale
  const numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
  const denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1
  const factor =
    (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, numerator / denominator))
  const cx1 = (factor * rx * y1) / ry
  const cy1 = (-factor * ry * x1) / rx
  const cx = cos * cx1 - sin * cy1 + (x0 + x) / 2
  const cy = sin * cx1 + cos * cy1 + (y0 + y) / 2
  const angle = (ux: number, uy: number, vx: number, vy: number) =>
    Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  const start = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
  let delta = angle(
    (x1 - cx1) / rx,
    (y1 - cy1) / ry,
    (-x1 - cx1) / rx,
    (-y1 - cy1) / ry,
  )
  if (!sweep && delta > 0) delta -= 2 * Math.PI
  if (sweep && delta < 0) delta += 2 * Math.PI
  const steps = Math.max(
    1,
    Math.ceil(Math.abs(delta) / (Math.PI / CURVE_STEPS)),
  )
  const points: [number, number][] = []
  for (let i = 1; i <= steps; i++) {
    const theta = start + (delta * i) / steps
    const ex = rx * Math.cos(theta)
    const ey = ry * Math.sin(theta)
    points.push([cos * ex - sin * ey + cx, sin * ex + cos * ey + cy])
  }
  return points
}

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ]
}

function parseTransform(text: string): Matrix {
  let matrix = IDENTITY
  for (const [, name, args] of text.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const [a = 0, b, c, d, e, f] = numbers(args)
    let step: Matrix = IDENTITY
    switch (name) {
      case 'matrix':
        step = [a, b ?? 0, c ?? 0, d ?? 0, e ?? 0, f ?? 0]
        break
      case 'translate':
        step = [1, 0, 0, 1, a, b ?? 0]
        break
      case 'scale':
        step = [a, 0, 0, b ?? a, 0, 0]
        break
      case 'rotate': {
        const r = (a * Math.PI) / 180
        const [cx, cy] = [b ?? 0, c ?? 0]
        step = multiply(
          multiply(
            [1, 0, 0, 1, cx, cy],
            [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0],
          ),
          [1, 0, 0, 1, -cx, -cy],
        )
        break
      }
      case 'skewX':
        step = [1, 0, Math.tan((a * Math.PI) / 180), 1, 0, 0]
        break
      case 'skewY':
        step = [1, Math.tan((a * Math.PI) / 180), 0, 1, 0, 0]
        break
    }
    matrix = multiply(matrix, step)
  }
  return matrix
}

// Even-odd ray cast.
function contains(ring: Point[], { x, y }: Point): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]
    const b = ring[j]
    if (
      a.y > y !== b.y > y &&
      x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x
    )
      inside = !inside
  }
  return inside
}
