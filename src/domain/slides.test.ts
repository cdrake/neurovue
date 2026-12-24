import { expect, test } from 'bun:test'
import { NVSlideAnnotations } from '@niivue/niivue'
import { bundleSlide } from './bundle'
import {
  maskFile,
  packInk,
  parsePackedInk,
  readMask,
  shapesFromSVG,
  slideSVG,
  traceInk,
  unpackInk,
} from './slideFiles'
import { emptySlideDrawing } from './slideInk'
import { parseSlideShapes, SlideShapeHistory } from './slideShapes'
import { frameViewport, type SlideFrame, slideFrame, slideName } from './slides'

test('a saved slide view shows the same region on a screen of another shape', () => {
  // Saved on a wide Mac window, reopened on a portrait iPhone.
  const frame = slideFrame(
    { centerX: 500, centerY: 300, scale: 2 },
    { widthCss: 1200, heightCss: 800 },
  )
  expect(frame).toEqual({ center: [500, 300], extent: [600, 400] })
  const phone = frameViewport(frame, { widthCss: 390, heightCss: 800 })
  expect(phone).toEqual({ centerX: 500, centerY: 300, scale: 0.65 })
})

test('a slide bundle with a broken frame opens fitted instead of failing', () => {
  const url = 'https://example.org/data/slide.ome.zarr/?token=abc'
  const bundle = (slide: object) =>
    ({
      manifest: { resources: [{ id: 'slide1', kind: 'slide', url }] },
      view: {
        panes: { main: { app: { slide: { resource: 'slide1', ...slide } } } },
      },
    }) as unknown as Parameters<typeof bundleSlide>[0]
  const good: SlideFrame = { center: [10, 20], extent: [300, 200] }
  expect(bundleSlide(bundle(good))).toEqual({
    url,
    frame: good,
    shapes: [],
    ink: null,
  })
  const channel = {
    visible: true,
    colormap: '#ff8800',
    calMin: null,
    calMax: 9,
  }
  const looks = { plane: { z: 2, t: 0 }, channels: [channel], blend: 'max' }
  expect(bundleSlide(bundle({ ...good, ...looks }))?.frame).toEqual({
    ...good,
    ...looks,
  } as SlideFrame)
  // NiiVue throws on a window the wrong way round.
  const flipped = [{ ...channel, calMin: 9 }]
  expect(
    bundleSlide(bundle({ ...good, channels: flipped, plane: { z: -1 } }))
      ?.frame,
  ).toEqual(good)
  expect(bundleSlide(bundle({ center: [10, 20] }))?.frame).toBeNull()
  expect(
    bundleSlide(bundle({ center: [10, 20], extent: [300] }))?.frame,
  ).toBeNull()
  expect(slideName(url)).toBe('slide.ome.zarr')
})

test('undo brings back a removed or relabelled slide shape', () => {
  const slide = new NVSlideAnnotations(() => undefined)
  const history = new SlideShapeHistory(slide, [], () => {})
  const points = [
    { x: 0, y: 0 },
    { x: 9, y: 9 },
  ]
  const id = slide.add('rectangle', points)?.id ?? ''
  history.setLabel(id, 'CA1', false)
  history.remove(history.drawn[0].id)
  expect(history.drawn).toHaveLength(0)
  history.undo()
  expect(history.drawn[0]?.label).toBe('CA1')
  history.undo()
  expect(history.drawn[0]?.label).toBe('')
})

test('undo steps back through drawn, reshaped and cleared slide shapes', () => {
  const p = (x: number, y: number) => ({ x, y })
  const saved = parseSlideShapes([
    {
      tool: 'arrow',
      points: [p(0, 0), p(5, 5)],
      label: 'saved',
      pen: 3,
      isMeasure: true,
    },
    // Another device's file: these must not reach the slide.
    { tool: 'laser', points: [p(0, 0)] },
    { tool: 'ellipse', points: [p(0, 0), { x: 'a', y: 1 }] },
    null,
  ])
  expect(saved).toHaveLength(1)
  expect(
    parseSlideShapes([{ tool: 'arrow', points: [p(0, 0), p(5, 5)] }])[0]?.pen,
  ).toBe(1)

  const slide = new NVSlideAnnotations(() => undefined)
  const history = new SlideShapeHistory(slide, saved, () => {})
  expect(history.canUndo).toBe(false)

  history.pen = 2
  const box = slide.add('rectangle', [p(0, 0), p(10, 10)])
  slide.setPoints(box?.id ?? '', [p(0, 0), p(20, 20)])
  history.clear(false)
  expect(slide.list()).toHaveLength(1)
  history.undo()
  expect(slide.list()[1]?.points[1]).toEqual(p(20, 20))
  history.undo()
  expect(slide.list()[1]?.points[1]).toEqual(p(10, 10))
  history.redo()
  expect(slide.list()[1]?.points[1]).toEqual(p(20, 20))
  // Undo adds the shapes afresh, with new ids; the colours must follow.
  expect(history.shapes.map(({ pen }) => pen)).toEqual([3, 2])
  history.undo()
  history.undo()
  expect(history.shapes).toEqual(saved)
  expect(history.canUndo).toBe(false)

  slide.add('arrow', [p(1, 1), p(2, 2)])
  expect(history.canRedo).toBe(false)
  // Clearing the shapes keeps the measurement.
  history.clear(false)
  expect(history.shapes).toEqual(saved)
})

