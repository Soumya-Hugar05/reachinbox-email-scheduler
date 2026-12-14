import { AlertTriangle, CheckCircle2, CircleHelp, Clock, Loader2, RotateCw, XCircle } from 'lucide-react';
import type { EmailStatus } from '../../types/api';
import { cn } from '../../utils/cn';
import { STATUS_META } from '../../utils/status';

const tones = {
  neutral: 'bg-subtle text-ink-2',
  info: 'bg-info-soft text-info',
  warning: 'bg-warning-soft text-warning',
  success: 'bg-success-soft text-success',
  danger: 'bg-danger-soft text-danger',
  muted: 'bg-muted-soft text-muted',
};

const icons: Record<EmailStatus, typeof Clock> = {
  SCHEDULED: Clock,
  PROCESSING: Loader2,
  RATE_LIMITED: AlertTriangle,
  RETRYING: RotateCw,
  SENT: CheckCircle2,
  FAILED: XCircle,
  DELIVERY_UNKNOWN: CircleHelp,
};

export function StatusBadge({ status, className }: { status: EmailStatus; className?: string }) {
  const meta = STATUS_META[status];
  const Icon = icons[status];
  return (
    <span
      title={meta.description}
      className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', tones[meta.tone], className)}
    >
      <Icon className={cn('size-3.5', status === 'PROCESSING' && 'animate-spin')} aria-hidden />
      {meta.label}
    </span>
  );
}
