import { describe, expect, it } from 'vitest'
import { filePatchFromPayload } from '../agent/canonical-radius-events'

const pathFrom = (text: string) => filePatchFromPayload({ text })?.path

describe('file path inferred from tool text', () => {
  it.each([
    ['Successfully replaced 1 block in src/app/main.ts.', 'src/app/main.ts'],
    ['Wrote 20 bytes to ./src/main.ts', './src/main.ts'],
  ])('reads %s', (text, path) => expect(pathFrom(text)).toBe(path))

  it('still recognises absolute paths', () => {
    expect(pathFrom('Wrote 20 bytes to /workspace/src/main.ts')).toContain('workspace/src/main.ts')
  })

  it('stays linear on long slash runs', () => {
    const start = performance.now()
    pathFrom('in ' + 'a/'.repeat(50_000) + '!')
    pathFrom('to ' + '/'.repeat(50_000) + '!')
    expect(performance.now() - start).toBeLessThan(1000)
  })
})
