/**
 * Grows a NIfTI mask's ink to fill the blocks a coarser level's voxels cover.
 * NiiVue samples one voxel per block, which can miss a one-slice stroke.
 * `columns` is the coarser level's width.
 */
export async function fillMaskBlocks(
  mask: Blob,
  columns: number,
): Promise<Blob> {
  const packed = new Uint8Array(await mask.slice(0, 2).arrayBuffer())
  const nifti =
    packed[0] === 0x1f && packed[1] === 0x8b
      ? new Response(mask.stream().pipeThrough(new DecompressionStream('gzip')))
      : mask
  const bytes = new Uint8Array(await nifti.arrayBuffer())
  const header = new DataView(bytes.buffer)
  const [nx, ny, nz] = [42, 44, 46].map((at) => header.getInt16(at, true))
  const size = Math.round(nx / columns)
  if (size > 1) {
    const voxels = bytes.subarray(header.getFloat32(108, true))
    for (let z = 0, i = 0; z < nz; z++)
      for (let y = 0; y < ny; y++)
        for (let x = 0; x < nx; x++, i++) {
          const label = voxels[i]
          if (label === 0) continue
          const [x0, y0, z0] = [x - (x % size), y - (y % size), z - (z % size)]
          const x1 = Math.min(x0 + size, nx)
          const y1 = Math.min(y0 + size, ny)
          const z1 = Math.min(z0 + size, nz)
          for (let bz = z0; bz < z1; bz++)
            for (let by = y0; by < y1; by++) {
              const row = nx * (by + ny * bz)
              voxels.fill(label, row + x0, row + x1)
            }
        }
  }
  return new Blob([bytes])
}
