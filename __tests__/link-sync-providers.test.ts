import { describe, expect, it } from 'vitest'
import { githubApiBase, mapPrState, parsePrUrl } from '../lib/link-sync/github'
import { mapMrState, parseMrUrl } from '../lib/link-sync/gitlab'

const GL = 'https://gitlab.com'
const GH = 'https://github.com'

describe('parseMrUrl', () => {
  it('reads project path and iid, subgroups included', () => {
    expect(parseMrUrl(`${GL}/acme/app/-/merge_requests/12`, GL)).toEqual({
      project: 'acme/app',
      iid: 12,
    })
    expect(parseMrUrl(`${GL}/acme/team/app/-/merge_requests/3/diffs?x=1`, GL)).toEqual({
      project: 'acme/team/app',
      iid: 3,
    })
    expect(parseMrUrl(`${GL}/acme/app/merge_requests/4`, GL)).toEqual({
      project: 'acme/app',
      iid: 4,
    })
  })

  it('rejects other hosts, non-MR links and garbage', () => {
    expect(parseMrUrl('https://evil.example/acme/app/-/merge_requests/1', GL)).toBeNull()
    expect(parseMrUrl('https://github.com/acme/app/pull/1', GL)).toBeNull()
    expect(parseMrUrl(`${GL}/acme/app/-/issues/1`, GL)).toBeNull()
    expect(parseMrUrl('not a url', GL)).toBeNull()
    expect(parseMrUrl(`${GL}/acme/%zz/-/merge_requests/1`, GL)).toBeNull()
  })

  it('handles a GitLab installed under a sub-path', () => {
    const base = 'https://host.example/gitlab'
    expect(parseMrUrl(`${base}/acme/app/-/merge_requests/5`, base)).toEqual({
      project: 'acme/app',
      iid: 5,
    })
    expect(parseMrUrl('https://host.example/acme/app/-/merge_requests/5', base)).toBeNull()
    expect(parseMrUrl('https://host.example/gitlabx/acme/app/-/merge_requests/5', base)).toBeNull()
  })
})

describe('mapMrState', () => {
  it('maps GitLab states', () => {
    expect(mapMrState({ state: 'opened' })).toBeNull()
    expect(mapMrState({ state: 'opened', draft: true })).toBe('draft')
    expect(mapMrState({ state: 'merged' })).toBe('merged')
    expect(mapMrState({ state: 'closed' })).toBe('closed')
    expect(mapMrState({ state: 'locked' })).toBeUndefined()
  })
})

describe('parsePrUrl', () => {
  it('reads owner/repo and number', () => {
    expect(parsePrUrl(`${GH}/acme/app/pull/12`, GH)).toEqual({ repo: 'acme/app', number: 12 })
    expect(parsePrUrl(`${GH}/acme/my.app-2/pull/3/files?x=1`, GH)).toEqual({
      repo: 'acme/my.app-2',
      number: 3,
    })
  })

  it('rejects other hosts, non-PR links and garbage', () => {
    expect(parsePrUrl('https://evil.example/acme/app/pull/1', GH)).toBeNull()
    expect(parsePrUrl('https://api.github.com/acme/app/pull/1', GH)).toBeNull()
    expect(parsePrUrl(`${GL}/acme/app/-/merge_requests/1`, GH)).toBeNull()
    expect(parsePrUrl(`${GH}/acme/app/issues/1`, GH)).toBeNull()
    expect(parsePrUrl(`${GH}/acme/team/app/pull/1`, GH)).toBeNull()
    expect(parsePrUrl(`${GH}/acme/a%2Fb/pull/1`, GH)).toBeNull()
    expect(parsePrUrl('not a url', GH)).toBeNull()
  })
})

describe('githubApiBase', () => {
  it('uses api.github.com for github.com and /api/v3 for GitHub Enterprise', () => {
    expect(githubApiBase(GH)).toBe('https://api.github.com')
    expect(githubApiBase('https://ghe.example')).toBe('https://ghe.example/api/v3')
  })
})

describe('mapPrState', () => {
  it('maps GitHub states', () => {
    expect(mapPrState({ state: 'open' })).toBeNull()
    expect(mapPrState({ state: 'open', draft: true })).toBe('draft')
    expect(mapPrState({ state: 'closed', merged: true })).toBe('merged')
    expect(mapPrState({ state: 'closed', merged_at: '2026-01-01T00:00:00Z' })).toBe('merged')
    expect(mapPrState({ state: 'closed', merged: false, merged_at: null })).toBe('closed')
    expect(mapPrState({ state: 'weird' })).toBeUndefined()
  })
})
