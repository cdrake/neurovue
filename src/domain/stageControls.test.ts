import { expect, test } from 'bun:test'
import type { OverlayFrame } from '@niivue/niivue'
import type { StageControlsState } from './stageControls'

// A phone: coarse pointer, so 44 px controls. `landscape` is the short query.
const landscape = { matches: false }
globalThis.matchMedia = ((query: string) =>
  query.includes('max-height') ? landscape : { matches: true }) as never
// Imported after: COARSE_POINTER is read at load. Its own copy, since another
// test file may have loaded the module with a fine pointer.
const coarseModule = './stageControls?coarse'
const { overlayClearance, StageControls, TappableSliderOverlay } =
  (await import(coarseModule)) as typeof import('./stageControls')

type Spec = {
  x: number
  y: number
  width?: number
  label?: string
  segments?: unknown[]
  segmentWidth?: number
}

// Stand-ins for uikit's overlays, with fixed widths in place of font metrics.
class FakeOverlay {
  readonly specs = new Map<string, Spec>()
  constructor(readonly measure: (spec: Spec) => number) {}
  get ids() {
    return [...this.specs.keys()]
  }
  add(spec: Spec & { id: string }) {
    this.specs.set(spec.id, spec)
  }
  update(id: string, patch: Partial<Spec>) {
    this.specs.set(id, { ...(this.specs.get(id) as Spec), ...patch })
  }
  remove(id: string) {
    this.specs.delete(id)
  }
  getLayout(id: string) {
    const spec = this.specs.get(id)
    return spec && { ...spec, width: this.measure(spec), height: 44 }
  }
  setValue() {}
  blur() {}
}
class FakeButtons extends FakeOverlay {
  addButton = this.add
  updateButton = this.update
  removeButton = this.remove
}
class FakeSegmenteds extends FakeOverlay {
  override getLayout(id: string) {
    const layout = super.getLayout(id)
    const width = this.specs.get(id)?.segmentWidth ?? 60
    return (
      layout && { ...layout, segments: layout.segments?.map(() => ({ width })) }
    )
  }
  addSegmented = this.add
  updateSegmented = this.update
  removeSegmented = this.remove
}
class FakeSliders extends FakeOverlay {
  isDragging = false
  addSlider = this.add
  updateSlider = this.update
  removeSlider = this.remove
}

// NeuroVue's draw tools.
const tools = [
  { id: 'pen', label: 'Pen' },
  { id: 'fill', label: 'Fill' },
  { id: 'bucket', label: 'Bucket' },
  { id: 'wand', label: 'Wand' },
  { id: 'eraser', label: 'Erase' },
]
const colors = ['Red', 'Green', 'Blue', 'Yellow', 'Cyan', 'Pink', 'White'].map(
  (name, value) => ({ value: value + 1, name, css: '#ff0000' }),
)
const phone: StageControlsState = {
  magnify: false,
  magnifyZoom: null,
  box: { active: false, enabled: true },
  levels: null,
  viewModes: ['Ax', 'Co', 'Sa', '3D'].map((label) => ({ id: label, label })),
  viewMode: 'Ax',
  hasVolume: true,
  look: null,
  measure: { active: false, tools, tool: 'pen' },
  shapes: { active: false, tools, tool: 'pen' },
  draw: {
    active: true,
    enabled: true,
    tools,
    tool: 'pen',
    hasDrawing: true,
    canSend: true,
  },
  canExport: true,
  palette: {
    colors,
    penValue: 1,
    sizes: [1, 3, 6].map((size) => ({ size, name: `${size}` })),
    brushSize: 3,
    eraser: false,
  },
  wand: null,
  slice: { label: 'Axial', value: 3, max: 9, marks: [] },
  clip: null,
}

