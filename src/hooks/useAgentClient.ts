import type { Handlers, NiiVueHost, pickIndex } from '@niivue/nv-mcp/browser'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useEffect, useRef, useState } from 'react'
import {
  type ConsoleLevel,
  read as readConsole,
} from '../domain/consoleCapture'
import {
  drawnIndex,
  isTract,
  type MeshLayer,
  newLayer,
  type SurfaceLayer,
} from '../domain/meshes'
import { setPointLabels } from '../domain/pointLabels'
import { saveFile } from '../domain/saveFile'
import { stageControlSurface } from '../domain/stageControlSurface'
import { safeDecodeURIComponent } from '../domain/volumeFacets'
import type { VolumeFilterValues } from './useVolumeFilters'

/** The agent server's state, as `mcp_status` and the `neurovue-mcp` event report it. */
export interface AgentServerStatus {
  enabled: boolean
  port: number
  /** The port asked for; `port` differs when that one was taken. */
  preferredPort: number
  /** Why the server is not running although enabled. */
  error: string | null
}

/** What NeuroVue answers for its own tools (see mcp-server/main.ts). */
export interface NeuroVueAgentActions {
  openPath(path: string): Promise<void>
  dataset(): Record<string, unknown>
  selectVolume(id: string): Promise<void>
  /** Sets the dataset pane's filter and returns the volumes it lists. */
  filterDataset(filters: VolumeFilterValues): Record<string, unknown>
  /** Zooms the dataset pane, centering a volume's tile when one is given. */
  zoomDataset(options: {
    zoom?: number
    volume?: string
  }): Promise<{ zoom: number }>
  /** Shows the viewer alone (Express) or beside the dataset pane. */
  setWindowMode(mode: 'express' | 'dataset'): Promise<{ mode: string }>
  /** Adds a volume over every volume of the dataset; resolves once it shows. */
  addOverlay(path: string): Promise<{ id: string; label: string }>
  /** Adds surfaces or tracts to the meshes shown and returns their names, and
   *  why any were left out. */
  addMeshes(paths: string[]): Promise<{ added: string[]; left: string[] }>
  /** The viewer's mesh at `index` if it is one of NeuroVue's. */
  ownMesh(index: number): MeshLayer | undefined
  /** Paints a layer on one of them; resolves to its mesh's index once it shows. */
  addMeshLayer(meshId: string, layer: SurfaceLayer): Promise<number>
  /** Takes a layer off; resolves to its mesh's index once it is gone. */
  removeMeshLayer(meshId: string, layerId: string): Promise<number>
  /** Resolves once they are gone from the viewer. */
  removeMeshes(id: string | 'all'): Promise<void>
  /**
   * Takes shown volumes (by viewer index, or all) out of the layer stack.
   * Removing the base volume takes its overlays too and leaves the view
   * empty until a volume is selected or opened.
   */
  removeVolumes(index: number | 'all'): Promise<{ removed: string[] }>
  /** The devices on the network a send can go to, by name. */
  listDevices(): Promise<{ devices: string[] }>
  /**
   * Starts sending the volume shown (or the whole dataset) to a device and
   * returns at once; the person there still has to accept it.
   */
  sendToDevice(options: {
    device?: string
    wholeDataset: boolean
  }): Promise<{ state: string; device: string }>
  /** How the send started last is going; throws if it failed. */
  sendStatus(): Record<string, unknown>
  /** The NeuroFlow pipelines the Pipelines view can run. */
  listPipelines(): Promise<Record<string, unknown>>
  /** Starts a pipeline in the Pipelines view and returns at once. */
  runPipeline(options: PipelineRunRequest): Promise<Record<string, unknown>>
  /** The batch started last: whether it's running, and each row's outcome. */
  pipelineStatus(): Record<string, unknown>
}

export type PipelineRunRequest = {
  pipeline: string
  inputs: Record<string, unknown>
  target: 'selected' | 'filtered'
}

type HostView = NiiVueHost['view']

/**
 * Connects this window to NeuroVue's MCP server while "Allow AI Agents" is
 * on, as one tab answering the NiiVue core tools and NeuroVue's own.
 *
 * The client outlives the viewer: NiivueStage recreates NiiVue on every layer
 * change, so the core tools answer for whichever instance `viewer()` returns
 * at the time of each call. Desktop only: without Tauri (or on iOS, where nothing
 * starts the server) the status never arrives and nothing connects.
 */
