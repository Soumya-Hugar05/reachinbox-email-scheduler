import { env } from '../../config/env.js';

export const SLACK_SCOPES = ['incoming-webhook'];

export class SlackApiError extends Error {
  constructor(
    message: string,
    /** True when the credential is revoked/invalid and retrying is pointless. */
    public readonly revoked: boolean,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'SlackApiError';
  }
}

export function buildSlackAuthorizeUrl(state: string): string {
  const url = new URL('https://slack.com/oauth/v2/authorize');
  url.searchParams.set('client_id', env.SLACK_CLIENT_ID ?? '');
  url.searchParams.set('scope', SLACK_SCOPES.join(','));
  url.searchParams.set('redirect_uri', env.SLACK_REDIRECT_URI);
  url.searchParams.set('state', state);
  return url.toString();
}

export interface SlackOAuthResult {
  teamId: string;
  teamName: string;
  channelId: string | null;
  channelName: string;
  configurationUrl: string | null;
  webhookUrl: string;
  accessToken: string | null;
  scope: string;
}

interface OAuthV2Response {
  ok: boolean;
  error?: string;
  access_token?: string;
  scope?: string;
  team?: { id: string; name: string };
  incoming_webhook?: {
    channel: string;
    channel_id?: string;
    configuration_url?: string;
    url: string;
  };
}

/** Exchanges an authorization code via https://slack.com/api/oauth.v2.access. */
export async function exchangeSlackCode(code: string): Promise<SlackOAuthResult> {
  const body = new URLSearchParams({
    code,
    redirect_uri: env.SLACK_REDIRECT_URI,
    client_id: env.SLACK_CLIENT_ID ?? '',
    client_secret: env.SLACK_CLIENT_SECRET ?? '',
  });
  const res = await fetch('https://slack.com/api/oauth.v2.access', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json()) as OAuthV2Response;
  if (!data.ok)
    throw new SlackApiError(`Slack OAuth failed: ${data.error ?? res.status}`, false, false);
  if (!data.incoming_webhook?.url || !data.team) {
    throw new SlackApiError(
      'Slack did not return an incoming webhook. Is the "incoming-webhook" scope enabled?',
      false,
      false,
    );
  }
  return {
    teamId: data.team.id,
    teamName: data.team.name,
    channelId: data.incoming_webhook.channel_id ?? null,
    channelName: data.incoming_webhook.channel,
    configurationUrl: data.incoming_webhook.configuration_url ?? null,
    webhookUrl: data.incoming_webhook.url,
    accessToken: data.access_token ?? null,
    scope: data.scope ?? SLACK_SCOPES.join(','),
  };
}

const REVOKED_ERRORS = new Set([
  'no_service',
  'no_service_id',
  'no_team',
  'team_disabled',
  'invalid_token',
  'channel_not_found',
  'channel_is_archived',
  'action_prohibited',
  'no_active_hooks',
  'token_revoked',
]);

export interface SlackMessage {
  text: string;
  blocks?: unknown[];
}

/** Posts to an incoming webhook. Classifies failures as revoked / retryable. */
export async function postToWebhook(webhookUrl: string, message: SlackMessage): Promise<void> {
  const url = new URL(webhookUrl);
  if (url.protocol !== 'https:' || url.hostname !== 'hooks.slack.com') {
    throw new SlackApiError('Refusing to post to a non-Slack webhook URL', true, false);
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new SlackApiError(`Slack request failed: ${(err as Error).message}`, false, true);
  }
  if (res.ok) return;
  const text = (await res.text()).trim();
  if (REVOKED_ERRORS.has(text) || res.status === 404 || res.status === 410 || res.status === 403) {
    throw new SlackApiError(`Slack webhook rejected: ${res.status} ${text}`, true, false);
  }
  throw new SlackApiError(
    `Slack webhook error: ${res.status} ${text}`,
    false,
    res.status >= 500 || res.status === 429,
  );
}

/** Best-effort token revocation on disconnect (removes the app's webhook). */
export async function revokeSlackToken(accessToken: string): Promise<void> {
  await fetch('https://slack.com/api/auth.revoke', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
}

export function rateLimitMessage(p: {
  senderEmail: string;
  hourlyLimit: number;
  scope: string;
  windowStart: Date;
  nextEligibleAt: Date;
}): SlackMessage {
  const scopeText = p.scope === 'CAMPAIGN' ? 'Campaign hourly limit' : 'Hourly limit';
  const unix = Math.floor(p.nextEligibleAt.getTime() / 1000);
  const iso = p.nextEligibleAt.toISOString();
  const text =
    `Email Rate Limit Reached — sender ${p.senderEmail} hit ${p.hourlyLimit} emails per hour. ` +
    `Remaining emails are delayed until ${iso}.`;
  return {
    text,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: 'Email Rate Limit Reached' } },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Sender:*\n${p.senderEmail}` },
          { type: 'mrkdwn', text: `*${scopeText}:*\n${p.hourlyLimit} emails` },
          { type: 'mrkdwn', text: `*Window started:*\n${p.windowStart.toISOString()}` },
          {
            type: 'mrkdwn',
            text: `*Next eligible time:*\n<!date^${unix}^{date_short_pretty} {time_secs}|${iso}>`,
          },
        ],
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: 'Remaining emails have been delayed until the next available sending window. Nothing was dropped.',
          },
        ],
      },
    ],
  };
}
