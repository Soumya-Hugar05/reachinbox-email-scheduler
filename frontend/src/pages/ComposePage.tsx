import { ArrowLeft, CalendarClock, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { AddSenderModal } from '../components/AddSenderModal';
import { RecipientUpload, type RecipientFile } from '../components/RecipientUpload';
import { Button } from '../components/ui/Button';
import { Field, Input, Select, Textarea } from '../components/ui/Field';
import { InlineError, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/toastContext';
import { useConfig, useSchedule, useSenders } from '../hooks/queries';
import { ApiError, newIdempotencyKey } from '../services/apiClient';
import type { ScheduleRequest } from '../types/api';
import {
  estimateLastSend,
  formatDateTime,
  formatDuration,
  localInputToUtcIso,
  toLocalInputValue,
  userTimeZone,
} from '../utils/datetime';

type Errors = Partial<Record<'sender' | 'subject' | 'body' | 'recipients' | 'startAt' | 'delay' | 'hourly', string>>;

function presets(now: Date) {
  const inMinutes = (m: number) => new Date(Math.ceil((now.getTime() + m * 60_000) / 60_000) * 60_000);
  const tomorrowAt = (h: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    d.setHours(h, 0, 0, 0);
    return d;
  };
  return [
    { label: 'In 5 minutes', at: inMinutes(5) },
    { label: 'In 1 hour', at: inMinutes(60) },
    { label: 'Tomorrow 9:00', at: tomorrowAt(9) },
    { label: 'Tomorrow 14:00', at: tomorrowAt(14) },
  ];
}

export function ComposePage() {
  const navigate = useNavigate();
  const toast = useToast();
  const { data: config } = useConfig();
  const { data: senders, isLoading: sendersLoading } = useSenders();
  const schedule = useSchedule();

  const minDelaySec = Math.ceil((config?.limits.minSendDelayMs ?? 0) / 1000);
  const maxHourly = config?.limits.maxEmailsPerHourPerSender ?? 200;
  const maxRecipients = config?.limits.maxRecipientsPerCampaign ?? 10_000;

  const [senderId, setSenderId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [file, setFile] = useState<RecipientFile | null>(null);
  const [startAt, setStartAt] = useState(() => toLocalInputValue(new Date(Date.now() + 5 * 60_000)));
  const [delaySec, setDelaySec] = useState('');
  const [hourly, setHourly] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [addingSender, setAddingSender] = useState(false);
  // Wall clock for the summary and presets, refreshed periodically.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // One idempotency key per distinct payload: retrying the same submission
  // (double click, network error) reuses it, so the server never creates
  // the campaign twice; changing the form produces a new key.
  const keyRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const effectiveSender = senderId || senders?.[0]?.id || '';
  const sender = senders?.find((s) => s.id === effectiveSender);
  const delayMs = Math.max(Number(delaySec || minDelaySec) * 1000, config?.limits.minSendDelayMs ?? 0);
  const hourlyLimit = Number(hourly || Math.min(sender?.effectiveHourlyLimit ?? maxHourly, maxHourly));
  const count = file?.parsed.valid.length ?? 0;

  const summary = useMemo(() => {
    if (!count) return null;
    let start: Date;
    try {
      start = new Date(localInputToUtcIso(startAt));
    } catch {
      return null;
    }
    if (start.getTime() < nowMs) start = new Date(nowMs);
    const last = estimateLastSend(start, count, delayMs, Math.max(1, Math.min(hourlyLimit, sender?.effectiveHourlyLimit ?? hourlyLimit)), config?.limits.rateLimitWindowMs);
    return { start, last, span: last.getTime() - start.getTime() };
  }, [count, startAt, delayMs, hourlyLimit, sender, config, nowMs]);

  const validate = (): Errors => {
    const e: Errors = {};
    if (!effectiveSender) e.sender = 'Add a sender first.';
    if (!subject.trim()) e.subject = 'Subject is required.';
    else if (subject.length > 998) e.subject = 'Subject is too long.';
    if (!body.trim()) e.body = 'Email body is required.';
    if (!file || count === 0) e.recipients = 'Upload a file with at least one valid email address.';
    else if (count > maxRecipients) e.recipients = `At most ${maxRecipients.toLocaleString()} recipients per campaign.`;
    try {
      const t = new Date(localInputToUtcIso(startAt)).getTime();
      if (t < Date.now() - 60_000) e.startAt = 'Start time is in the past.';
    } catch {
      e.startAt = 'Choose a valid date and time.';
    }
    const d = Number(delaySec || minDelaySec);
    if (!Number.isFinite(d) || d < 0 || d > 86_400) e.delay = 'Use 0 – 86,400 seconds.';
    else if (d < minDelaySec) e.delay = `The server minimum is ${minDelaySec} s.`;
    const h = Number(hourly || hourlyLimit);
    if (!Number.isInteger(h) || h < 1) e.hourly = 'Must be at least 1.';
    else if (h > maxHourly) e.hourly = `Cannot exceed the server maximum of ${maxHourly}.`;
    return e;
  };

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (schedule.isPending) return;
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) return;

    const payload: ScheduleRequest = {
      senderId: effectiveSender,
      subject: subject.trim(),
      body,
      recipients: file!.parsed.valid,
      startAt: localInputToUtcIso(startAt),
      delayMs,
      hourlyLimit,
    };
    const fingerprint = JSON.stringify(payload);
    if (keyRef.current?.fingerprint !== fingerprint) keyRef.current = { fingerprint, key: newIdempotencyKey() };

    schedule.mutate(
      { body: payload, key: keyRef.current.key },
      {
        onSuccess: (res) => {
          keyRef.current = null;
          toast.success(
            res.replayed ? 'Campaign already scheduled' : 'Campaign scheduled',
            `${res.campaign.recipientCount.toLocaleString()} emails, first at ${formatDateTime(res.campaign.firstSendAt)}.` +
              (res.recipients.duplicates || res.recipients.invalid ? ` Skipped ${res.recipients.invalid} invalid and ${res.recipients.duplicates} duplicate addresses.` : ''),
          );
          navigate('/scheduled');
        },
        onError: (err) => {
          if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') setErrors({});
          toast.error('Could not schedule', (err as Error).message);
        },
      },
    );
  };

  const now = new Date(nowMs);
  return (
    <div className="mx-auto max-w-5xl px-4 py-5 sm:px-6">
      <div className="mb-5 flex items-center gap-2">
        <Button variant="ghost" size="sm" aria-label="Back" icon={<ArrowLeft className="size-4" />} onClick={() => navigate(-1)} />
        <h1 className="text-lg font-semibold">Compose new email</h1>
      </div>

      <form onSubmit={submit} noValidate className="grid gap-6 lg:grid-cols-[1fr_300px]">
        <div className="space-y-4 rounded-lg border border-line bg-surface p-5">
          <Field label="From" required error={errors.sender}>
            {(p) =>
              sendersLoading ? (
                <Skeleton className="h-9 w-full" />
              ) : (
                <div className="flex gap-2">
                  <Select id={p.id} invalid={p.invalid} aria-describedby={p.describedBy} value={effectiveSender} onChange={(e) => setSenderId(e.target.value)} disabled={!senders?.length}>
                    {!senders?.length && <option value="">No senders yet</option>}
                    {senders?.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} — {s.email}
                      </option>
                    ))}
                  </Select>
                  <Button icon={<Plus className="size-4" />} onClick={() => setAddingSender(true)}>
                    Add
                  </Button>
                </div>
              )
            }
          </Field>

          <Field label="Recipients" required>
            {() => <RecipientUpload value={file} onChange={setFile} maxRecipients={maxRecipients} error={errors.recipients} />}
          </Field>

          <Field label="Subject" required error={errors.subject}>
            {(p) => <Input id={p.id} invalid={p.invalid} aria-describedby={p.describedBy} value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={998} placeholder="Subject line" />}
          </Field>

          <Field label="Body" required error={errors.body}>
            {(p) => <Textarea id={p.id} invalid={p.invalid} aria-describedby={p.describedBy} value={body} onChange={(e) => setBody(e.target.value)} rows={12} placeholder="Write your message…" />}
          </Field>
        </div>

        <aside className="space-y-4">
          <div className="space-y-4 rounded-lg border border-line bg-surface p-5">
            <Field label="Start date & time" required error={errors.startAt} hint={`Your time zone: ${userTimeZone()}`}>
              {(p) => (
                <>
                  <Input id={p.id} invalid={p.invalid} aria-describedby={p.describedBy} type="datetime-local" value={startAt} min={toLocalInputValue(now)} onChange={(e) => setStartAt(e.target.value)} />
                  <div className="flex flex-wrap gap-1.5">
                    {presets(now).map((pr) => (
                      <button key={pr.label} type="button" onClick={() => setStartAt(toLocalInputValue(pr.at))} className="rounded-md border border-line px-2 py-1 text-xs text-ink-2 hover:bg-subtle">
                        {pr.label}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </Field>
            <Field label="Delay between emails (seconds)" error={errors.delay} hint={minDelaySec ? `Server minimum: ${minDelaySec} s` : undefined}>
              {(p) => <Input id={p.id} invalid={p.invalid} aria-describedby={p.describedBy} type="number" min={minDelaySec} max={86400} step={1} value={delaySec} placeholder={String(minDelaySec)} onChange={(e) => setDelaySec(e.target.value)} />}
            </Field>
            <Field label="Hourly limit" error={errors.hourly} hint={`Server maximum: ${maxHourly} per sender`}>
              {(p) => <Input id={p.id} invalid={p.invalid} aria-describedby={p.describedBy} type="number" min={1} max={maxHourly} step={1} value={hourly} placeholder={String(hourlyLimit)} onChange={(e) => setHourly(e.target.value)} />}
            </Field>
          </div>

          <div className="rounded-lg border border-line bg-surface p-5" aria-live="polite">
            <h2 className="mb-2 flex items-center gap-2 text-[13px] font-medium text-ink-2">
              <CalendarClock className="size-4" /> Summary
            </h2>
            {summary ? (
              <dl className="space-y-1.5 text-sm" data-testid="schedule-summary">
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">Recipients</dt>
                  <dd className="font-medium tabular-nums">{count.toLocaleString()}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">First send</dt>
                  <dd className="text-right">{formatDateTime(summary.start.toISOString())}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">Last send (est.)</dt>
                  <dd className="text-right">{formatDateTime(summary.last.toISOString())}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">Duration (est.)</dt>
                  <dd>{formatDuration(summary.span)}</dd>
                </div>
                <p className="pt-1 text-xs text-ink-3">
                  {formatDuration(delayMs)} apart, at most {hourlyLimit}/hour. Other campaigns on this sender share its hourly capacity.
                </p>
              </dl>
            ) : (
              <p className="text-sm text-ink-3">Upload recipients to see the schedule.</p>
            )}
            {schedule.error && !(schedule.error instanceof ApiError && schedule.error.code === 'VALIDATION_ERROR') && (
              <div className="mt-3">
                <InlineError message={(schedule.error as Error).message} />
              </div>
            )}
            <Button type="submit" variant="primary" className="mt-4 w-full" loading={schedule.isPending}>
              {schedule.isPending ? 'Scheduling…' : 'Schedule'}
            </Button>
          </div>
        </aside>
      </form>
      <AddSenderModal open={addingSender} onClose={() => setAddingSender(false)} onCreated={(s) => setSenderId(s.id)} />
    </div>
  );
}
