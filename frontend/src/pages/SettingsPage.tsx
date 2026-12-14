import { ExternalLink, Plus, RefreshCw, Send, Slack, Trash2, Unplug } from 'lucide-react';
import { useState } from 'react';
import { AddSenderModal } from '../components/AddSenderModal';
import { Button } from '../components/ui/Button';
import { EmptyState, ErrorState, InlineError, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/toastContext';
import { useDeleteSender, useSenders, useSlackDisconnect, useSlackStatus, useSlackTest, useVerifySender } from '../hooks/queries';
import { oauthUrls } from '../services/endpoints';
import { formatDateTime } from '../utils/datetime';

function Section({ title, description, action, children }: { title: string; description: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <p className="mt-0.5 text-[13px] text-ink-3">{description}</p>
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

function SendersSection() {
  const { data, isLoading, error, refetch } = useSenders();
  const verify = useVerifySender();
  const remove = useDeleteSender();
  const toast = useToast();
  const [adding, setAdding] = useState(false);

  return (
    <Section
      title="Senders"
      description="SMTP accounts used to send campaigns. Passwords are encrypted at rest and never returned by the API."
      action={
        <Button variant="primary" size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
          Add sender
        </Button>
      }
    >
      {isLoading && (
        <div className="space-y-2 p-5">
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-5 w-1/3" />
        </div>
      )}
      {error && <ErrorState message={(error as Error).message} onRetry={() => void refetch()} />}
      {data && data.length === 0 && <EmptyState title="No senders yet" description="Add an Ethereal inbox to start sending test campaigns." />}
      {data && data.length > 0 && (
        <ul>
          {data.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3 last:border-b-0">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {s.name} <span className="font-normal text-ink-3">&lt;{s.email}&gt;</span>
                </p>
                <p className="text-xs text-ink-3">
                  {s.smtpHost}:{s.smtpPort} · max {s.effectiveHourlyLimit}/hour · verified {formatDateTime(s.verifiedAt)}
                </p>
              </div>
              {s.isEthereal && s.etherealInboxUrl && (
                <a href={s.etherealInboxUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] text-info hover:underline">
                  Ethereal inbox <ExternalLink className="size-3.5" />
                </a>
              )}
              <Button
                size="sm"
                variant="ghost"
                icon={<RefreshCw className="size-3.5" />}
                loading={verify.isPending && verify.variables === s.id}
                onClick={() =>
                  verify.mutate(s.id, {
                    onSuccess: () => toast.success('SMTP connection verified'),
                    onError: (e) => toast.error('Verification failed', (e as Error).message),
                  })
                }
              >
                Verify
              </Button>
              <Button
                size="sm"
                variant="danger"
                icon={<Trash2 className="size-3.5" />}
                loading={remove.isPending && remove.variables === s.id}
                onClick={() => {
                  if (!window.confirm(`Remove sender ${s.email}?`)) return;
                  remove.mutate(s.id, {
                    onSuccess: () => toast.success('Sender removed'),
                    onError: (e) => toast.error('Could not remove sender', (e as Error).message),
                  });
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <AddSenderModal open={adding} onClose={() => setAdding(false)} />
    </Section>
  );
}

function SlackSection() {
  const { data, isLoading, error, refetch } = useSlackStatus();
  const disconnect = useSlackDisconnect();
  const test = useSlackTest();
  const toast = useToast();

  return (
    <Section title="Slack" description="Get a Slack message when a sender reaches its hourly limit. Delivery is retried and never blocks sending.">
      <div className="px-5 py-4">
        {isLoading && <Skeleton className="h-5 w-1/2" />}
        {error && <ErrorState message={(error as Error).message} onRetry={() => void refetch()} />}
        {data && !data.configured && <InlineError message="Slack is not configured on the server (SLACK_CLIENT_ID / SLACK_CLIENT_SECRET)." />}
        {data && data.configured && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <Slack className="size-5 text-ink-2" />
              <div className="min-w-0 flex-1 text-sm">
                {data.connected ? (
                  <>
                    <p className="font-medium">
                      Connected to {data.teamName} · <span className="text-ink-2">{data.channelName}</span>
                    </p>
                    <p className="text-xs text-ink-3">Since {formatDateTime(data.connectedAt)}</p>
                  </>
                ) : data.status === 'REVOKED' ? (
                  <>
                    <p className="font-medium text-warning">Access revoked</p>
                    <p className="text-xs text-ink-3">{data.lastError ?? 'Reconnect Slack to resume notifications.'}</p>
                  </>
                ) : (
                  <p className="text-ink-2">Not connected</p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant={data.connected ? 'secondary' : 'primary'} onClick={() => (window.location.href = oauthUrls.slackConnect)}>
                  {data.status === 'NOT_CONNECTED' ? 'Connect Slack' : 'Reconnect'}
                </Button>
                {data.connected && (
                  <Button
                    size="sm"
                    icon={<Send className="size-3.5" />}
                    loading={test.isPending}
                    onClick={() =>
                      test.mutate(undefined, {
                        onSuccess: () => toast.success('Test notification sent', `Check ${data.channelName} in Slack.`),
                        onError: (e) => toast.error('Slack test failed', (e as Error).message),
                      })
                    }
                  >
                    Send test
                  </Button>
                )}
                {data.status !== 'NOT_CONNECTED' && (
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<Unplug className="size-3.5" />}
                    loading={disconnect.isPending}
                    onClick={() =>
                      disconnect.mutate(undefined, {
                        onSuccess: () => toast.success('Slack disconnected'),
                        onError: (e) => toast.error('Could not disconnect', (e as Error).message),
                      })
                    }
                  >
                    Disconnect
                  </Button>
                )}
              </div>
            </div>
            {data.lastNotification && (
              <p className="text-xs text-ink-3">
                Last rate-limit alert: {data.lastNotification.status.toLowerCase()} · {formatDateTime(data.lastNotification.sentAt ?? data.lastNotification.createdAt)}
                {data.lastNotification.lastError ? ` · ${data.lastNotification.lastError}` : ''}
              </p>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}

export function SettingsPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-6 sm:px-6">
      <h1 className="text-lg font-semibold">Senders & Slack</h1>
      <SendersSection />
      <SlackSection />
    </div>
  );
}
