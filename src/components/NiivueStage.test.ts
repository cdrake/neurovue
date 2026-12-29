import { expect, test } from 'bun:test'
import type { MeshLayer } from '../domain/meshes'
import { documentOf, syncMeshes } from './NiivueStage'

type LinkUrl = (url: string, kind: string) => string | null

const surface = (name: string): MeshLayer => ({
  id: name,
  name,
  file: new File(['x'], name),
  color: [1, 1, 1],
  opacity: 1,
  visible: true,
})

const viewer = () => ({
  meshes: [] as { name: string; url?: string; opacity?: number }[],
  async addMesh({ name, url }: { name: string; url: File }) {
    if (name === 'bad.pial') throw new Error('no triangles')
    this.meshes.push({ name, url: url.name })
  },
  async removeMesh(index: number) {
    this.meshes.splice(index, 1)
  },
  async setMesh(index: number, look: { opacity: number }) {
    this.meshes[index].opacity = look.opacity
  },
  get names() {
    return this.meshes.map(({ name }) => name)
  },
})

test("a surface NiiVue can't display leaves the others and their layers", async () => {
  const nv = viewer()
  const [lh, bad, rh] = ['lh.pial', 'bad.pial', 'rh.pial'].map(surface)
  const failed: Record<string, unknown> = {}
  const sync = (meshes: MeshLayer[], loaded: MeshLayer[]) =>
    syncMeshes(nv as never, meshes, loaded, failed)

  const [first] = await sync([lh], [])
  const kept = nv.meshes[0]
  const layers = [{ id: 'sulc' }] as MeshLayer['layers']
  const loaded = await sync([lh, bad, rh], [{ ...first, layers }])

  expect(loaded.map(({ id }) => id)).toEqual(['lh.pial', 'rh.pial'])
  expect(Object.keys(failed)).toEqual(['bad.pial'])
  // The app then drops the bad one, which reloads nothing.
  expect((await sync([lh, rh], loaded))[0].layers).toBe(layers)
  expect(nv.meshes[0]).toBe(kept)
})

test("an agent's mesh stays while NeuroVue's come, change and go", async () => {
  const nv = viewer()
  const [lh, rh] = ['lh.pial', 'rh.pial'].map(surface)
  const sync = (meshes: MeshLayer[], loaded: MeshLayer[]) =>
    syncMeshes(nv as never, meshes, loaded, {})

  let loaded = await sync([lh], [])
  // An agent's own, sharing a name with one of ours.
  const agents = { name: 'rh.pial' }
  nv.meshes.push(agents)
  const kept = [...nv.meshes]

  loaded = await sync([lh, rh], loaded)
  expect(nv.names).toEqual(['lh.pial', 'rh.pial', 'rh.pial'])
  expect(nv.meshes.slice(0, 2)).toEqual(kept)

  loaded = await sync([lh, { ...rh, opacity: 0.5 }], loaded)
  expect(nv.meshes.map(({ opacity }) => opacity)).toEqual([
    undefined,
    undefined,
    0.5,
  ])

  // A failed sync forgets what was loaded: ours reload, the agent's doesn't.
  loaded = await sync([rh], [])
  expect(nv.names).toEqual(['rh.pial', 'rh.pial'])
  expect(nv.meshes[0]).toBe(agents)

  await sync([], loaded)
  expect(nv.meshes).toEqual([agents])
})

test("an agent's mesh is never taken for one of NeuroVue's", async () => {
  const agents = { name: 'lh.pial', url: 'https://example.org/lh.pial' }
  const nv = {
    ...viewer(),
    async addMesh({ name, url }: { name: string; url: File }) {
      // The agent's finishes loading first.
      this.meshes.push(agents, { name, url: url.name })
    },
    serializeDocument({ linkUrl }: { linkUrl: LinkUrl }) {
      const links = this.meshes.map(({ url }) => linkUrl(url ?? '', 'mesh'))
      return new TextEncoder().encode(JSON.stringify({ links }))
    },
  }
  const loaded = await syncMeshes(nv as never, [surface('lh.pial')], [], {})
  const saved = () => (documentOf(nv as never, []) as { links?: unknown }).links

  expect(saved()).toEqual([null, 'lh.pial'])
  agents.url = 'lh.pial'
  expect(saved()).toEqual([null, 'lh.pial'])

  await syncMeshes(nv as never, [], loaded, {})
  expect(nv.meshes).toEqual([agents])
})
