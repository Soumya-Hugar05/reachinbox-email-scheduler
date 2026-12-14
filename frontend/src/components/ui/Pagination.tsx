import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PageMeta } from '../../types/api';
import { Button } from './Button';

export function Pagination({ meta, onPage }: { meta: PageMeta; onPage: (page: number) => void }) {
  if (meta.total === 0) return null;
  const from = (meta.page - 1) * meta.pageSize + 1;
  const to = Math.min(meta.page * meta.pageSize, meta.total);
  return (
    <nav className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[13px] text-ink-3" aria-label="Pagination">
      <span>
        {from.toLocaleString()}–{to.toLocaleString()} of {meta.total.toLocaleString()}
      </span>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)} aria-label="Previous page" icon={<ChevronLeft className="size-4" />} />
        <span className="px-1 tabular-nums">
          {meta.page} / {meta.totalPages}
        </span>
        <Button size="sm" variant="ghost" disabled={meta.page >= meta.totalPages} onClick={() => onPage(meta.page + 1)} aria-label="Next page" icon={<ChevronRight className="size-4" />} />
      </div>
    </nav>
  );
}
