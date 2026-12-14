const DEFAULT_WEEKS = 4
const WEEK_MS = 7 * 24 * 60 * 60 * 1000

// `0` disables; unset or anything but a whole number falls back to the default
export function autoArchiveWeeks(raw = process.env.AUTO_ARCHIVE_WEEKS): number {
  const value = raw?.trim() ?? ''
  return /^\d+$/.test(value) ? Number(value) : DEFAULT_WEEKS
}

export function autoArchiveCutoff(now: Date, weeks: number): string | null {
  return weeks > 0 ? new Date(now.getTime() - weeks * WEEK_MS).toISOString() : null
}
