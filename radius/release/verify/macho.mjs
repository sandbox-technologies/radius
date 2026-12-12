import { readFileSync } from 'node:fs'

const MACHO_MAGIC_64_LE = 0xfeedfacf
const MACHO_FAT_MAGIC = 0xcafebabe
const MACHO_FAT_MAGIC_64 = 0xcafebabf
const CPU_TYPE_X86_64 = 0x01000007
const CPU_TYPE_ARM64 = 0x0100000c
const DYLIB_LOAD_COMMANDS = new Set([0x0c, 0x80000018, 0x8000001f, 0x20])

function archFromCpuType(cpuType) {
  if (cpuType === CPU_TYPE_ARM64) return 'arm64'
  if (cpuType === CPU_TYPE_X86_64) return 'x64'
  return ''
}

function parseThinMachO64(buffer, offset, sliceSize) {
  if (offset + 32 > buffer.length || sliceSize < 32) return null
  if (buffer.readUInt32LE(offset) !== MACHO_MAGIC_64_LE) return null
  const arch = archFromCpuType(buffer.readUInt32LE(offset + 4))
  const ncmds = buffer.readUInt32LE(offset + 16)
  const sizeofcmds = buffer.readUInt32LE(offset + 20)
  const dylibs = []
  let cmdOffset = offset + 32
  const cmdEnd = Math.min(offset + 32 + sizeofcmds, offset + sliceSize, buffer.length)
  for (let i = 0; i < ncmds && cmdOffset + 8 <= cmdEnd; i += 1) {
    const cmd = buffer.readUInt32LE(cmdOffset)
    const cmdsize = buffer.readUInt32LE(cmdOffset + 4)
    if (cmdsize < 8 || cmdOffset + cmdsize > cmdEnd) break
    if (DYLIB_LOAD_COMMANDS.has(cmd) && cmdsize >= 24) {
      const nameOffset = buffer.readUInt32LE(cmdOffset + 8)
      if (nameOffset >= 24 && nameOffset < cmdsize) {
        const start = cmdOffset + nameOffset
        const end = buffer.indexOf(0, start)
        const limit = end === -1 || end > cmdOffset + cmdsize ? cmdOffset + cmdsize : end
        dylibs.push(buffer.subarray(start, limit).toString('utf8'))
      }
    }
    cmdOffset += cmdsize
  }
  return { arch, dylibs }
}

export function inspectMachO(filePath) {
  const buffer = readFileSync(filePath)
  if (buffer.length < 32) return null
  const magicLE = buffer.readUInt32LE(0)
  if (magicLE === MACHO_MAGIC_64_LE) {
    const parsed = parseThinMachO64(buffer, 0, buffer.length)
    if (!parsed || !parsed.arch) return null
    return {
      arches: new Set([parsed.arch]),
      dylibsByArch: new Map([[parsed.arch, parsed.dylibs]]),
    }
  }
  const magicBE = buffer.readUInt32BE(0)
  if (magicBE === MACHO_FAT_MAGIC || magicBE === MACHO_FAT_MAGIC_64) {
    const isFat64 = magicBE === MACHO_FAT_MAGIC_64
    const entrySize = isFat64 ? 32 : 20
    const nfatArch = buffer.readUInt32BE(4)
    const arches = new Set()
    const dylibsByArch = new Map()
    for (let i = 0; i < nfatArch; i += 1) {
      const entryOffset = 8 + i * entrySize
      if (entryOffset + entrySize > buffer.length) break
      const sliceOffset = isFat64
        ? Number(buffer.readBigUInt64BE(entryOffset + 8))
        : buffer.readUInt32BE(entryOffset + 8)
      const sliceSize = isFat64
        ? Number(buffer.readBigUInt64BE(entryOffset + 16))
        : buffer.readUInt32BE(entryOffset + 12)
      const parsed = parseThinMachO64(buffer, sliceOffset, sliceSize)
      if (parsed?.arch) {
        arches.add(parsed.arch)
        dylibsByArch.set(parsed.arch, parsed.dylibs)
      }
    }
    return arches.size > 0 ? { arches, dylibsByArch } : null
  }
  return null
}