export function useAgentClient(options: {
  viewer: () => unknown
  title: () => string
  actions: NeuroVueAgentActions
}): { status: AgentServerStatus | null; connected: boolean } {
  const [status, setStatus] = useState<AgentServerStatus | null>(null)
  const [connected, setConnected] = useState(false)
  // Read the latest callbacks through a ref so the client is made once per
  // server start, not on every render.
  const optionsRef = useRef(options)
  optionsRef.current = options

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | null = null
    invoke<AgentServerStatus>('mcp_status')
      .then((next) => {
        if (!cancelled) setStatus(next)
      })
      .catch(() => {})
    void listen<AgentServerStatus>('neurovue-mcp', (event) =>
      setStatus(event.payload),
    )
      .then((next) => {
        if (cancelled) next()
        else unlisten = next
      })
      .catch(() => {})
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  const port = status?.enabled && !status.error ? status.port : null
  useEffect(() => {
    if (port === null) return
    let client: { detach(): void } | null = null
    let cancelled = false
    // Loaded only once agents are allowed, keeping it out of the startup path.
    void import('@niivue/nv-mcp/browser').then(
      ({ AgentClient, coreHandlers, pickIndex, sceneState }) => {
        if (cancelled) return
        // The core handlers keep the view they are made with, and NiivueStage
        // makes a new one on every layer change, so each call goes to
        // handlers made for the viewer shown at the time.
        let bound: { view: unknown; handlers: Handlers } | null = null
        const current = (): Handlers => {
          const view = optionsRef.current.viewer()
          if (!view) {
            throw new Error(
              'No volume is shown in this window yet; open one with open_path first.',
            )
          }
          if (bound?.view !== view) {
            bound = {
              view,
              handlers: coreHandlers({
                view: view as HostView,
                labels: setPointLabels,
                controls: stageControlSurface,
              }),
            }
          }
          return bound.handlers
        }
        const shownIn = <K extends keyof Shown>(kind: K): Shown[K] | [] =>
          (optionsRef.current.viewer() as Partial<Shown> | null)?.[kind] ?? []
        // Made without a view only to learn the method names; none reads
        // the view until called.
        const methods = Object.keys(coreHandlers({ view: null as never }))
        // A slide has the stage's controls but no viewer to redraw.
        const controlsAlone = coreHandlers({
          view: {
            drawScene: () =>
              (optionsRef.current.viewer() as HostView | null)?.drawScene(),
          } as HostView,
          controls: stageControlSurface,
        })
        const handlers: Handlers = {
          ...Object.fromEntries(
            methods.map((method) => [
              method,
              (params: Record<string, unknown>) =>
                (method.endsWith('_control') || method === 'list_controls'
                  ? controlsAlone
                  : current())[method](params),
            ]),
          ),
          ...neuroVueHandlers(() => optionsRef.current.actions),
          // NeuroVue owns the layer stack: core remove_volume would take the
          // volume out of NiiVue alone, leaving NeuroVue drawing it.
          remove_volume: async (params) => {
            const result = await optionsRef.current.actions.removeVolumes(
              params.all === true
                ? 'all'
                : pickIndex(shownIn('volumes'), params.volume, 'volume'),
            )
            // Read after the removal renders, not from the actions it ran with.
            return { ...result, dataset: optionsRef.current.actions.dataset() }
          },
          ...ownMeshHandlers(
            pickIndex,
            current,
            () => shownIn('meshes'),
            () => optionsRef.current.actions,
          ),
          save: (params) =>
            saveWhereAsked(
              () => current().save(params),
              ({ name, blob }) =>
                blob.arrayBuffer().then((bytes) =>
                  saveFile({
                    title: 'Save for the agent',
                    fileName: name,
                    data: new Uint8Array(bytes),
                  }),
                ),
            ),
          // Core load_document fetches a URL into NiiVue alone. A saved
          // document is a file on this computer, so it opens as a dataset.
          load_document: async (params) => {
            const path = documentPath(params.url)
            await optionsRef.current.actions.openPath(
              await agentPath({ path }, 'path'),
            )
            return optionsRef.current.actions.dataset()
          },
        }
        const next = new AgentClient(handlers, {
          urls: [`ws://127.0.0.1:${port}/app`],
          title: () => optionsRef.current.title(),
          state: () => {
            const view = optionsRef.current.viewer()
            try {
              if (view) return sceneState({ view: view as HostView })
            } catch {
              // A viewer mid-load has no scene to report yet.
            }
            // No viewer yet: an empty window still says hello.
            return { volume: null, crosshair: null, plane: null }
          },
          onStatus: setConnected,
        })
        next.attach()
        client = next
      },
    )
    return () => {
      cancelled = true
      client?.detach()
      setConnected(false)
    }
  }, [port])

  return { status, connected }
}

