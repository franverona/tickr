import { afterEach, describe, expect, it } from 'vitest'
import {
  daysBetween,
  doneSummary,
  formatTimestamp,
  getDueStatus,
  localDateKey,
  parseQuickAdd,
  quickDueDate,
  weekLabel,
} from '../lib/dates'

function dateStr(offsetDays: number): string {
  const d = new Date()
  d.setDate(d.getDate() + offsetDays)
  return localDateKey(d)
}

describe('getDueStatus', () => {
  it('returns null when dueDate is null', () => {
    expect(getDueStatus(null, false)).toBeNull()
  })

  it('returns null when task is completed, regardless of date', () => {
    expect(getDueStatus(dateStr(-5), true)).toBeNull()
    expect(getDueStatus(dateStr(0), true)).toBeNull()
  })

  it('returns "overdue" for a past date', () => {
    expect(getDueStatus(dateStr(-1), false)).toBe('overdue')
    expect(getDueStatus('2020-01-01', false)).toBe('overdue')
  })

  it('returns "today" for today\'s date', () => {
    expect(getDueStatus(dateStr(0), false)).toBe('today')
  })

  it('returns "soon" for tomorrow', () => {
    expect(getDueStatus(dateStr(1), false)).toBe('soon')
  })

  it('returns "soon" for 3 days from now (boundary)', () => {
    expect(getDueStatus(dateStr(3), false)).toBe('soon')
  })

  it('returns null for 4+ days from now', () => {
    expect(getDueStatus(dateStr(4), false)).toBeNull()
    expect(getDueStatus(dateStr(30), false)).toBeNull()
  })
})

describe('localDateKey', () => {
  const originalTZ = process.env.TZ
  afterEach(() => {
    process.env.TZ = originalTZ
  })

  it('uses the local calendar day, not the UTC one', () => {
    process.env.TZ = 'America/New_York'
    // 20:00 local on Jan 15 is already Jan 16 in UTC
    const evening = new Date('2026-01-16T01:00:00.000Z')
    expect(evening.toISOString().slice(0, 10)).toBe('2026-01-16')
    expect(localDateKey(evening)).toBe('2026-01-15')
  })
})

describe('daysBetween', () => {
  it('counts local calendar days, ignoring the time of day', () => {
    expect(daysBetween('2026-01-01T23:00:00', '2026-01-02T01:00:00')).toBe(1)
    expect(daysBetween('2026-01-01T08:00:00', '2026-01-01T20:00:00')).toBe(0)
    expect(daysBetween('2026-01-01T12:00:00', '2026-01-15T12:00:00')).toBe(14)
  })
})

describe('formatTimestamp', () => {
  it('adds the year only outside the current year', () => {
    const thisYear = new Date().getFullYear()
    expect(formatTimestamp(`${thisYear}-03-04T12:00:00`)).not.toContain(String(thisYear))
    expect(formatTimestamp('2001-03-04T12:00:00')).toContain('2001')
  })
})

describe('quickDueDate', () => {
  // 2026-03-02 is a Monday
  it.each([
    ['2026-03-01', 'tomorrow', '2026-03-02'],
    ['2026-03-31', 'tomorrow', '2026-04-01'],
    ['2026-03-01', 'next-monday', '2026-03-02'],
    ['2026-03-02', 'next-monday', '2026-03-09'],
    ['2026-03-07', 'next-monday', '2026-03-09'],
  ] as const)('from %s, %s is %s', (from, kind, expected) => {
    expect(quickDueDate(kind, new Date(`${from}T15:00:00`))).toBe(expected)
  })
})

describe('weekLabel', () => {
  // 2026-03-11 is a Wednesday
  const now = new Date('2026-03-11T12:00:00')

  it('labels this week, last week, and older weeks by their Monday', () => {
    expect(weekLabel('2026-03-09T08:00:00', now)).toBe('This week')
    expect(weekLabel('2026-03-08T23:00:00', now)).toBe('Last week')
    expect(weekLabel('2026-02-25T10:00:00', now)).toBe(
      `Week of ${formatTimestamp(new Date('2026-02-23T00:00:00').toISOString())}`,
    )
    // Same older week, any day: the cached label
    expect(weekLabel('2026-03-01T22:00:00', now)).toBe(weekLabel('2026-02-23T00:00:00', now))
  })
})

