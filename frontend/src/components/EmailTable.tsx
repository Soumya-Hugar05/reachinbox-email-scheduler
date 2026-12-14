import { ExternalLink } from 'lucide-react';
import type { Email } from '../types/api';
import type { EmailView } from '../services/endpoints';
import { formatDateTime, formatListTime, formatRelative } from '../utils/datetime';
import { Skeleton } from './ui/States';
import { StatusBadge } from './ui/StatusBadge';

function Highlighted({ html, fallback }: { html?: string; fallback: string }) {
  if (!html) return <>{fallback}</>;
  // Elasticsearch highlight fragments: escape everything, then restore <mark>.
  const safe = html
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/&lt;mark&gt;/g, '<mark>')
    .replace(/&lt;\/mark&gt;/g, '</mark>');
  return <span dangerouslySetInnerHTML={{ __html: safe }} />;
}

function TimeCell({ email, view }: { email: Email; view: EmailView }) {
  if (view === 'sent') {
    const at = email.sentAt ?? email.updatedAt;
    return (
      <span title={formatDateTime(at)} className="tabular-nums">
        {formatListTime(at)}
      </span>
    );
  }
  const moved = email.nextEligibleAt !== email.scheduledAt;
  return (
    <div className="flex flex-col">
      <span title={formatDateTime(email.nextEligibleAt)} className="tabular-nums">
        {formatListTime(email.nextEligibleAt)}
      </span>
      {moved && (
        <span className="text-xs text-ink-3" title={`Originally scheduled for ${formatDateTime(email.scheduledAt)}`}>
          {email.status === 'RATE_LIMITED' ? 'next window ' : 'moved, '}
          {formatRelative(email.nextEligibleAt)}
        </span>
      )}
    </div>
  );
}

interface EmailTableProps {
  view: EmailView;
  emails: Email[] | undefined;
  loading: boolean;
  onSelect: (id: string) => void;
}

export function EmailTable({ view, emails, loading, onSelect }: EmailTableProps) {
  const timeLabel = view === 'sent' ? 'Sent' : 'Scheduled for';
  return (
    <table className="w-full table-fixed border-collapse text-sm">
      <thead className="sticky top-0 z-10 bg-surface">
        <tr className="border-b border-line text-left text-xs font-medium text-ink-3">
          <th scope="col" className="w-[34%] px-4 py-2.5 font-medium sm:w-[28%]">
            Recipient
          </th>
          <th scope="col" className="hidden px-4 py-2.5 font-medium sm:table-cell">
            Subject
          </th>
          <th scope="col" className="w-[30%] px-4 py-2.5 font-medium sm:w-[18%]">
            {timeLabel}
          </th>
          <th scope="col" className="w-[36%] px-4 py-2.5 font-medium sm:w-[16%]">
            Status
          </th>
          {view === 'sent' && (
            <th scope="col" className="hidden w-[8%] px-4 py-2.5 font-medium md:table-cell">
              <span className="sr-only">Preview</span>
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {loading &&
          Array.from({ length: 8 }, (_, i) => (
            <tr key={i} className="border-b border-line" data-testid="row-skeleton">
              <td className="px-4 py-3">
                <Skeleton className="h-4 w-40" />
              </td>
              <td className="hidden px-4 py-3 sm:table-cell">
                <Skeleton className="h-4 w-56" />
              </td>
              <td className="px-4 py-3">
                <Skeleton className="h-4 w-20" />
              </td>
              <td className="px-4 py-3">
                <Skeleton className="h-5 w-20 rounded-full" />
              </td>
              {view === 'sent' && <td className="hidden md:table-cell" />}
            </tr>
          ))}
        {!loading &&
          emails?.map((e) => (
            <tr
              key={e.id}
              onClick={() => onSelect(e.id)}
              onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), onSelect(e.id))}
              tabIndex={0}
              className="cursor-pointer border-b border-line align-top transition-colors hover:bg-subtle/70 focus:bg-subtle focus:outline-none"
            >
              <td className="truncate px-4 py-3">
                <span className="font-medium text-ink">{e.recipient}</span>
                <span className="block truncate text-xs text-ink-3 sm:hidden">{e.subject}</span>
              </td>
              <td className="hidden px-4 py-3 sm:table-cell">
                <div className="truncate text-ink-2">
                  <Highlighted html={e.highlight?.subject?.[0]} fallback={e.subject} />
                </div>
                {e.highlight?.body?.[0] && (
                  <div className="truncate text-xs text-ink-3">
                    <Highlighted html={e.highlight.body[0]} fallback="" />
                  </div>
                )}
                {view === 'sent' && e.failureReason && e.status !== 'SENT' && (
                  <div className="truncate text-xs text-danger" title={e.failureReason}>
                    {e.failureReason}
                  </div>
                )}
              </td>
              <td className="px-4 py-3 text-ink-2">
                <TimeCell email={e} view={view} />
              </td>
              <td className="px-4 py-3">
                <StatusBadge status={e.status} />
                {e.attemptCount > 1 && <span className="mt-1 block text-xs text-ink-3">{e.attemptCount} attempts</span>}
              </td>
              {view === 'sent' && (
                <td className="hidden px-4 py-3 md:table-cell">
                  {e.previewUrl && (
                    <a
                      href={e.previewUrl}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(ev) => ev.stopPropagation()}
                      className="inline-flex items-center gap-1 text-[13px] text-info hover:underline"
                      title="Open the Ethereal preview"
                    >
                      Preview <ExternalLink className="size-3.5" />
                    </a>
                  )}
                </td>
              )}
            </tr>
          ))}
      </tbody>
    </table>
  );
}
