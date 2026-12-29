import { expect, test } from 'bun:test'
import type { MeshLayer } from '../domain/meshes'
import { syncMeshes } from './NiivueStage'

const surface = (name: string): MeshLayer => ({
  id: name,
  name,
  file: new File(['x'], name),
  color: [1, 1, 1],
  opacity: 1,
  visible: true,
})

test("a surface NiiVue can't display leaves the others and their layers", async () => {
  const drawn: { name: string }[] = []
  const nv = {
    meshes: drawn,
    async addMesh({ name }: { name: string }) {
      if (name === 'bad.pial') throw new Error('no triangles')
      drawn.push({ name })
    },
    async removeAllMeshes() {
      drawn.length = 0
    },
  }
  const [lh, bad, rh] = ['lh.pial', 'bad.pial', 'rh.pial'].map(surface)
  const failed: Record<string, unknown> = {}
  const sync = (meshes: MeshLayer[], loaded: MeshLayer[]) =>
    syncMeshes(nv as never, meshes, loaded, failed)

  const [first] = await sync([lh], [])
  const kept = drawn[0]
  const layers = [{ id: 'sulc' }] as MeshLayer['layers']
  const loaded = await sync([lh, bad, rh], [{ ...first, layers }])

  expect(loaded.map(({ id }) => id)).toEqual(['lh.pial', 'rh.pial'])
  expect(Object.keys(failed)).toEqual(['bad.pial'])
  // The app then drops the bad one, which reloads nothing.
  expect((await sync([lh, rh], loaded))[0].layers).toBe(layers)
  expect(drawn[0]).toBe(kept)
})