function neuroVueHandlers(actions: () => NeuroVueAgentActions): Handlers {
  return {
    'neurovue.open_path': async (params) => {
      await actions().openPath(await agentPath(params, 'path'))
      return actions().dataset()
    },
    'neurovue.add_overlay_path': async (params) => {
      const overlay = await actions().addOverlay(
        await agentPath(params, 'path'),
      )
      return { overlay, dataset: actions().dataset() }
    },
    'neurovue.load_mesh_path': async (params) => {
      const raw = params.paths
      if (!Array.isArray(raw) || raw.length === 0) {
        throw new Error('paths must be a non-empty list of absolute paths.')
      }
      const paths = await Promise.all(
        raw.map((path) => agentPath({ path }, 'path')),
      )
      const { added, left } = await actions().addMeshes(paths)
      return left.length > 0 ? { added, left_out: left } : { added }
    },
    'neurovue.dataset': async () => actions().dataset(),
    'neurovue.filter_dataset': async (params) =>
      actions().filterDataset({
        query: typeof params.query === 'string' ? params.query : undefined,
        imageTypes: stringList(params, 'image_types'),
        roles: stringList(params, 'roles'),
        folders: stringList(params, 'folders'),
      }),
    'neurovue.zoom_dataset': async (params) =>
      actions().zoomDataset({
        zoom: typeof params.zoom === 'number' ? params.zoom : undefined,
        volume: typeof params.volume === 'string' ? params.volume : undefined,
      }),
    'neurovue.set_window_mode': async (params) => {
      const mode = stringParam(params, 'mode')
      if (mode !== 'express' && mode !== 'dataset') {
        throw new Error(`mode must be "express" or "dataset", not "${mode}".`)
      }
      return actions().setWindowMode(mode)
    },
    'neurovue.select_volume': async (params) => {
      await actions().selectVolume(stringParam(params, 'id'))
      return actions().dataset()
    },
    'neurovue.open_window': async (params) => {
      const id = stringParam(params, 'id')
      const title = typeof params.title === 'string' ? params.title : null
      await invoke('open_viewer_window', { tab: id, title })
      return { id }
    },
    'neurovue.list_devices': async () => actions().listDevices(),
    'neurovue.send_to_device': async (params) =>
      actions().sendToDevice({
        device: typeof params.device === 'string' ? params.device : undefined,
        wholeDataset: params.whole_dataset === true,
      }),
    'neurovue.send_status': async () => actions().sendStatus(),
    'neurovue.list_pipelines': async () => actions().listPipelines(),
    'neurovue.run_pipeline': async (params) => {
      const { inputs, target = 'selected' } = params
      if (target !== 'selected' && target !== 'filtered') {
        throw new Error(
          `target must be "selected" or "filtered", not "${target}".`,
        )
      }
      if (
        inputs !== undefined &&
        (typeof inputs !== 'object' || inputs === null || Array.isArray(inputs))
      ) {
        throw new Error('inputs must be an object of input values by name.')
      }
      return actions().runPipeline({
        pipeline: stringParam(params, 'pipeline'),
        inputs: (inputs ?? {}) as Record<string, unknown>,
        target,
      })
    },
    'neurovue.pipeline_status': async () => actions().pipelineStatus(),
    'neurovue.console_log': async (params) =>
      readConsole({
        levels: Array.isArray(params.levels)
          ? (params.levels as ConsoleLevel[])
          : undefined,
        since: typeof params.since === 'number' ? params.since : undefined,
        limit: typeof params.limit === 'number' ? params.limit : 100,
        clear: params.clear === true,
      }),
    'neurovue.focus_window': async () => {
      const focused = await invoke<string>('focus_window')
      await untilVisible()
      return { focused }
    },
  }
}

/**
 * A path from an agent, resolved by the host: absolute, followed through
 * symlinks, and inside the folders agents may open (NeuroFlow RFC 0009 §5.4).
 * The host refuses anything else, so this is the guard, not the server.
 */
