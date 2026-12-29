// A deck: an ordered list of saved views (steps) a bundle carries and present
// mode walks through. Each step is a full snapshot (docs/nvbundle-v2.md); its
// drawing and meshes load only when it's shown or exported.

import {
  type BundleDocument,
  type BundleExportView,
  type BundlePane,
  type BundlePart,
  type BundleView,
  bundleViewVolumeIds,
  stageBundleBytes,
} from './bundle'
import type { MeshLayer } from './meshes'

export interface DeckStep {
  /** Stable within the session, for React keys; not exported. */
  key: string
  title: string
  notes: string
  /** In this session's volume ids. */
  view: BundlePane
  /** An object or data URL of the PNG. */
  thumbnail: string | null
  /** The step's drawing as NIfTI (gzipped when saved here). */
  drawing: () => Promise<Blob | null>
  meshes: () => Promise<MeshLayer[]>
  /** The viewers beside this one, when the view has more than one. */
  layout?: PaneLayout
}

/** A view's viewers (docs/nvbundle-v2.md): the stage shows the focused one,
 *  the others are held as captured when focus left them. */
export interface PaneLayout {
  /** Pane ids in layout order, the focused one included. */
  order: string[]
  focus: string
  others: Record<string, DeckStep>
}

/** At most this many viewers side by side; each holds its own copy of its volumes on the GPU. */
export const MAX_PANES = 4

/** `step` at `live`'s crosshair and camera, which synced viewers share. */
export function followView(step: DeckStep, live: BundlePane): DeckStep {
  const { azimuth, elevation, scaleMultiplier, pan2Dxyzmm } =
    live.document.scene ?? {}
  const camera = Object.fromEntries(
    Object.entries({ azimuth, elevation, scaleMultiplier, pan2Dxyzmm }).filter(
      ([, value]) => value !== undefined,
    ),
  )
  const { view } = step
  return {
    ...step,
    view: {
      ...view,
      document: {
        ...view.document,
        scene: { ...view.document.scene, ...camera },
      },
      app: { ...view.app, crosshairMm: live.app.crosshairMm },
    },
  }
}

/** The pane ids of a read view in layout order: the layout tree's leaves, then any pane it leaves out. */
export function paneOrder(view: BundleView): string[] {
  const leaves: string[] = []
  const walk = (node: unknown): void => {
    if (typeof node === 'string') leaves.push(node)
    else if (node && typeof node === 'object' && 'children' in node) {
      const { children } = node as { children: unknown }
      if (Array.isArray(children)) children.forEach(walk)
    }
  }
  walk(view.layout)
  const ids = Object.keys(view.panes)
  const order = [...new Set(leaves)].filter((id) => ids.includes(id))
  return [...order, ...ids.filter((id) => !order.includes(id))]
}

export async function gzip(bytes: Uint8Array): Promise<Blob> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream('gzip'))
  return new Response(stream).blob()
}

/** Runs `load` once, on first call. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loaded: Promise<T> | undefined
  return () => {
    loaded ??= load()
    return loaded
  }
}

/**
 * Hands every step's drawing, meshes and thumbnail to the host. Parts are
 * named per step (`v2_mesh-1`) so each view finds its own; a mesh shared by
 * steps is staged once and the host writes its bytes once.
 */