test('ink on a slide survives its bundle, mask file and outline', async () => {
  const slide = { width: 8192, height: 4096 }
  const drawing = emptySlideDrawing(slide)
  expect([drawing.width, drawing.height]).toEqual([2048, 1024])
  // A 100 px square of pen 3 with a 20 px hole, off-centre both ways.
  for (let y = 200; y < 300; y++)
    drawing.img.fill(3, y * 2048 + 500, y * 2048 + 600)
  for (let y = 240; y < 260; y++)
    drawing.img.fill(0, y * 2048 + 540, y * 2048 + 560)

  const packed = parsePackedInk(
    JSON.parse(JSON.stringify(await packInk(drawing))),
  )
  if (!packed) throw new Error('not packed')
  expect((await unpackInk(packed)).img).toEqual(drawing.img)
  // A small file that unpacks past the size it states.
  await expect(unpackInk({ ...packed, height: 10 })).rejects.toThrow()

  const mask = new File([await maskFile(drawing, [1, 1])], 'a.nii.gz')
  expect(await readMask(mask, drawing)).toEqual(new Uint8Array(drawing.img))
  await expect(readMask(mask, { width: 9, height: 9 })).rejects.toThrow('a.nii')

  const [region, ...rest] = traceInk(drawing, slide)
  expect(rest).toEqual([])
  expect(region.pen).toBe(3)
  // 4 slide px a side of each ink px; the hole is cut out.
  const inside = Math.abs(area(region.points)) / 16
  expect(inside).toBeGreaterThan(9400)
  expect(inside).toBeLessThan(9700)
  const xs = region.points.map(({ x }) => x)
  expect(Math.min(...xs)).toBeCloseTo(2000, -1)
  expect(Math.max(...xs)).toBeCloseTo(2400, -1)
})

test('shapes exported from a slide import where they were drawn', () => {
  const slide = { width: 1000, height: 500 }
  const box = [
    { x: 100, y: 50 },
    { x: 200, y: 50 },
    { x: 200, y: 90 },
  ]
  for (const isYAxisUp of [false, true]) {
    const svg = slideSVG({
      slide,
      isYAxisUp,
      drawing: null,
      shapes: [
        { id: 'a', tool: 'polygon', points: box, label: 'a<b' },
        // Its head must not come back as a triangle.
        { id: 'b', tool: 'arrow', points: box.slice(0, 2), label: '' },
      ].map((shape) => ({
        ...shape,
        pen: 2,
        isMeasure: false,
        stats: {},
      })) as never,
    })
    const view = { isYAxisUp, centre: { x: 700, y: 300 }, scale: 1, pen: 1 }
    const back = shapesFromSVG(svg ?? '', { slide, ...view })
    expect(back).toHaveLength(1)
    const xs = back[0].points.map(({ x }) => x)
    const ys = back[0].points.map(({ y }) => y)
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([100, 200])
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([50, 90])
    // On a slide of another size it goes to the middle of the view.
    const other = shapesFromSVG(svg ?? '', {
      slide: { width: 900, height: 900 },
      ...view,
    })
    const mid = other[0].points.map(({ x }) => x)
    expect((Math.min(...mid) + Math.max(...mid)) / 2).toBeCloseTo(700)
  }
})

function area(ring: { x: number; y: number }[]): number {
  return (
    ring.reduce((sum, { x, y }, i) => {
      const next = ring[(i + 1) % ring.length]
      return sum + x * next.y - next.x * y
    }, 0) / 2
  )
}
