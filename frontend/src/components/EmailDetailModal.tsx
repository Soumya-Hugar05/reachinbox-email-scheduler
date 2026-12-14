import { ExternalLink } from 'lucide-react';
import { useEmail } from '../hooks/queries';
import { formatDateTime, formatDuration } from '../utils/datetime';
import { STATUS_META } from '../utils/status';
import { Modal } from './ui/Modal';
import { ErrorState, Skeleton } from './ui/States';
import { StatusBadge } from './ui/StatusBadge';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[130px_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

export function EmailDetailModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data, isLoading, error, refetch } = useEmail(id);
  return (
    <Modal open={Boolean(id)} onClose={onClose} title="Email details" size="lg">
      {isLoading && (
        <div className="space-y-3">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-24 w-full" />
        </div>
      )}
      {error && <ErrorState message={(error as Error).message} onRetry={() => void refetch()} />}
      {data && (
        <div className="space-y-5">
          <dl>
            <Row label="Status">
              <div className="flex flex-col gap-1">
                <StatusBadge status={data.status} className="self-start" />
                <span className="text-xs text-ink-3">{STATUS_META[data.status].description}</span>
              </div>
            </Row>
            <Row label="To">{data.recipient}</Row>
            <Row label="From">
              {data.senderName} &lt;{data.senderEmail}&gt;
            </Row>
            <Row label="Subject">{data.subject}</Row>
            <Row label="Scheduled for">{formatDateTime(data.scheduledAt)}</Row>
            {data.nextEligibleAt !== data.scheduledAt && !data.sentAt && <Row label="Next eligible">{formatDateTime(data.nextEligibleAt)}</Row>}
            {data.sentAt && <Row label="Sent">{formatDateTime(data.sentAt)}</Row>}
            <Row label="Campaign settings">
              {formatDuration(data.campaign.delayMs)} between emails · max {data.campaign.hourlyLimit}/hour
            </Row>
            {data.failureReason && (
              <Row label="Reason">
                <span className="text-danger">{data.failureReason}</span>
              </Row>
            )}
            {data.previewUrl && (
              <Row label="Ethereal">
                <a href={data.previewUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-info hover:underline">
                  Open preview <ExternalLink className="size-3.5" />
                </a>
              </Row>
            )}
          </dl>

          <section>
            <h3 className="mb-2 text-[13px] font-medium text-ink-2">Body</h3>
            <pre className="max-h-56 overflow-auto rounded-md border border-line bg-subtle p-3 font-sans text-sm whitespace-pre-wrap">{data.body}</pre>
          </section>

          <section>
            <h3 className="mb-2 text-[13px] font-medium text-ink-2">SMTP attempts</h3>
            {data.attempts.length === 0 ? (
              <p className="text-sm text-ink-3">No delivery attempts yet. Rate-limit and spacing delays are not counted as attempts.</p>
            ) : (
              <ol className="space-y-2">
                {data.attempts.map((a) => (
                  <li key={a.attemptNumber} className="rounded-md border border-line px-3 py-2 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">Attempt {a.attemptNumber}</span>
                      <span className="text-xs text-ink-3">{formatDateTime(a.startedAt)}</span>
                    </div>
                    <div className="mt-0.5 text-xs text-ink-2">
                      {a.status}
                      {a.smtpResponse && ` · ${a.smtpResponse}`}
                      {a.errorMessage && ` · ${a.errorMessage}`}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}