export async function stageDeck(
  steps: readonly DeckStep[],
  stage: (bytes: Uint8Array) => Promise<string> = stageBundleBytes,
): Promise<{
  views: BundleExportView[]
  parts: BundlePart[]
  volumeIds: string[]
}> {
  const shas = new Map<Blob, Promise<string>>()
  const stageBlob = (blob: Blob) => {
    let sha = shas.get(blob)
    if (!sha) {
      sha = blob.arrayBuffer().then((buffer) => stage(new Uint8Array(buffer)))
      shas.set(blob, sha)
    }
    return sha
  }
  const views: BundleExportView[] = []
  const parts: BundlePart[] = []
  const volumeIds = new Set<string>()
  // One pane's drawing and meshes, its parts named `prefix_…` so each pane finds its own.
  const stagePane = async (
    step: DeckStep,
    prefix: string,
  ): Promise<BundlePane> => {
    const app = { ...step.view.app }
    const base = app.layers.base
    const drawing = await step.drawing()
    if (drawing) {
      app.drawing = `${prefix}_drawing`
      parts.push({
        kind: 'drawing',
        id: app.drawing,
        name: `${base}_drawing.nii.gz`,
        base,
        sha256: await stageBlob(drawing),
      })
    } else {
      delete app.drawing
    }
    // One at a time: a mesh can be hundreds of MB.
    const partIds = new Map<string, string>()
    const layers = new Map<
      string,
      NonNullable<BundleDocument['meshes']>[number]['layers']
    >()
    for (const mesh of await step.meshes()) {
      const id = `${prefix}_${mesh.id}`
      partIds.set(mesh.id, id)
      parts.push({
        kind: 'mesh',
        id,
        name: mesh.name,
        sha256: await stageBlob(mesh.file),
      })
      if (!mesh.layers?.length) continue
      const saved = []
      for (const layer of mesh.layers) {
        const stageLayer = async (partId: string, name: string, file: File) => {
          const sha256 = await stageBlob(file)
          parts.push({ kind: 'mesh-layer', id: partId, name, sha256 })
          return partId
        }
        const layerId = `${id}_${layer.id}`
        let url: string | string[]
        if (Array.isArray(layer.file)) {
          url = []
          for (const [n, file] of layer.file.entries())
            url.push(await stageLayer(`${layerId}_${n + 1}`, file.name, file))
        } else {
          url = await stageLayer(layerId, layer.name, layer.file)
        }
        saved.push({
          url,
          name: layer.name,
          opacity: layer.opacity,
          visible: layer.visible,
          colormap: layer.colormap,
          calMin: layer.window?.min,
          calMax: layer.window?.max,
        })
      }
      layers.set(mesh.id, saved)
    }
    for (const id of bundleViewVolumeIds(step.view)) volumeIds.add(id)
    // The document links each mesh by mesh id; the bundle names it by part.
    const document = {
      ...step.view.document,
      meshes: step.view.document.meshes?.map((mesh) => ({
        ...mesh,
        // NiiVue embeds each layer's values; the part carries the file instead.
        layers: mesh.url ? layers.get(mesh.url) : undefined,
        url: (mesh.url && partIds.get(mesh.url)) ?? mesh.url,
      })),
    }
    return { ...step.view, document, app }
  }
  for (const [index, step] of steps.entries()) {
    const prefix = `v${index + 1}`
    const pane = await stagePane(step, prefix)
    const thumbnail = step.thumbnail
      ? await stageBlob(await (await fetch(step.thumbnail)).blob())
      : undefined
    const view: BundleExportView = {
      title: step.title,
      notes: step.notes,
      pane,
      thumbnail,
    }
    const { layout } = step
    if (layout) {
      const others: Record<string, BundlePane> = {}
      for (const [id, other] of Object.entries(layout.others)) {
        others[id] = await stagePane(other, `${prefix}_${id}`)
      }
      view.layout = {
        focus: layout.focus,
        panes: others,
        // shortcut: one row of equal panes (the screen stacks them in portrait); weights when panes resize.
        layout: {
          type: 'row',
          weights: layout.order.map(() => 1),
          children: layout.order,
        },
        sync: (['crosshair', '2d', '3d'] as const).map((kind) => ({
          kind,
          members: layout.order,
        })),
      }
    }
    views.push(view)
  }
  return { views, parts, volumeIds: [...volumeIds] }
}

/** A recorded pane in this session's ids; volumes that didn't load drop out. */
export function remapBundleView(
  pane: BundlePane,
  idFor: (recordedId: string) => string | undefined,
): BundlePane {
  const mapKeys = <T>(record: Record<string, T>) =>
    Object.fromEntries(
      Object.entries(record).flatMap(([id, value]) => {
        const mapped = idFor(id)
        return mapped ? [[mapped, value]] : []
      }),
    )
  const { app } = pane
  return {
    ...pane,
    document: {
      ...pane.document,
      volumes: pane.document.volumes?.flatMap((volume) => {
        const url = volume.url && idFor(volume.url)
        return url ? [{ ...volume, url }] : []
      }),
    },
    app: {
      ...app,
      layers: {
        base: idFor(app.layers.base) ?? app.layers.base,
        overlays: app.layers.overlays.flatMap((id) => idFor(id) ?? []),
        atlas: (app.layers.atlas && idFor(app.layers.atlas)) || null,
      },
      ...(app.hidden ? { hidden: mapKeys(app.hidden) } : {}),
      ...(app.annotations ? { annotations: mapKeys(app.annotations) } : {}),
      ...(app.stack
        ? {
            stack: {
              levels: app.stack.levels.flatMap((id) => idFor(id) ?? []),
              blocks: mapKeys(app.stack.blocks),
            },
          }
        : {}),
    },
  }
}