test.each([
  ['pen', phone],
  [
    'wand',
    {
      ...phone,
      palette: {
        ...(phone.palette as NonNullable<StageControlsState['palette']>),
        sizes: [],
      },
      wand: { tolerance: 0.1, volume: false },
    },
  ],
  [
    'shapes palette',
    {
      ...phone,
      draw: {
        ...(phone.draw as NonNullable<StageControlsState['draw']>),
        active: false,
      },
      shapes: {
        active: true,
        enabled: true,
        tools: [
          'freehand',
          'rectangle',
          'ellipse',
          'arrow',
          'spline',
          'bezier',
          'livewire',
          'text',
        ].map((id) => ({ id, label: id.slice(0, 7) })),
        tool: 'freehand',
      },
      palette: {
        ...(phone.palette as NonNullable<StageControlsState['palette']>),
        sizes: [],
      },
    },
  ],
])('the %s settings fit a 375 px stage', (_, state) => {
  const overlays = [
    new FakeButtons((spec) => spec.width ?? 18 + 8 * (spec.label?.length ?? 0)),
    new FakeSegmenteds(
      (spec) => (spec.segmentWidth ?? 60) * (spec.segments?.length ?? 0),
    ),
    new FakeSliders((spec) => spec.width ?? 0),
  ]
  const controls = new StageControls({
    metrics: { glyphs: new Map() },
  } as never)
  const [buttons, segmenteds, sliders] = overlays
  Object.assign(controls, {
    buttons,
    segmenteds,
    sliders,
    controls: { requestRedraw() {}, drawOverlay() {} },
  })
  controls.update(state as StageControlsState, {} as never)
  controls.drawOverlay({
    bounds: { width: 375, height: 700 },
    dpr: 1,
  } as OverlayFrame)
  const placed = overlays.flatMap((o) =>
    o.ids.map((id) => {
      const box = o.getLayout(id) as Spec & { width: number }
      return { id, right: box.x + box.width }
    }),
  )
  // Drawing's tool palette counts each of its items.
  const palette = (
    controls as unknown as {
      palette: { getLayout(): { items: { x: number; width: number }[] } | null }
    }
  ).palette.getLayout()
  for (const [i, item] of (palette?.items ?? []).entries()) {
    placed.push({ id: `palette-${i}`, right: item.x + item.width })
  }
  expect(placed.length).toBeGreaterThan(15)
  // Drawing and shapes pick their tools on the palette, not a picker.
  expect(
    palette?.items.some((item) => 'kind' in item && item.kind === 'tool'),
  ).toBe(true)
  // Inside the 14 px edge margin.
  expect(placed.filter((control) => control.right > 361)).toEqual([])
})

test('the tools fold away, and the slice slider gives way to them', () => {
  const buttons = new FakeButtons((spec) => spec.width ?? 60)
  const sliders = new FakeSliders((spec) => spec.width ?? 0)
  const controls = new StageControls({
    metrics: { glyphs: new Map() },
  } as never)
  Object.assign(controls, {
    buttons,
    segmenteds: new FakeSegmenteds((spec) => 60 * (spec.segments?.length ?? 0)),
    sliders,
    controls: { requestRedraw() {}, drawOverlay() {} },
  })
  const state = {
    ...phone,
    slice: { label: 'Axial', value: 0, max: 9, marks: [] },
  } as StageControlsState
  controls.update(state, {} as never)
  // A landscape phone's short pane.
  const frame = { bounds: { width: 375, height: 300 }, dpr: 1 }
  controls.drawOverlay(frame as OverlayFrame)
  expect(buttons.ids).toContain('draw')
  expect(sliders.ids).not.toContain('slice')

  const toggle = buttons.specs.get('tools') as unknown as { onClick(): void }
  toggle.onClick()
  controls.drawOverlay(frame as OverlayFrame)
  expect(buttons.ids).toEqual(['tools'])
  expect(sliders.ids).toEqual(['slice'])
})

// iPhone portrait, iPhone landscape, a Mac window, and a pane too short for any.
test.each([
  [375, 650, 3, 3],
  [844, 390, 3, 1],
  [1400, 900, 3, 1],
  [375, 220, 0, 0],
])('the slice sliders at %d x %d', (width, height, count, rows) => {
  const sliders = new FakeSliders((spec) => spec.width ?? 0)
  const controls = new StageControls({
    metrics: { glyphs: new Map() },
  } as never)
  Object.assign(controls, {
    buttons: new FakeButtons((spec) => spec.width ?? 60),
    segmenteds: new FakeSegmenteds((spec) => 60 * (spec.segments?.length ?? 0)),
    sliders,
    controls: { requestRedraw() {}, drawOverlay() {} },
  })
  const state = {
    ...phone,
    draw: null,
    palette: null,
    slice: null,
    planes: [2, 1, 0].map((axis) => ({
      axis,
      label: `${axis}`,
      value: 0,
      max: 9,
    })),
  } as StageControlsState
  controls.update(state, {} as never)
  controls.drawOverlay({ bounds: { width, height }, dpr: 1 } as OverlayFrame)
  const placed = [...sliders.specs.values()] as (Spec & {
    x: number
    y: number
  })[]
  expect(placed.length).toBe(count)
  expect(new Set(placed.map(({ y }) => y)).size).toBe(rows)
  for (const { x, width: w = 0 } of placed) {
    expect(x).toBeGreaterThanOrEqual(0)
    expect(x + w).toBeLessThanOrEqual(width)
  }
})