function agentPath(
  params: Record<string, unknown>,
  key: string,
): Promise<string> {
  return resolveAgentPath(stringParam(params, key))
}

/** The same guard for a file that an agent's file names. */
export function resolveAgentPath(path: string): Promise<string> {
  return invoke<string>('agent_resolve_path', { path })
}

/**
 * Resolves once the page is visible, or after `ms`. A window brought forward
 * becomes visible a moment later, and screenshot refuses a hidden page.
 */
function untilVisible(ms = 2000): Promise<void> {
  if (document.visibilityState === 'visible') return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    document.addEventListener('visibilitychange', done)
  })
}

/** The file a load_document `url` names: an absolute path or a file:// URL. */
function documentPath(url: unknown): string {
  if (typeof url === 'string' && url.startsWith('/')) return url
  if (typeof url === 'string' && url.startsWith('file://')) {
    return decodeURIComponent(new URL(url).pathname)
  }
  throw new Error(
    'NeuroVue opens documents from this computer: pass the absolute path of the .nvd file. ' +
      'save answers with the path it wrote.',
  )
}

let isAskingWhere = false

/**
 * Core save clicks a download link, which the Mac webview drops without an
 * error, and answers "saved" regardless. This takes the file from that link
 * and gives it to `ask`, the save dialog, which resolves to the path written
 * or null. The server gives a call 15 s, so a slower person gets `waiting`.
 * One at a time: macOS loses dialogs that pile up on a window.
 */
export async function saveWhereAsked(
  save: () => unknown,
  ask: (file: { name: string; blob: Blob }) => Promise<string | null>,
  waitMs = 10_000,
): Promise<Record<string, unknown>> {
  if (isAskingWhere)
    throw new Error(
      'A save dialog is already open in NeuroVue; the person has to answer it first.',
    )
  const { createObjectURL } = URL
  const blobs = new Map<string, Blob>()
  let file: { name: string; blob: Blob } | undefined
  URL.createObjectURL = (object: Blob) => {
    const url = createObjectURL.call(URL, object)
    blobs.set(url, object)
    return url
  }
  const take = (event: Event) => {
    const { href, download } = event.target as HTMLAnchorElement
    const blob = blobs.get(href)
    if (!blob || !download) return
    event.preventDefault()
    file = { name: download, blob }
  }
  document.addEventListener('click', take, true)
  let result: Record<string, unknown>
  try {
    result = (await save()) as Record<string, unknown>
  } finally {
    document.removeEventListener('click', take, true)
    URL.createObjectURL = createObjectURL
  }
  if (!file) throw new Error('NiiVue had nothing to save.')
  isAskingWhere = true
  const asked = ask(file).finally(() => {
    isAskingWhere = false
  })
  let timer: number | undefined
  const path = await Promise.race([
    asked,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, waitMs)
    }),
  ])
  clearTimeout(timer)
  if (path === undefined) {
    asked.catch((error) => console.error('save failed:', error))
    return {
      ...result,
      saved: false,
      waiting:
        'The save dialog is open in NeuroVue; the file is written once the person picks where.',
    }
  }
  if (path === null) throw new Error('The person cancelled the save.')
  return { ...result, path }
}

/** What this file reads of the viewer. */
interface Shown {
  volumes: { name?: string }[]
  meshes: { name?: string; layers?: { name?: string }[] }[]
}

/**
 * Core's mesh tools change NiiVue alone. On NeuroVue's own meshes these change
 * its list too, which the panel, bundles and a reloaded viewer go by.
 */
