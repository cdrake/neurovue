import { afterEach, beforeEach, expect, test } from 'bun:test'
import { coreHandlers, pickIndex } from '@niivue/nv-mcp/browser'
import type { MeshLayer, SurfaceLayer } from '../domain/meshes'
import { fetchLayer, ownMeshHandlers, saveWhereAsked } from './useAgentClient'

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
    async addMesh({ name }: { name: string }) {
      if (name === 'bad') throw new Error('unreadable')
      view.meshes = [...view.meshes, { name, layers: [] }]
    },
    async removeMesh(index: number) {
      view.meshes = view.meshes.filter((_, at) => at !== index)
    },
    async setMeshLayerProperty(mesh: number, layer: number, look: object) {
      Object.assign(view.meshes[mesh].layers[layer], look)
    },
  }
  const show = (next: MeshLayer[]) => {
    const agents = view.meshes.filter(
      ({ name }) => !own.some((mesh) => mesh.name === name),
    )
    own = next
    view.meshes = [
      ...own.map(({ name, layers = [] }) => ({
        name,
        layers: layers.map((layer) => ({ name: layer.name, id: layer.id })),
      })),
      ...agents,
    ]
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
    ownMesh: (index: number) => own[index],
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

test("load_mesh with replace takes NeuroVue's surfaces off its list once it loads", async () => {
  const { handlers, own, view } = setup()
  const replace = true
  await expect(
    handlers.load_mesh({ url, name: 'bad', replace }),
  ).rejects.toThrow()
  expect(own()).toHaveLength(2)
  await handlers.load_mesh({ url, name: 'new' })
  expect(own()).toHaveLength(2)
  await handlers.load_mesh({ url, name: 'newer', replace })
  expect(own()).toEqual([])
  expect(view.meshes.map(({ name }) => name)).toEqual(['newer'])
})

test('a list of labels is kept as one layer, even a list of one', async () => {
  const { handlers, own } = setup()
  const label = 'http://127.0.0.1/lh.BA1.label'
  await handlers.add_mesh_layer({ mesh: 0, url: [label] })
  const [layer] = own()[0].layers ?? []
  expect(layer.name).toBe('labels')
  expect((layer.file as File[]).map(({ name }) => name)).toEqual([
    'lh.BA1.label',
  ])
})

test('save answers with where the file went, and never "saved" when it went nowhere', async () => {
  const page = new EventTarget()
  const realDocument = globalThis.document
  globalThis.document = page as never
  const { createObjectURL } = URL
  // What NiiVue does: click a link to a blob, then answer.
  const save = async () => {
    const href = URL.createObjectURL(new Blob(['png']))
    const click = new Event('click', { cancelable: true })
    Object.defineProperty(click, 'target', {
      value: { href, download: 'a.png' },
    })
    page.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    URL.revokeObjectURL(href)
    return { saved: 'bitmap' }
  }
  try {
    const written = await saveWhereAsked(
      save,
      async ({ name, blob }) => `/picked/${name}:${await blob.text()}`,
    )
    expect(written).toEqual({ saved: 'bitmap', path: '/picked/a.png:png' })
    await expect(saveWhereAsked(save, async () => null)).rejects.toThrow(
      'cancelled',
    )
    await expect(
      saveWhereAsked(
        async () => ({ saved: 'bitmap' }),
        async () => '/x',
      ),
    ).rejects.toThrow('nothing to save')
    const slow = await saveWhereAsked(save, () => new Promise(() => {}), 1)
    expect(slow.saved).toBe(false)
    await expect(saveWhereAsked(save, async () => '/x')).rejects.toThrow(
      'already open',
    )
    expect(URL.createObjectURL).toBe(createObjectURL)
  } finally {
    globalThis.document = realDocument
  }
})
