import { expect, test } from 'bun:test'
import { withoutVerbatimPrefix } from './useRecentDatasets'

test('saved Windows paths lose the verbatim prefix', () => {
  for (const [saved, path] of [
    ['\\\\?\\C:\\data\\scan.nii.gz', 'C:\\data\\scan.nii.gz'],
    ['\\\\?\\UNC\\server\\share\\data', '\\\\server\\share\\data'],
    ['C:\\data', 'C:\\data'],
    ['/Users/me/data', '/Users/me/data'],
  ]) {
    expect(withoutVerbatimPrefix(saved)).toBe(path)
  }
})
