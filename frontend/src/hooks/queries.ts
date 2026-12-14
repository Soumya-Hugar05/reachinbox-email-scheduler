import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, setCsrfToken } from '../services/apiClient';
import { api, type EmailListParams } from '../services/endpoints';
import type { CreateSenderInput, MeResponse, ScheduleRequest } from '../types/api';

export const queryKeys = {
  me: ['me'] as const,
  config: ['config'] as const,
  senders: ['senders'] as const,
  emails: (p: EmailListParams) => ['emails', p] as const,
  emailsAll: ['emails'] as const,
  email: (id: string) => ['email', id] as const,
  stats: ['stats'] as const,
  slack: ['slack'] as const,
};

/** Current session. Resolves to null (not an error) when signed out. */
export function useMe() {
  return useQuery<MeResponse | null>({
    queryKey: queryKeys.me,
    queryFn: async () => {
      try {
        const me = await api.me();
        setCsrfToken(me.csrfToken);
        return me;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setCsrfToken(null);
          return null;
        }
        throw err;
      }
    },
    staleTime: 5 * 60_000,
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });
}

export function useConfig() {
  return useQuery({ queryKey: queryKeys.config, queryFn: api.config, staleTime: Infinity });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      setCsrfToken(null);
      qc.clear();
      qc.setQueryData(queryKeys.me, null);
    },
  });
}

export function useEmails(params: EmailListParams) {
  return useQuery({
    queryKey: queryKeys.emails(params),
    queryFn: () => api.emails(params),
    placeholderData: keepPreviousData,
    // Scheduled emails change state as workers process them.
    refetchInterval: params.view === 'scheduled' ? 5000 : 10_000,
    refetchIntervalInBackground: false,
  });
}

export function useEmail(id: string | null) {
  return useQuery({
    queryKey: queryKeys.email(id ?? ''),
    queryFn: () => api.email(id!),
    enabled: Boolean(id),
    refetchInterval: 5000,
  });
}

export function useStats() {
  return useQuery({ queryKey: queryKeys.stats, queryFn: api.stats, refetchInterval: 5000 });
}

export function useSenders() {
  return useQuery({ queryKey: queryKeys.senders, queryFn: api.senders });
}

export function useCreateSender() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateSenderInput) => api.createSender(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.senders }),
  });
}

export function useVerifySender() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.verifySender(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.senders }),
  });
}

export function useDeleteSender() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteSender(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.senders }),
  });
}

export function useSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, key }: { body: ScheduleRequest; key: string }) => api.schedule(body, key),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.emailsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.stats });
    },
  });
}

export function useSlackStatus() {
  return useQuery({ queryKey: queryKeys.slack, queryFn: api.slackStatus });
}

export function useSlackDisconnect() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.slackDisconnect,
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.slack }),
  });
}

export function useSlackTest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.slackTest,
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.slack }),
  });
}
