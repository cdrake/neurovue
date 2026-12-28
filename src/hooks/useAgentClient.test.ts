import { afterEach, beforeEach, expect, test } from 'bun:test'
import { coreHandlers, pickIndex } from '@niivue/nv-mcp/browser'
import type { MeshLayer, SurfaceLayer } from '../domain/meshes'
import { fetchLayer, ownMeshHandlers } from './useAgentClient'

const url = 'http://127.0.0.1/map.mgh'
const realFetch = globalThis.fetch
beforeEach(() => {
  globalThis.fetch = (async () => new Response('x')) as never
})
afterEach(() => {
  globalThis.fetch = realFetch
})

test('a layer URL with a bare % still names the layer', async () => {
  const odd = 'http://127.0.0.1/top 5%.mgh'
  expect((await fetchLayer(odd, {})).layer.name).toContain('%')
  expect((await fetchLayer(odd, { name: 'Top' })).layer.name).toBe('Top.mgh')
})

/** NeuroVue's list and a viewer that follows it, as the stage keeps them. */
function setup() {
  let own = ['lh.pial', 'rh.pial'].map(
    (name) => ({ id: name, name, layers: [] }) as unknown as MeshLayer,
  )
  const view = {
    meshes: [] as { name: string; layers: Record<string, unknown>[] }[],
    drawScene() {},
    async setMeshLayerProperty(mesh: number, layer: number, look: object) {
      Object.assign(view.meshes[mesh].layers[layer], look)
    },
  }
  const show = (next: MeshLayer[]) => {
    own = next
    view.meshes = own.map(({ name, layers = [] }) => ({
      name,
      layers: layers.map((layer) => ({ name: layer.name, id: layer.id })),
    }))
  }
  show(own)
  const change = (
    id: string,
    layers: (now: SurfaceLayer[]) => SurfaceLayer[],
  ) => {
    show(
      own.map((mesh) =>
        mesh.id === id ? { ...mesh, layers: layers(mesh.layers ?? []) } : mesh,
      ),
    )
    return own.findIndex((mesh) => mesh.id === id)
  }
  const actions = {
    ownMesh: (index: number, name?: string) =>
      own[index]?.name === name ? own[index] : undefined,
    addMeshLayer: async (id: string, layer: SurfaceLayer) =>
      change(id, (now) => [...now, layer]),
    removeMeshLayer: async (id: string, layerId: string) =>
      change(id, (now) => now.filter((layer) => layer.id !== layerId)),
    removeMeshes: async (id: string) =>
      show(id === 'all' ? [] : own.filter((mesh) => mesh.id !== id)),
  }
  const handlers = ownMeshHandlers(
    pickIndex,
    () => coreHandlers({ view: view as never }),
    () => view.meshes,
    () => actions,
  )
  return { view, handlers, own: () => own }
}

test("an agent's layer comes off NeuroVue's list, not its namesake", async () => {
  const { handlers, own } = setup()
  await handlers.add_mesh_layer({ mesh: 'LH', url })
  await handlers.add_mesh_layer({ mesh: 'LH.PIAL', url })
  const kept = own()[0].layers?.[1]
  await handlers.remove_mesh_layer({ mesh: 'lh', layer: 0 })
  expect(own()[0].layers).toEqual([kept as SurfaceLayer])
})

test('a look follows its surface when another goes while the layer loads', async () => {
  const { handlers, view } = setup()
  const adding = handlers.add_mesh_layer({ mesh: 1, url, invert: true })
  await handlers.remove_mesh({ mesh: 0 })
  expect(await adding).toMatchObject({ mesh: { index: 0, name: 'rh.pial' } })
  expect(view.meshes[0].layers[0].isColormapInverted).toBe(true)
})
