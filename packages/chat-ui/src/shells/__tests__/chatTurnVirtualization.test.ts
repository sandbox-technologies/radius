import { describe, expect, it } from 'vitest'

import {
  ChatRowOffsets,
  ChatVirtualAnchorCorrectionGuard,
  computeChatVirtualOffsets,
  dropStaleChatVirtualMeasurements,
  findChatVirtualPrefetchRange,
  findChatVirtualVisibleRange,
  resolveChatVirtualAnchorScrollTop,
  resolveChatVirtualRangeTop,
  type ChatVirtualMeasurementSnapshot,
  type ChatVirtualRow,
} from '../chatTurnVirtualization'

describe('chat turn virtualization', () => {
  it('keeps the split-chat overscan row mounted across the 83px anchor correction in both directions', () => {
    // Captured split transcript: row 11 starts at 3785, all six following rows
    // are 329px high. The viewport is 267px from the end in either layout.
    const keys = Array.from({ length: 18 }, (_, i) => String(i))
    const full = ChatRowOffsets.fromHeights([...Array(10).fill(344), 345, ...Array(7).fill(329)])
    const short = full.withHeights(new Map([[11, 246]]))
    expect(findChatVirtualVisibleRange(short, 5233, 748).startIndex).toBe(12)
    for (const [before, after, top, expected] of [
      [full, short, 5233, 5150], [short, full, 5150, 5233],
    ] as const) {
      const aligned = resolveChatVirtualRangeTop({ offsets: before, rowKeys: keys }, top, after, keys)
      expect(aligned).toBe(expected)
      expect(findChatVirtualVisibleRange(after, aligned, 748).startIndex).toBe(11)
      expect(findChatVirtualVisibleRange(after, aligned, 748, 0).startIndex).toBe(15)
    }
  })

  it('keeps the observed position on first render, unchanged layout or removed anchor', () => {
    const offsets = ChatRowOffsets.fromHeights([100, 100])
    const rowKeys = ['a', 'b']
    const previous = { offsets, rowKeys }
    expect(resolveChatVirtualRangeTop(null, 130, offsets, rowKeys)).toBe(130)
    expect(resolveChatVirtualRangeTop(previous, 220, offsets, rowKeys)).toBe(220)
    expect(resolveChatVirtualRangeTop(previous, 130, offsets, ['a', 'c'])).toBe(130)
    expect(resolveChatVirtualRangeTop(previous, 130, offsets, ['b', 'a'])).toBe(30)
  })

  it.each([0, 1, 127, 128, 129, 256, 5_000])('matches a full layout across %i rows after batched resizes', (size) => {
    const heights = Array.from({ length: size }, (_, i) => i % 71 + 80)
    const previous = ChatRowOffsets.fromHeights(heights)
    const original = computeChatVirtualOffsets(heights)
    const changes = new Map<number, number>()
    for (const i of [0, 1, 126, 127, 128, 129, 255, 256, size - 1]) {
      if (i >= 0 && i < size) changes.set(i, i % 2 ? heights[i] - 1 : heights[i] + 400)
    }
    const updated = previous.withHeights(changes)
    for (const [i, height] of changes) heights[i] = height
    const next = computeChatVirtualOffsets(heights)
    expect(updated.withHeights(changes)).toBe(updated)
    expect(original.map((_, i) => previous.at(i))).toEqual(original)
    expect(next.map((_, i) => updated.at(i))).toEqual(next)
    expect(heights.map((_, i) => updated.height(i))).toEqual(heights)
    const top = original[Math.floor(size / 2)]
    expect(findChatVirtualVisibleRange(updated, top, 600)).toEqual(findChatVirtualVisibleRange(next, top, 600))
    expect(findChatVirtualPrefetchRange(updated, top, 600, 20, 700))
      .toEqual(findChatVirtualPrefetchRange(next, top, 600, 20, 700))
    const rowKeys = heights.map((_, i) => String(i))
    expect(resolveChatVirtualAnchorScrollTop({ offsets: previous, rowKeys, scrollTop: top }, updated, rowKeys))
      .toBe(resolveChatVirtualAnchorScrollTop({ offsets: original, rowKeys, scrollTop: top }, next, [...rowKeys]))
  })

  it('selects only rows inside the viewport overscan', () => {
    const offsets = computeChatVirtualOffsets([100, 200, 300, 400, 500])
    expect(offsets).toEqual([0, 100, 300, 600, 1000, 1500])
    expect(findChatVirtualVisibleRange(offsets, 650, 200, 100)).toEqual({
      startIndex: 2,
      endIndex: 3,
    })
  })

  it('uses asymmetric pixel runways for velocity-aware prefetch', () => {
    const offsets = computeChatVirtualOffsets(Array.from({ length: 12 }, () => 100))

    expect(findChatVirtualPrefetchRange(offsets, 500, 200, 400, 100)).toEqual({
      startIndex: 1,
      endIndex: 8,
    })
    expect(findChatVirtualPrefetchRange(offsets, 500, 200, 100, 400)).toEqual({
      startIndex: 4,
      endIndex: 11,
    })
  })

  it('keeps the same row and intra-row offset when earlier rows prepend', () => {
    const previousOffsets = computeChatVirtualOffsets([100, 200, 300])
    const nextOffsets = computeChatVirtualOffsets([80, 120, 100, 200, 300])
    const target = resolveChatVirtualAnchorScrollTop(
      {
        offsets: previousOffsets,
        rowKeys: ['a', 'b', 'c'],
        scrollTop: 150,
      },
      nextOffsets,
      ['older-a', 'older-b', 'a', 'b', 'c'],
    )
    expect(target).toBe(350)
  })

  it('corrects the anchor when a measured row above it changes height', () => {
    const target = resolveChatVirtualAnchorScrollTop(
      {
        offsets: computeChatVirtualOffsets([100, 100, 100]),
        rowKeys: ['a', 'b', 'c'],
        scrollTop: 220,
      },
      computeChatVirtualOffsets([180, 100, 100]),
      ['a', 'b', 'c'],
    )
    expect(target).toBe(300)
  })

  it('drops measurements across content identity changes and removes deleted rows', () => {
    const rows: ChatVirtualRow[] = [
      { key: 'a', estimatedHeight: 100, measurementIdentity: 'a:old' },
      { key: 'b', estimatedHeight: 200, measurementIdentity: 'b:stable' },
      { key: 'c', estimatedHeight: 300, measurementIdentity: 'c:removed' },
    ]
    const snapshots = new Map<string, ChatVirtualMeasurementSnapshot>(rows.map((row) => [
      row.key,
      { estimatedHeight: row.estimatedHeight, measurementIdentity: row.measurementIdentity },
    ]))
    const measurements = new Map([
      ['a', { height: 110, measurementIdentity: 'a:old' }],
      ['b', { height: 210, measurementIdentity: 'b:stable' }],
      ['c', { height: 310, measurementIdentity: 'c:removed' }],
    ])

    dropStaleChatVirtualMeasurements(
      [
        { key: 'a', estimatedHeight: 140, measurementIdentity: 'a:new' },
        rows[1],
      ],
      snapshots,
      measurements,
    )

    expect(measurements.has('a')).toBe(false)
    expect(measurements.get('b')?.height).toBe(210)
    expect(measurements.has('c')).toBe(false)
    expect(snapshots.has('c')).toBe(false)
  })

  it('uses deterministic rich geometry when flat content becomes rich', () => {
    const snapshots = new Map<string, ChatVirtualMeasurementSnapshot>([
      ['a', { estimatedHeight: 140, measurementIdentity: 'a:flat' }],
      ['b', { estimatedHeight: 200, measurementIdentity: 'b:stable' }],
    ])
    const measurements = new Map([
      ['a', { height: 1200, measurementIdentity: 'a:flat' }],
      ['b', { height: 200, measurementIdentity: 'b:stable' }],
    ])

    dropStaleChatVirtualMeasurements(
      [
        { key: 'a', estimatedHeight: 180, measurementIdentity: 'a:rich' },
        { key: 'b', estimatedHeight: 200, measurementIdentity: 'b:stable' },
      ],
      snapshots,
      measurements,
    )

    const richOffsets = computeChatVirtualOffsets([
      measurements.get('a')?.height ?? 180,
      measurements.get('b')?.height ?? 200,
    ])
    expect(resolveChatVirtualAnchorScrollTop(
      {
        offsets: computeChatVirtualOffsets([1200, 200]),
        rowKeys: ['a', 'b'],
        scrollTop: 900,
      },
      richOffsets,
      ['a', 'b'],
    )).toBe(180)
  })

  describe('ChatVirtualAnchorCorrectionGuard', () => {
    const rowKeys = ['u0', 'u1', 'u2', 'u3']

    it('allows a one-time revert but trips and latches on the repeating bounce', () => {
      const guard = new ChatVirtualAnchorCorrectionGuard()

      expect(guard.shouldApply({ currentScrollTop: 1000, target: 1200, rowKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 1000, target: 1200, appliedScrollTop: 1200, rowKeys })

      expect(guard.shouldApply({ currentScrollTop: 1200, target: 1000, rowKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 1200, target: 1000, appliedScrollTop: 1000, rowKeys })

      // Repeating target 1200 trips the guard and latches off subsequent bounces
      // even if skipping shifted the anchor onto a new target offset.
      expect(guard.shouldApply({ currentScrollTop: 1000, target: 1200, rowKeys, clamped: false })).toBe(false)
      expect(guard.isTripped).toBe(true)
      expect(guard.shouldApply({ currentScrollTop: 1000, target: 940, rowKeys, clamped: false })).toBe(false)
    })

    it('catches clamped target self-loops and preserves the guard across clamped shrink steps', () => {
      const guard = new ChatVirtualAnchorCorrectionGuard()

      // Target 3650 clamps to 3500.
      expect(guard.shouldApply({ currentScrollTop: 3500, target: 3650, rowKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 3500, target: 3650, appliedScrollTop: 3500, rowKeys })

      // Re-requesting the clamped target immediately trips the guard.
      expect(guard.shouldApply({ currentScrollTop: 3500, target: 3650, rowKeys, clamped: false })).toBe(false)
      guard.reset()

      // Clamped shrink step followed by bounce back to the previously clamped appliedTop.
      expect(guard.shouldApply({ currentScrollTop: 3500, target: 3650, rowKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 3500, target: 3650, appliedScrollTop: 3500, rowKeys })
      guard.noteClampedScrollTop(3300)
      expect(guard.shouldApply({ currentScrollTop: 3300, target: 3500, rowKeys, clamped: false })).toBe(false)

      // A further browser clamp while already tripped must not look like a user scroll
      // on the subsequent growth pass.
      expect(guard.shouldApply({ currentScrollTop: 3100, target: 3200, rowKeys, clamped: true })).toBe(false)
      expect(guard.shouldApply({ currentScrollTop: 3100, target: 3400, rowKeys, clamped: false })).toBe(false)
      expect(guard.isTripped).toBe(true)
    })

    it('allows monotonic measurement cascades while stopping drifting direction reversals', () => {
      const guard = new ChatVirtualAnchorCorrectionGuard()

      // Monotonic shrinking cascade across 20 waves stays allowed.
      let top = 5000
      for (let step = 0; step < 20; step += 1) {
        const next = top - 120
        expect(guard.shouldApply({ currentScrollTop: top, target: next, rowKeys, clamped: false })).toBe(true)
        guard.recordApplied({ previousScrollTop: top, target: next, appliedScrollTop: next, rowKeys })
        top = next
      }

      // Drifting oscillation (+100, -95, +90, -85) stops on the 3rd reversal.
      guard.reset()
      expect(guard.shouldApply({ currentScrollTop: 1000, target: 1100, rowKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 1000, target: 1100, appliedScrollTop: 1100, rowKeys })
      expect(guard.shouldApply({ currentScrollTop: 1100, target: 1005, rowKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 1100, target: 1005, appliedScrollTop: 1005, rowKeys })
      expect(guard.shouldApply({ currentScrollTop: 1005, target: 1095, rowKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 1005, target: 1095, appliedScrollTop: 1095, rowKeys })
      expect(guard.shouldApply({ currentScrollTop: 1095, target: 1010, rowKeys, clamped: false })).toBe(false)
    })

    it('resets automatically on structural row-list changes or unobserved user scroll deltas', () => {
      const guard = new ChatVirtualAnchorCorrectionGuard()

      expect(guard.shouldApply({ currentScrollTop: 1000, target: 1200, rowKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 1000, target: 1200, appliedScrollTop: 1200, rowKeys })
      expect(guard.shouldApply({ currentScrollTop: 1200, target: 1200, rowKeys, clamped: false })).toBe(false)
      expect(guard.isTripped).toBe(true)

      // Structural prepend resets the tripped guard.
      const prependedKeys = ['older', ...rowKeys]
      expect(guard.shouldApply({ currentScrollTop: 1200, target: 1200, rowKeys: prependedKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 1200, target: 1350, appliedScrollTop: 1350, rowKeys: prependedKeys })
      expect(guard.shouldApply({ currentScrollTop: 1350, target: 1350, rowKeys: prependedKeys, clamped: false })).toBe(false)

      // Unobserved user scroll delta (!clamped) also resets the tripped guard.
      expect(guard.shouldApply({ currentScrollTop: 1410, target: 1350, rowKeys: prependedKeys, clamped: false })).toBe(true)
    })

    it('wouldApply peeks without mutating guard state and matches shouldApply', () => {
      const guard = new ChatVirtualAnchorCorrectionGuard()

      expect(guard.wouldApply({ currentScrollTop: 1000, target: 1200, rowKeys, clamped: false })).toBe(true)
      expect(guard.hasHistory).toBe(false)
      expect(guard.shouldApply({ currentScrollTop: 1000, target: 1200, rowKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 1000, target: 1200, appliedScrollTop: 1200, rowKeys })

      expect(guard.shouldApply({ currentScrollTop: 1200, target: 1000, rowKeys, clamped: false })).toBe(true)
      guard.recordApplied({ previousScrollTop: 1200, target: 1000, appliedScrollTop: 1000, rowKeys })

      // Repeating target 1200 must predict false without flipping isTripped early.
      expect(guard.wouldApply({ currentScrollTop: 1000, target: 1200, rowKeys, clamped: false })).toBe(false)
      expect(guard.isTripped).toBe(false)
      expect(guard.shouldApply({ currentScrollTop: 1000, target: 1200, rowKeys, clamped: false })).toBe(false)
      expect(guard.isTripped).toBe(true)
    })
  })
})
