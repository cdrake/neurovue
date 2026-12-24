import { expect, test } from 'bun:test'
import { NVSlideAnnotations } from '@niivue/niivue'
import { bundleSlide } from './bundle'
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
  })
  expect(bundleSlide(bundle({ center: [10, 20] }))?.frame).toBeNull()
  expect(
    bundleSlide(bundle({ center: [10, 20], extent: [300] }))?.frame,
  ).toBeNull()
  expect(slideName(url)).toBe('slide.ome.zarr')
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
