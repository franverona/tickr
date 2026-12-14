import { describe, expect, it } from 'vitest'
import { autoArchiveCutoff, autoArchiveWeeks } from '../lib/auto-archive'

describe('autoArchiveWeeks', () => {
  it.each([
    [undefined, 4],
    ['', 4],
    ['2', 2],
    [' 6 ', 6],
    ['0', 0],
    ['-1', 4],
    ['1.5', 4],
    ['abc', 4],
  ])('%j -> %i', (raw, weeks) => {
    expect(autoArchiveWeeks(raw)).toBe(weeks)
  })
})

describe('autoArchiveCutoff', () => {
  it('is exactly N weeks before now', () => {
    expect(autoArchiveCutoff(new Date('2026-12-14T12:00:00.000Z'), 4)).toBe(
      '2026-11-16T12:00:00.000Z',
    )
  })

  it('is null when disabled', () => {
    expect(autoArchiveCutoff(new Date(), 0)).toBeNull()
  })
})