type Palette = {
  isShown: boolean
  measure(): { reach: number } | null
  getLayout(): {
    y: number
    height: number
    items: {
      kind: string
      id: string
      x: number
      y: number
      width: number
      height: number
    }[]
  } | null
  pointerDown(x: number, y: number): boolean
  pointerUp(x: number, y: number): boolean
  keyDown(e: { key: string }): boolean
}
// Drawing on a phone, with uikit's real tool palette.
function drawingStage(picked: string[] = []) {
  const buttons = new FakeButtons((spec) => spec.width ?? 60)
  const controls = new StageControls({
    metrics: { glyphs: new Map() },
  } as never)
  Object.assign(controls, {
    buttons,
    segmenteds: new FakeSegmenteds((spec) => 60 * (spec.segments?.length ?? 0)),
    sliders: new FakeSliders((spec) => spec.width ?? 0),
    controls: { requestRedraw() {}, drawOverlay() {} },
  })
  controls.update(phone, { drawTool: (id: string) => picked.push(id) } as never)
  const palette = (controls as unknown as { palette: Palette }).palette
  const tap = (kind: string, id: string) => {
    const item = palette
      .getLayout()
      ?.items.find((it) => it.kind === kind && it.id === id)
    expect(item).toBeDefined()
    const x = (item?.x ?? 0) + (item?.width ?? 0) / 2
    const y = (item?.y ?? 0) + (item?.height ?? 0) / 2
    palette.pointerDown(x, y)
    palette.pointerUp(x, y)
  }
  return { controls, buttons, palette, tap }
}

test("a short pane's Hide folds only the palette, leaving the tool row", () => {
  const { controls, buttons, palette, tap } = drawingStage()
  // A landscape phone's short pane: the palette covers the tool row.
  const frame = { bounds: { width: 375, height: 300 }, dpr: 1 }
  controls.drawOverlay(frame as OverlayFrame)
  const tray = palette.getLayout()
  expect((tray?.y ?? 0) + (tray?.height ?? 0)).toBeLessThanOrEqual(300)
  tap('action', 'hide')
  controls.drawOverlay(frame as OverlayFrame)
  expect(palette.isShown).toBe(false)
  expect(buttons.ids).toEqual(
    expect.arrayContaining(['draw', 'save-mask', 'send']),
  )
  // Tools brings the palette back.
  const toggle = buttons.specs.get('tools') as unknown as { onClick(): void }
  toggle.onClick()
  controls.drawOverlay(frame as OverlayFrame)
  expect(palette.isShown).toBe(true)
  expect(buttons.ids).toContain('draw')
})

test('a landscape phone leaves room to draw between its tools and palette', () => {
  landscape.matches = true
  try {
    // An iPhone 17e's viewer beside the app's bars, then full screen.
    for (const [width, height, room] of [
      [750, 272, 70],
      [750, 369, 120],
    ]) {
      const { controls, buttons, palette, tap } = drawingStage()
      const frame = { bounds: { width, height }, dpr: 1 } as OverlayFrame
      controls.drawOverlay(frame)
      expect(buttons.ids).toEqual(['tools', 'draw'])
      const toolsBottom = Math.max(
        ...buttons.ids.map((id) => (buttons.getLayout(id)?.y ?? 0) + 44),
      )
      const reach = palette.measure()?.reach ?? 0
      const top = (palette.getLayout()?.y ?? 0) - reach
      expect(top - toolsBottom).toBeGreaterThanOrEqual(room)
      // One tap away: the buttons that gave way.
      tap('action', 'hide')
      controls.drawOverlay(frame)
      expect(buttons.ids).toEqual(
        expect.arrayContaining(['clear-drawing', 'save-mask', 'send']),
      )
    }
  } finally {
    landscape.matches = false
  }
})

