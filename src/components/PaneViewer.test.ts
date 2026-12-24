import { expect, test } from 'bun:test'
import { startPane } from './PaneViewer'

test('a pane whose load fails destroys its viewer and reports why', async () => {
  let destroyed = 0
  class FakeNiiVue {
    async attachToCanvas() {}
    async loadVolumes() {
      throw new Error('HTTP 404')
    }
    destroy() {
      destroyed++
    }
  }
  const viewers: unknown[] = []
  const errors: string[] = []
  const stop = startPane(
    {} as HTMLCanvasElement,
    {
      backend: 'webgl2',
      layers: [],
      viewMode: 'multiplanar',
      camera: null,
      crosshairMm: null,
      drawing: async () => null,
      shapes: [],
      coarse: false,
    },
    (nv) => viewers.push(nv),
    (message) => errors.push(message),
    async () => ({ NiiVue: FakeNiiVue }) as never,
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(destroyed).toBe(1)
  expect(errors).toEqual(['HTTP 404'])
  stop()
  expect(destroyed).toBe(1)
  expect(viewers).toEqual([null])
})