export function ownMeshHandlers(
  pick: typeof pickIndex,
  core: () => Handlers,
  shown: () => Shown['meshes'],
  actions: () => Pick<
    NeuroVueAgentActions,
    'ownMesh' | 'addMeshLayer' | 'removeMeshes' | 'removeMeshLayer'
  >,
): Handlers {
  const listed = async () =>
    shown().length === 0
      ? []
      : ((await core().list_meshes({})) as { meshes: unknown[] }).meshes
  return {
    load_mesh: async (params) => {
      const replaced =
        params.replace === true
          ? shown().map((_, index) => actions().ownMesh(index)?.id)
          : []
      const result = await core().load_mesh(params)
      // Once it is in: a failed load leaves the scene as it was.
      for (const id of replaced) if (id) await actions().removeMeshes(id)
      return result
    },
    add_mesh_layer: async (params) => {
      const { mesh, url, ...look } = params
      const picked = pick(shown(), mesh, 'mesh', 0)
      const surface = actions().ownMesh(picked)
      if (!surface || isTract(surface) || !isWebUrls(url))
        return core().add_mesh_layer(params)
      const { layer, rest } = await fetchLayer(url, look)
      // Meshes may have come or gone while it loaded.
      const index = await actions().addMeshLayer(surface.id, layer)
      if (Object.keys(rest).length > 0) {
        const layers = shown()[index]?.layers ?? []
        await core().set_mesh_layer({
          ...rest,
          mesh: index,
          layer: layers.map(({ name }) => name).lastIndexOf(layer.name),
        })
      }
      return { mesh: (await listed())[index] }
    },
    remove_mesh: async (params) => {
      if (params.all === true) {
        await actions().removeMeshes('all')
        // Any left are the agent's own.
        if (shown().length > 0) await core().remove_mesh(params)
        return { meshes: [] }
      }
      const index = pick(shown(), params.mesh, 'mesh')
      const { name } = shown()[index]
      const own = actions().ownMesh(index)
      if (!own) return core().remove_mesh(params)
      await actions().removeMeshes(own.id)
      return { removed: name, meshes: await listed() }
    },
    remove_mesh_layer: async (params) => {
      const picked = pick(shown(), params.mesh, 'mesh', 0)
      const { layers: drawn = [] } = shown()[picked]
      const own = actions().ownMesh(picked)
      if (!own?.layers?.length || drawn.length === 0)
        return core().remove_mesh_layer(params)
      const removed = pick(
        drawn,
        params.layer,
        'layer',
        drawn.length === 1 ? 0 : undefined,
      )
      const layer = own.layers.find(
        (_, at, layers) => drawnIndex(drawn, layers, at) === removed,
      )
      if (!layer) return core().remove_mesh_layer(params)
      const index = await actions().removeMeshLayer(own.id, layer.id)
      return { mesh: (await listed())[index], removed }
    },
  }
}

function isWebUrls(url: unknown): url is string | string[] {
  const urls = Array.isArray(url) ? url : [url]
  return (
    urls.length > 0 &&
    urls.every((one) => typeof one === 'string' && /^https?:/i.test(one))
  )
}

async function fetchLayerFile(url: string): Promise<File> {
  const response = await fetch(url)
  if (!response.ok)
    throw new Error(
      `The layer at ${url} could not be loaded: HTTP ${response.status}`,
    )
  return new File(
    [await response.arrayBuffer()],
    safeDecodeURIComponent(new URL(url).pathname.split('/').pop() ?? ''),
  )
}

/** The file at `url`, or a list of labels, as a surface layer with the look
 *  NeuroVue keeps, and the `rest` of the look, which only NiiVue has. */
export async function fetchLayer(
  url: string | string[],
  look: Record<string, unknown>,
): Promise<{ layer: SurfaceLayer; rest: Record<string, unknown> }> {
  const { name, colormap, opacity, ...rest } = look
  const { cal_min: min, cal_max: max } = rest
  const window =
    typeof min === 'number' && typeof max === 'number'
      ? { min, max }
      : undefined
  if (window && window.min > window.max)
    throw new Error(`cal_min (${min}) must not be above cal_max (${max}).`)
  if (window) {
    delete rest.cal_min
    delete rest.cal_max
  }
  const given = typeof name === 'string' ? name : ''
  let layer: SurfaceLayer
  if (Array.isArray(url)) {
    layer = newLayer(
      given || 'labels',
      await Promise.all(url.map(fetchLayerFile)),
    )
  } else {
    const file = await fetchLayerFile(url)
    // The name's ending picks the reader, so a name given keeps the file's.
    const ending = /\.[^.]+(\.gz)?$/i.exec(file.name)?.[0] ?? ''
    const label = !given
      ? file.name
      : given.endsWith(ending)
        ? given
        : given + ending
    layer = newLayer(label, new File([file], label))
  }
  if (typeof colormap === 'string') layer.colormap = colormap
  if (typeof opacity === 'number') layer.opacity = opacity
  if (window) layer.window = window
  return { layer, rest }
}

function stringList(
  params: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== 'string')
  ) {
    throw new Error(`${key} must be a list of strings.`)
  }
  return value
}

function stringParam(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${key} must be a non-empty string.`)
  }
  return value
}