test('a tall pane keeps Hide folding everything', () => {
  const { controls, buttons, palette, tap } = drawingStage()
  const frame = { bounds: { width: 375, height: 700 }, dpr: 1 }
  controls.drawOverlay(frame as OverlayFrame)
  tap('action', 'hide')
  controls.drawOverlay(frame as OverlayFrame)
  expect(palette.isShown).toBe(false)
  expect(buttons.ids).toEqual(['tools'])
})

test('a palette pick lets go of the arrow keys', () => {
  const picked: string[] = []
  const { controls, palette, tap } = drawingStage(picked)
  controls.drawOverlay({
    bounds: { width: 375, height: 700 },
    dpr: 1,
  } as OverlayFrame)
  tap('tool', 'wand')
  expect(picked).toEqual(['wand'])
  expect(palette.keyDown({ key: 'ArrowRight' })).toBe(false)
})

test('a slider reports a tap but not a drag', async () => {
  const font = {
    metrics: {
      distanceRange: 4,
      size: 32,
      textureSize: [64, 64],
      glyphs: new Map(),
    },
    image: {},
  }
  const sliders = new TappableSliderOverlay(font as never)
  const taps: number[] = []
  sliders.onTap = (_, value) => taps.push(value)
  sliders.addSlider({
    id: 'slice',
    x: 0,
    y: 0,
    width: 200,
    min: 0,
    max: 9,
    step: 1,
    value: 0,
  })
  const { rail } = sliders.getLayout('slice') as {
    rail: { x0: number; x1: number; cy: number }
  }
  const at = (v: number) => rail.x0 + ((rail.x1 - rail.x0) * v) / 9
  sliders.pointerDown(at(6), rail.cy)
  sliders.pointerUp(at(6) + 2, rail.cy)
  sliders.pointerDown(at(2), rail.cy)
  sliders.pointerMove(at(4), rail.cy)
  sliders.pointerUp(at(4), rail.cy)
  expect(taps).toEqual([6])
})

test('a pane that narrows past one tool row folds the tools, and widening unfolds them', () => {
  const buttons = new FakeButtons((spec) => spec.width ?? 60)
  const controls = new StageControls({
    metrics: { glyphs: new Map() },
  } as never)
  Object.assign(controls, {
    buttons,
    segmenteds: new FakeSegmenteds((spec) => 60 * (spec.segments?.length ?? 0)),
    sliders: new FakeSliders(() => 0),
    controls: { requestRedraw() {}, drawOverlay() {} },
  })
  const idle = {
    ...phone,
    draw: {
      ...(phone.draw as NonNullable<StageControlsState['draw']>),
      active: false,
    },
  } as StageControlsState
  controls.update(idle, {} as never)
  const draw = (width: number) =>
    controls.drawOverlay({
      bounds: { width, height: 800 },
      dpr: 1,
    } as OverlayFrame)
  draw(1200)
  expect(buttons.ids).toContain('draw')
  draw(375)
  expect(buttons.ids).toEqual(['tools'])
  // Tools brings them back, wrapped, and they stay at this width.
  ;(buttons.specs.get('tools') as unknown as { onClick(): void }).onClick()
  draw(376)
  expect(buttons.ids).toContain('draw')
  draw(375)
  draw(1200)
  expect(buttons.ids).toContain('draw')
})

