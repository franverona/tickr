import { formatTimestamp } from '@/lib/dates'

const DOT_COLOR: Record<string, string> = {
  Created: 'bg-surface-400',
  Completed: 'bg-emerald-400',
  Archived: 'bg-amber-400',
}

interface HistoryTimelineProps {
  events: [label: string, at: string][]
}

export default function HistoryTimeline({ events }: HistoryTimelineProps) {
  return (
    <ol className="mt-2">
      {events.map(([label, at], i) => (
        <li
          key={label}
          title={new Date(at).toLocaleString()}
          className="relative flex gap-2 pb-1.5 pl-4 text-xs leading-4 last:pb-0"
        >
          {i < events.length - 1 && (
            <span
              aria-hidden="true"
              className="bg-surface-700 absolute top-3 -bottom-1 left-[3px] w-px"
            />
          )}
          <span
            aria-hidden="true"
            className={`absolute top-[4.5px] left-0 h-[7px] w-[7px] rounded-full ${
              DOT_COLOR[label] ?? 'bg-surface-400'
            }`}
          />
          <span className="text-surface-300">{label}</span>
          <span className="text-surface-500">{formatTimestamp(at)}</span>
        </li>
      ))}
    </ol>
  )
}
