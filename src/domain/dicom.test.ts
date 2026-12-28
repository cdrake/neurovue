import { expect, test } from 'bun:test'
import { splitDicomFiles } from './dicom'
import { writeFileBody } from './saveFile'

test('each DICOM file keeps its folder and its bytes', async () => {
  const entry = (name: string, bytes: number[]) => {
    const body = new Uint8Array(8 + bytes.length)
    new DataView(body.buffer).setBigUint64(0, BigInt(bytes.length), true)
    body.set(bytes, 8)
    return writeFileBody(name, body)
  }
  const reply = await new Blob([
    entry('T1/é1', [1, 2, 3]),
    entry('T2/1.dcm', [4]),
  ] as BlobPart[]).arrayBuffer()
  const files = splitDicomFiles(reply)
  expect(files.map((file) => Reflect.get(file, '_webkitRelativePath'))).toEqual(
    ['dicom/T1/é1', 'dicom/T2/1.dcm'],
  )
  expect(await files[0].bytes()).toEqual(new Uint8Array([1, 2, 3]))
  expect(splitDicomFiles(new ArrayBuffer(0))).toEqual([])
})