test('stacked colorbars push the slice sliders up, side by side ones do not', () => {
  const slidersTop = (width: number, height: number, colorbars: number) => {
    const sliders = new FakeSliders((spec) => spec.width ?? 0)
    const controls = new StageControls({
      metrics: { glyphs: new Map() },
    } as never)
    Object.assign(controls, {
      buttons: new FakeButtons((spec) => spec.width ?? 60),
      segmenteds: new FakeSegmenteds(
        (spec) => 60 * (spec.segments?.length ?? 0),
      ),
      sliders,
      controls: { requestRedraw() {}, drawOverlay() {} },
      countColorbars: () => colorbars,
    })
    const planes = [{ axis: 'axial', label: 'Axial', value: 1, max: 9 }]
    controls.update({ ...phone, drawing: null, planes } as never, {} as never)
    controls.drawOverlay({
      bounds: { width: width * 2, height: height * 2 },
      dpr: 2,
    } as OverlayFrame)
    return sliders.getLayout('slice-axial')?.y ?? Number.NaN
  }
  // An iPad's viewer in portrait, then in landscape.
  expect(slidersTop(680, 1200, 1) - slidersTop(680, 1200, 2)).toBeGreaterThan(
    20,
  )
  expect(slidersTop(850, 740, 2)).toBe(slidersTop(850, 740, 1))
  // A short, narrow Retina pane, where NiiVue's bars reach up 61 px.
  expect(overlayClearance(1200, 780, 2, 2).colorbar).toBe(61)
})

test('the bottom sliders and wrapped tools stay left of a region list', () => {
  const buttons = new FakeButtons((spec) => spec.width ?? 60)
  const segmenteds = new FakeSegmenteds(
    (spec) => 60 * (spec.segments?.length ?? 0),
  )
  const sliders = new FakeSliders((spec) => spec.width ?? 0)
  const controls = new StageControls({
    metrics: { glyphs: new Map() },
  } as never)
  // An iPhone in portrait: device pixels, a list from x = 230 down the right.
  const dpr = 3
  const list = {
    x: 220 * dpr,
    y: 110 * dpr,
    margin: 20 * dpr,
    visibleRows: 30,
    pitch: 18 * dpr,
    gap: 0,
  }
  let isListShown = true
  Object.assign(controls, {
    buttons,
    segmenteds,
    sliders,
    controls: { requestRedraw() {}, drawOverlay() {} },
    regionList: () => (isListShown ? list : null),
  })
  const planes = ['axial', 'coronal', 'sagittal'].map((axis) => ({
    axis,
    label: axis,
    value: 1,
    max: 9,
  }))
  const state = { ...phone, draw: null, palette: null, slice: null, planes }
  controls.update(state as never, {} as never)
  const draw = (width = 390, height = 760) =>
    controls.drawOverlay({
      bounds: { width: width * dpr, height: height * dpr },
      dpr,
    } as OverlayFrame)
  const rightEnd = (overlay: FakeOverlay) =>
    Math.max(
      ...[...overlay.specs.values()]
        .filter(({ y }) => y >= 100)
        .map((spec) => spec.x + overlay.measure(spec)),
    )
  draw()
  controls.setToolsHidden(false)
  draw()
  expect(sliders.ids).toContain('slice-sagittal')
  expect(rightEnd(sliders)).toBeLessThan(230)
  expect(rightEnd(buttons)).toBeLessThan(230)
  // The clip chips and slider don't fit side by side beside a longer list.
  list.visibleRows = 35
  const clip = {
    planes: ['A', 'I', 'R'].map((id) => ({ id, label: id })),
    activeId: 'A',
    slider: { id: 'A', label: 'A', depth: 0 },
  }
  controls.update({ ...state, planes: [], clip } as never, {} as never)
  draw()
  expect(sliders.ids).toEqual(['clip-depth'])
  expect(rightEnd(sliders)).toBeLessThan(230)
  expect(rightEnd(segmenteds)).toBeLessThan(230)
  expect(sliders.specs.get('clip-depth')?.y).toBeGreaterThan(
    (segmenteds.specs.get('clip-planes')?.y ?? 0) + 44,
  )
  // The wheel badge goes above them.
  expect(760 - controls.badgeFloor).toBe(
    segmenteds.specs.get('clip-planes')?.y ?? 0,
  )
  controls.update(state as never, {} as never)
  // Landscape: too short to stack them in the width the list leaves.
  Object.assign(list, { x: 457 * dpr, y: 77 * dpr, visibleRows: 11 })
  draw(749, 284)
  expect(sliders.ids).toContain('slice-sagittal')
  expect(rightEnd(sliders)).toBeLessThan(467)
  // Turning the list off gives the width back.
  isListShown = false
  draw(749, 284)
  expect(rightEnd(sliders)).toBeGreaterThan(467)
})
