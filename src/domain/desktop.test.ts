import { expect, test } from 'bun:test'
import {
  absolutizeServerUrls,
  type DesktopItem,
  isBundledSampleDataset,
  timeoutSignal,
} from './desktop'

// Behind Neurodesk's proxy the page base is /user/<name>/neurovue/.
const base = 'https://hub.example/user/ada/neurovue/'

test('resolves ./ server URLs against the page base, at any depth', () => {
  const manifest = {
    id: './iiif/desktop/neuro/manifest',
    items: [
      {
        metadata: './volumes/t1/abc/metadata',
        levels: [{ level: 1, raw: './volumes/t1/abc/levels/1/raw.nii' }],
      },
    ],
  }
  expect(absolutizeServerUrls(manifest, base)).toEqual({
    id: `${base}iiif/desktop/neuro/manifest`,
    items: [
      {
        metadata: `${base}volumes/t1/abc/metadata`,
        levels: [{ level: 1, raw: `${base}volumes/t1/abc/levels/1/raw.nii` }],
      },
    ],
  })
})

test('keeps URL template placeholders unencoded', () => {
  expect(
    absolutizeServerUrls('./volumes/t1/abc/raw.nii.gz?level={level}', base),
  ).toBe(`${base}volumes/t1/abc/raw.nii.gz?level={level}`)
})

test('leaves absolute URLs, paths, and non-strings alone', () => {
  const value = {
    url: 'http://127.0.0.1:8090/volumes/t1/abc/raw.nii.gz',
    sourcePath: '/data/sub-01_T1w.nii.gz',
    label: 'sub-01_T1w.nii.gz',
    shape: [160, 192, 192],
    ready: true,
    derivation: null,
  }
  expect(absolutizeServerUrls(value, base)).toEqual(value)
})

test('timeoutSignal aborts where AbortSignal.timeout is missing (WebKit < 16)', async () => {
  const native = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout')
  Reflect.deleteProperty(AbortSignal, 'timeout')
  try {
    const signal = timeoutSignal(1)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(signal.aborted).toBe(true)
    expect((signal.reason as DOMException).name).toBe('TimeoutError')
  } finally {
    if (native) Object.defineProperty(AbortSignal, 'timeout', native)
  }
})

test('only the shipped template is the sample, not an imported mni152', () => {
  const items = [{ id: 'mni152' }] as DesktopItem[]
  for (const root of [
    '/Applications/NeuroVue.app/Contents/Resources/resources',
    '/var/containers/Bundle/Application/X/NeuroVue.app/assets/resources',
  ]) {
    expect(isBundledSampleDataset(items, root)).toBe(true)
  }
  expect(
    isBundledSampleDataset(
      items,
      '/Users/x/Library/Application Support/org.neurovue.app/imports/mni152-1/data',
    ),
  ).toBe(false)
})
