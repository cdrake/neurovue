import { expect, test } from 'bun:test'
import type { NVSlide, SlideView } from '@niivue/niivue'
import { SlideInk } from './slideInk'

function makeInk() {
  const canvas = Object.assign(new EventTarget(), {
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  })
  const view = {
    canvas,
    addOverlay: () => () => {},
    requestRender() {},
    screen: () => ({}),
  }
  const slide = {
    manifest: { width: 1000, height: 1000, levels: [] },
    screenToSlide: (x: number, y: number) => ({ x, y }),
    isYAxisUp: () => false,
  }
  const ink = new SlideInk(
    view as unknown as SlideView,
    slide as unknown as NVSlide,
    null,
    { change() {}, pencil() {}, error() {} },
  )
  ink.tool = 'pen'
  const point = (type: string, pointerType: string, x: number) =>
    canvas.dispatchEvent(
      Object.assign(new Event(type), {
        pointerType,
        pointerId: pointerType === 'pen' ? 1 : 2,
        isPrimary: true,
        button: 0,
        pressure: 0.5,
        clientX: x,
        clientY: 500,
      }),
    )
  const inkAt = (x: number) => ink.ensure().img[500 * 1000 + x]
  return { ink, point, inkAt }
}

test('a palm landing during a pencil stroke leaves the stroke alone', () => {
  const { ink, point, inkAt } = makeInk()
  point('pointerdown', 'pen', 100)
  point('pointerdown', 'touch', 700)
  point('pointermove', 'pen', 300)
  point('pointerup', 'pen', 300)
  expect(inkAt(100)).not.toBe(0)
  expect(inkAt(300)).not.toBe(0)
  expect(inkAt(700)).toBe(0)
  expect(ink.hasInk).toBe(true)
})

test('cleared ink comes back with undo', () => {
  const { ink, point, inkAt } = makeInk()
  point('pointerdown', 'pen', 100)
  point('pointerup', 'pen', 100)
  ink.clear()
  expect(ink.hasInk).toBe(false)
  expect(ink.canUndo).toBe(true)
  ink.undo()
  expect(inkAt(100)).not.toBe(0)
})
