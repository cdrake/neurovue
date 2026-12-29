import { describe, expect, test } from 'bun:test'
import type { BundlePane } from './bundle'
import { type DeckStep, paneOrder, remapBundleView, stageDeck } from './deck'
import { type MeshLayer, readBundleMeshes } from './meshes'

const view = (base: string): BundlePane => ({
  document: {
    volumes: [{ url: base }, { url: 'gone' }],
    meshes: [{ url: 'mesh-1', color: [1, 0, 0, 1], opacity: 0.5 }],
  },
  app: {
    layers: { base, overlays: ['gone'], atlas: null },
    viewMode: 'axial',
    clipPlanes: [],
    crosshairMm: null,
    annotations: { [base]: [{}], gone: [{}] },
    stack: { levels: [base, 'gone', 'lo'], blocks: { lo: {} as never } },
  },
})

const mesh: MeshLayer = {
  id: 'mesh-1',
  name: 'lh.pial',
  file: new File(['surface'], 'lh.pial'),
  color: [1, 0, 0],
  opacity: 0.5,
  visible: true,
}

const step = (
  base: string,
  drawing: Blob | null,
  meshes: MeshLayer[],
): DeckStep => ({
  key: base,
  title: base,
  notes: '',
  view: view(base),
  thumbnail: null,
  drawing: async () => drawing,
  meshes: async () => meshes,
})

describe('stageDeck', () => {
  test('names parts per step and stages a shared mesh once', async () => {
    const staged: string[] = []
    const { views, parts, volumeIds } = await stageDeck(
      [step('t1', new Blob(['d']), [mesh]), step('t2', null, [mesh])],
      async (bytes) => {
        staged.push(new TextDecoder().decode(bytes))
        return `sha${staged.length}`
      },
    )
    expect(staged).toEqual(['d', 'surface'])
    expect(parts.map((part) => [part.id, part.sha256])).toEqual([
      ['v1_drawing', 'sha1'],
      ['v1_mesh-1', 'sha2'],
      ['v2_mesh-1', 'sha2'],
    ])
    expect(views[0].pane.app.drawing).toBe('v1_drawing')
    expect(views[1].pane.app.drawing).toBeUndefined()
    expect(views[1].pane.document.meshes?.[0]).toEqual({
      url: 'v2_mesh-1',
      color: [1, 0, 0, 1],
      opacity: 0.5,
    })
    expect(volumeIds).toEqual(['t1', 'gone', 'lo', 't2'])
  })

  test('a view of two viewers saves both and reads back in layout order', async () => {
    const twoPanes = {
      ...step('t1', null, []),
      layout: {
        order: ['b', 'a'],
        focus: 'a',
        others: { b: step('flair', new Blob(['d']), []) },
      },
    }
    const { views, parts, volumeIds } = await stageDeck(
      [twoPanes],
      async () => 'sha',
    )
    const saved = views[0].layout
    expect(saved?.panes.b.app.drawing).toBe('v1_b_drawing')
    expect(parts.map((part) => part.id)).toEqual(['v1_b_drawing'])
    expect(volumeIds).toEqual(['t1', 'gone', 'lo', 'flair'])
    // As Rust writes it: the focused pane joins the others.
    const read = {
      panes: { ...saved?.panes, a: views[0].pane },
      focus: saved?.focus,
      layout: saved?.layout,
    }
    expect(paneOrder(read)).toEqual(['b', 'a'])
    expect(paneOrder({ panes: read.panes })).toEqual(['b', 'a'])
  })

  test('an imported step exported again keeps its meshes linked', async () => {
    const recorded: BundlePane = {
      ...view('t1'),
      document: { meshes: [{ url: 'v2_mesh-1', color: [1, 0, 0, 1] }] },
    }
    // The read gives the mesh this session's next id, as readMeshLayer does.
    const meshes = await readBundleMeshes(
      '/bundle',
      [{ id: 'v2_mesh-1', data: 'data/lh.pial' }],
      [{ id: 'v2_mesh-1', color: [1, 0, 0], opacity: 1, visible: true }],
      async () => ({ ...mesh, id: 'mesh-9' }),
    )
    const imported = { ...step('t1', null, meshes), view: recorded }
    const { views, parts } = await stageDeck([imported], async () => 'sha')
    expect(parts.map((part) => part.id)).toEqual(
      views[0].pane.document.meshes?.map((linked) => linked.url ?? '') ?? [],
    )
  })

  test('a layer made from a list of labels comes back as one', async () => {
    const file = ['lh.BA1.label', 'lh.BA2.label'].map(
      (name) => new File([name], name),
    )
    const layer = {
      id: 'layer-1',
      name: 'Brodmann',
      file,
      opacity: 1,
      visible: true,
    }
    const { views, parts } = await stageDeck(
      [step('t1', null, [{ ...mesh, layers: [layer] }])],
      async () => 'sha',
    )
    const [saved] = views[0].pane.document.meshes?.[0].layers ?? []
    const [read] = await readBundleMeshes(
      '/bundle',
      parts.map(({ id, name }) => ({ id, data: name, label: name })),
      [
        {
          id: 'v1_mesh-1',
          color: [1, 0, 0],
          opacity: 1,
          visible: true,
          layers: [
            { ...saved, url: saved.url ?? '', opacity: 1, visible: true },
          ],
        },
      ],
      // Bun gives every File made from one File the same name.
      async (path) => ({ ...mesh, file: new File([path], path) }),
    )
    expect(read.layers?.[0].name).toBe('Brodmann')
    expect((read.layers?.[0].file as File[]).map(({ name }) => name)).toEqual(
      file.map(({ name }) => name),
    )
  })

  test('a surface layer keeps its file and only the look the user set', async () => {
    const layer = {
      id: 'layer-1',
      name: 'lh.curv',
      file: new File(['curv'], 'lh.curv'),
      opacity: 0.7,
      visible: false,
      window: { min: 1, max: 4 },
    }
    const { views, parts } = await stageDeck(
      [step('t1', null, [{ ...mesh, layers: [layer] }])],
      async () => 'sha',
    )
    expect(parts.map(({ kind, id }) => [kind, id])).toEqual([
      ['mesh', 'v1_mesh-1'],
      ['mesh-layer', 'v1_mesh-1_layer-1'],
    ])
    expect(views[0].pane.document.meshes?.[0].layers).toEqual([
      {
        url: 'v1_mesh-1_layer-1',
        name: 'lh.curv',
        opacity: 0.7,
        visible: false,
        calMin: 1,
        calMax: 4,
      },
    ])
  })
})

describe('remapBundleView', () => {
  test('maps volume ids and drops the ones that did not load', () => {
    const ids: Record<string, string> = { t1: 'a', lo: 'b' }
    const mapped = remapBundleView(view('t1'), (id) => ids[id])
    expect(mapped.document.volumes?.map((volume) => volume.url)).toEqual(['a'])
    expect(mapped.app.layers).toEqual({ base: 'a', overlays: [], atlas: null })
    expect(Object.keys(mapped.app.annotations ?? {})).toEqual(['a'])
    expect(mapped.app.stack?.levels).toEqual(['a', 'b'])
    expect(Object.keys(mapped.app.stack?.blocks ?? {})).toEqual(['b'])
  })
})
