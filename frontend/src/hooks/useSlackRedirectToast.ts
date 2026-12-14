import { useEffect } from 'react';
import { useToast } from '../components/ui/toastContext';

/** Handles the ?slack= result after the Slack OAuth redirect. */
export function useSlackRedirectToast() {
  const toast = useToast();
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('slack');
    if (!result) return;
    if (result === 'connected') toast.success('Slack connected', 'Rate-limit alerts will be posted to your channel.');
    else if (result === 'denied') toast.info('Slack connection cancelled');
    else toast.error('Slack connection failed', 'Please try again.');
    params.delete('slack');
    const qs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
  }, [toast]);
}
