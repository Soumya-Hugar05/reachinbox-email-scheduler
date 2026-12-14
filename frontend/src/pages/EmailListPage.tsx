import { PenSquare, SearchX } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { EmailDetailModal } from '../components/EmailDetailModal';
import { EmailTable } from '../components/EmailTable';
import { Button } from '../components/ui/Button';
import { Select } from '../components/ui/Field';
import { Pagination } from '../components/ui/Pagination';
import { EmptyState, ErrorState } from '../components/ui/States';
import { useEmails } from '../hooks/queries';
import type { EmailView } from '../services/endpoints';
import type { EmailStatus } from '../types/api';
import { userTimeZone } from '../utils/datetime';
import { SCHEDULED_STATUSES, SENT_STATUSES, STATUS_META } from '../utils/status';

const PAGE_SIZE = 25;

export function EmailListPage({ view }: { view: EmailView }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<string | null>(null);

  const q = params.get('q') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const statusParam = params.get('status') as EmailStatus | null;
  const allowed = view === 'scheduled' ? SCHEDULED_STATUSES : SENT_STATUSES;
  const status = statusParam && allowed.includes(statusParam) ? statusParam : undefined;

  const { data, isLoading, isFetching, error, refetch } = useEmails({ view, page, pageSize: PAGE_SIZE, q, status });

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next);
  };

  const title = view === 'scheduled' ? 'Scheduled' : 'Sent';
  const empty = data && data.data.length === 0;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 px-4 pt-5 pb-3 sm:px-6">
        <div className="mr-auto">
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="text-xs text-ink-3">
            {q ? `Search results for “${q}” · ` : ''}Times shown in {userTimeZone()}
            {isFetching && !isLoading ? ' · updating…' : ''}
          </p>
        </div>
        <label className="flex items-center gap-2 text-[13px] text-ink-3">
          Status
          <Select value={status ?? ''} onChange={(e) => update({ status: e.target.value || null, page: null })} className="h-8 w-44 text-[13px]" aria-label="Filter by status">
            <option value="">All</option>
            {allowed.map((s) => (
              <option key={s} value={s}>
                {STATUS_META[s].label}
              </option>
            ))}
          </Select>
        </label>
      </div>

      <div className="mx-4 mb-6 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-surface sm:mx-6">
        {error ? (
          <ErrorState message={(error as Error).message} onRetry={() => void refetch()} />
        ) : empty ? (
          q || status ? (
            <EmptyState icon={<SearchX className="size-8" strokeWidth={1.5} />} title="No matching emails" description="Try a different search term or status filter." />
          ) : view === 'scheduled' ? (
            <EmptyState
              title="No scheduled emails"
              description="Emails waiting to be sent will appear here."
              action={
                <Button variant="primary" icon={<PenSquare className="size-4" />} onClick={() => navigate('/compose')}>
                  Compose
                </Button>
              }
            />
          ) : (
            <EmptyState title="Nothing sent yet" description="Sent, failed and unconfirmed emails will appear here." />
          )
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-auto">
              <EmailTable view={view} emails={data?.data} loading={isLoading} onSelect={setSelected} />
            </div>
            {data && <Pagination meta={data.meta} onPage={(p) => update({ page: p > 1 ? String(p) : null })} />}
          </>
        )}
      </div>
      <EmailDetailModal id={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
