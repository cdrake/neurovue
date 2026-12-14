// Type-only: a value import would pull @xyflow/react into the entry (and iOS) bundle.
import type {
  ArtifactDescriptor,
  RunRecord,
  RunStructured,
  WorkflowDocument,
} from '@medview/neuroflow-react'
import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { listen as tauriListen } from '@tauri-apps/api/event'

export type JsonSchema = Record<string, unknown>
export type NeuroflowStatus = {
  configured: boolean
  running: boolean
  settingsPath: string
  stderrTail: string[]
}
export type CatalogEntry = {
  id: string
  kind: 'tool' | 'workflow'
  title: string
  description: string
  mcpName: string
  inputSchema: JsonSchema
}
export type Progress = { progress: number; total?: number; message?: string }
export type RunHandle = {
  requestId: Promise<number>
  result: Promise<RunStructured>
  progressToken: string
}
export interface NeuroflowClient {
  status(): Promise<NeuroflowStatus>
  catalog(): Promise<CatalogEntry[]>
  describe(id: string): Promise<unknown>
  run(
    entry: CatalogEntry,
    inputs: Record<string, unknown>,
    onProgress: (p: Progress) => void,
  ): RunHandle
  cancel(requestId: number): Promise<void>
  restart(): Promise<void>
  readRun(runId: string): Promise<{ sessionDir: string; record: RunRecord }>
  checkPath(path: string): Promise<string>
  reveal(path: string): Promise<void>
}

type CallToolResult = {
  structuredContent?: unknown
  isError?: boolean
  content?: { text?: string }[]
}

export function createNeuroflowClient(
  deps: { invoke?: typeof tauriInvoke; listen?: typeof tauriListen } = {},
): NeuroflowClient {
  const invoke = deps.invoke ?? tauriInvoke
  const listen = deps.listen ?? tauriListen
  const req = <T>(method: string, params: unknown) =>
    invoke<T>('neuroflow_request', { method, params })
  const call = async <T>(
    name: string,
    args: unknown,
    meta?: unknown,
  ): Promise<T> => {
    const r = await req<CallToolResult>('tools/call', {
      name,
      arguments: args,
      ...(meta ? { _meta: meta } : {}),
    })
    if (r.isError) throw new Error(r.content?.[0]?.text ?? `${name} failed`)
    return r.structuredContent as T
  }

  const progressHandlers = new Map<string, (p: Progress) => void>()
  const idWaiters = new Map<
    string,
    { resolve: (id: number) => void; reject: (e: Error) => void }
  >()
  let ready: Promise<unknown> | undefined
  const listening = () =>
    (ready ??= Promise.all([
      listen<{ progressToken?: string } & Progress>(
        'neuroflow:progress',
        (e) => {
          const t = e.payload.progressToken
          if (t !== undefined) progressHandlers.get(String(t))?.(e.payload)
        },
      ),
      listen<{ requestId: number; progressToken?: string | null }>(
        'neuroflow:request-id',
        (e) => {
          const t = e.payload.progressToken
          if (t != null) idWaiters.get(String(t))?.resolve(e.payload.requestId)
        },
      ),
    ]))

  let tools:
    | Promise<
        { name: string; description?: string; inputSchema?: JsonSchema }[]
      >
    | undefined
  let seq = 0

  return {
    status: () => invoke<NeuroflowStatus>('neuroflow_status'),
    async catalog() {
      tools ??= req<{ tools: never[] }>('tools/list', {})
        .then((r) => r.tools)
        .catch((e) => {
          tools = undefined
          throw e
        })
      const [all, list] = await Promise.all([
        tools,
        call<{ items: Omit<CatalogEntry, 'description' | 'inputSchema'>[] }>(
          'neuroflow_list',
          {
            runnableOnly: true,
          },
        ),
      ])
      const byName = new Map(all.map((t) => [t.name, t]))
      return list.items.flatMap((i) => {
        const t = byName.get(i.mcpName)
        return t
          ? [
              {
                id: i.id,
                kind: i.kind,
                title: i.title,
                mcpName: i.mcpName,
                description: t.description ?? '',
                inputSchema: t.inputSchema ?? {},
              },
            ]
          : []
      })
    },
    describe: (id) =>
      call<{ document: unknown }>('neuroflow_describe', { id }).then(
        (r) => r.document,
      ),
    run(entry, inputs, onProgress) {
      const progressToken = `nv-${Date.now().toString(36)}-${++seq}`
      progressHandlers.set(progressToken, onProgress)
      const requestId = new Promise<number>((resolve, reject) => {
        idWaiters.set(progressToken, { resolve, reject })
      })
      requestId.catch(() => {})
      const result = listening()
        .then(() =>
          call<RunStructured>(entry.mcpName, inputs, { progressToken }),
        )
        .finally(() => {
          progressHandlers.delete(progressToken)
          // no-op if the id already arrived; otherwise the run failed before the write
          idWaiters
            .get(progressToken)
            ?.reject(new Error('run ended before it was sent'))
          idWaiters.delete(progressToken)
        })
      return { requestId, result, progressToken }
    },
    restart: () =>
      invoke<void>('neuroflow_restart').finally(() => {
        tools = undefined
      }),
    cancel: (requestId) => invoke('neuroflow_cancel', { requestId }),
    readRun: (runId) => invoke('neuroflow_read_run', { runId }),
    checkPath: (path) => invoke('neuroflow_check_path', { path }),
    reveal: (path) => invoke('neuroflow_reveal', { path }),
  }
}

export async function isAvailable(): Promise<boolean> {
  try {
    await createNeuroflowClient().status()
    return true
  } catch {
    return false
  }
}

export const isNifti = (path: string) => /\.nii(\.gz)?$/i.test(path)

const isArtifactDescriptor = (v: unknown): v is ArtifactDescriptor =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as ArtifactDescriptor).path === 'string' &&
  typeof (v as ArtifactDescriptor).uri === 'string'

/** Every artifact of the run. `output` (output name and index in it) names its slot, the same in a rerun. */
export function outputArtifacts(
  s: RunStructured,
): Array<ArtifactDescriptor & { output: string }> {
  const walk = (v: unknown): ArtifactDescriptor[] =>
    Array.isArray(v) ? v.flatMap(walk) : isArtifactDescriptor(v) ? [v] : []
  return Object.entries(s.outputs).flatMap(([name, value]) =>
    walk(value).map((artifact, index) => ({
      ...artifact,
      output: `${name}#${index}`,
    })),
  )
}

/** Each distinct step tool's document, keyed by the step's ref (the diagram matches a versioned ref only exactly). A tool that fails to describe is left out. */
export async function describeStepTools(
  workflow: WorkflowDocument,
  describe: (id: string) => Promise<unknown>,
): Promise<[string, unknown][]> {
  const refs = [...new Set(Object.values(workflow.steps).map((s) => s.tool))]
  const docs = await Promise.all(
    refs.map((ref) => describe(ref).catch(() => null)),
  )
  return refs.flatMap((ref, i) =>
    docs[i] ? [[ref, docs[i]] as [string, unknown]] : [],
  )
}