describe('parseQuickAdd', () => {
  // 2026-03-04 is a Wednesday
  const now = new Date('2026-03-04T15:00:00')

  it.each([
    ['Ship it !tomorrow', 'Ship it', '2026-03-05'],
    ['Ship it !today', 'Ship it', '2026-03-04'],
    ['Ship it !fri', 'Ship it', '2026-03-06'],
    ['Ship it !Friday', 'Ship it', '2026-03-06'],
    ['Ship it !wed', 'Ship it', '2026-03-11'],
    ['Ship it !2026-04-01', 'Ship it', '2026-04-01'],
  ])('%s → %s due %s', (text, title, due) => {
    expect(parseQuickAdd(text, now)).toEqual({ title, dueDate: due, tagIds: [], urls: [] })
  })

  it.each(['Ship it', 'Ship it !', 'Ship it !fr', 'Ship it !soon', 'Ship it !2026-02-30', '!fri'])(
    'leaves %s as the title',
    (text) => {
      expect(parseQuickAdd(text, now)).toEqual({
        title: text,
        dueDate: null,
        tagIds: [],
        urls: [],
      })
    },
  )

  const tags = [
    { id: 't-bug', label: 'Bug' },
    { id: 't-ui', label: 'ui' },
    { id: 't-123', label: '123' },
    { id: 't-fe', label: 'Frontend Bug' },
    { id: 't-rel', label: '🚀 Release' },
    { id: 't-fire', label: '🔥' },
  ]

  it.each([
    ['Fix login #bug', 'Fix login', null, ['t-bug']],
    ['Fix login #BUG !tomorrow', 'Fix login', '2026-03-05', ['t-bug']],
    ['Fix login !tomorrow #ui #bug', 'Fix login', '2026-03-05', ['t-ui', 't-bug']],
    ['Fix login #bug #Bug', 'Fix login', null, ['t-bug']],
    ['Fix #bug in login', 'Fix #bug in login', null, []],
    ['Ping #unknown', 'Ping #unknown', null, []],
    ['Ping #unknown #bug', 'Ping #unknown', null, ['t-bug']],
    ['Follow up on #123', 'Follow up on #123', null, []],
    ['Ship it !fri !tomorrow', 'Ship it !fri', '2026-03-05', []],
    ['#bug', '#bug', null, []],
    ['Fix nav #frontend-bug', 'Fix nav', null, ['t-fe']],
    ['Fix nav #FrontendBug #release', 'Fix nav', null, ['t-fe', 't-rel']],
    ['Fix nav #🚀Release', 'Fix nav', null, ['t-rel']],
    ['Hot #🔥', 'Hot', null, ['t-fire']],
    ['Hot #🚀', 'Hot #🚀', null, []],
  ])('%s → %s due %s tags %j', (text, title, dueDate, tagIds) => {
    expect(parseQuickAdd(text, now, tags)).toEqual({ title, dueDate, tagIds, urls: [] })
  })

  const mr = { url: 'https://gitlab.com/g/p/-/merge_requests/42', label: 'MR !42' }
  const jira = { url: 'https://acme.atlassian.net/browse/AB-1', label: 'AB-1' }
  const hash = { url: 'http://example.com/docs#bug', label: 'docs' }

  it.each([
    [`Fix login ${mr.url}`, 'Fix login', null, [], [mr]],
    [`Fix login ${mr.url} #bug !tomorrow`, 'Fix login', '2026-03-05', ['t-bug'], [mr]],
    [`Fix login #bug !tomorrow ${mr.url}`, 'Fix login', '2026-03-05', ['t-bug'], [mr]],
    [`Fix login ${mr.url} #bug ${jira.url}`, 'Fix login', null, ['t-bug'], [mr, jira]],
    [`Fix login ${mr.url} ${mr.url}`, 'Fix login', null, [], [mr]],
    [`Read ${hash.url}`, 'Read', null, [], [hash]],
    [`Check ${mr.url} again`, `Check ${mr.url} again`, null, [], []],
    [`Check ${mr.url} again ${jira.url}`, `Check ${mr.url} again`, null, [], [jira]],
    [mr.url, 'MR !42', null, [], [mr]],
    [`${mr.url} ${jira.url}`, 'MR !42', null, [], [mr, jira]],
    [`#bug ${mr.url} !tomorrow`, 'MR !42', '2026-03-05', ['t-bug'], [mr]],
    ['Get ftp://example.com/a', 'Get ftp://example.com/a', null, [], []],
    ['Get https://[', 'Get https://[', null, [], []],
  ])('%s → %s due %s tags %j links %j', (text, title, dueDate, tagIds, urls) => {
    expect(parseQuickAdd(text, now, tags)).toEqual({ title, dueDate, tagIds, urls })
  })
})

describe('doneSummary', () => {
  const t = (createdAt: string, completedAt: string | null) => ({ createdAt, completedAt })

  it('counts the tasks and gives the median days from creation to completion', () => {
    expect(
      doneSummary([
        t('2026-01-01T09:00:00', '2026-01-02T09:00:00'),
        t('2026-01-01T09:00:00', '2026-01-04T09:00:00'),
        t('2026-01-01T09:00:00', '2026-01-11T09:00:00'),
      ]),
    ).toBe('3 done · median 3d')
    expect(
      doneSummary([
        t('2026-01-01T09:00:00', '2026-01-02T09:00:00'),
        t('2026-01-01T09:00:00', '2026-01-04T09:00:00'),
      ]),
    ).toBe('2 done · median 2d')
  })

  it('says same day, and skips the median without completion dates', () => {
    expect(doneSummary([t('2026-01-01T09:00:00', '2026-01-01T17:00:00')])).toBe(
      '1 done · median same day',
    )
    expect(doneSummary([t('2026-01-01T09:00:00', null)])).toBe('1 done')
  })
})
