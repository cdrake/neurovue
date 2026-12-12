import { expect, test } from 'bun:test'
import { bundleSlide } from './bundle'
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
  expect(bundleSlide(bundle(good))).toEqual({ url, frame: good })
  expect(bundleSlide(bundle({ center: [10, 20] }))?.frame).toBeNull()
  expect(
    bundleSlide(bundle({ center: [10, 20], extent: [300] }))?.frame,
  ).toBeNull()
  expect(slideName(url)).toBe('slide.ome.zarr')
})
