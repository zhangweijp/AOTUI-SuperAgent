import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe2 } from 'lucide-react';
import { useAppRuntime } from '../../context/AppRuntimeContext';
import { useTranslation } from '../../i18n/react';

const queryKey = ['system', 'web-settings'];

export function MemberSearchPermission({ tenantId, agentId }: { tenantId: string; agentId: string }) {
  const { client } = useAppRuntime();
  const { t } = useTranslation('settings');
  const cache = useQueryClient();
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey, enabled: !!client?.getWebSettings && !!client.updateWebSettings,
    queryFn: () => client!.getWebSettings!(), staleTime: 0, retry: false,
  });
  const update = useMutation({
    mutationFn: async (allow: boolean) => {
      const { revision, search, fetch, credential, denied } = data!;
      return client!.updateWebSettings!({
        revision, search, fetch, credential,
        denied: allow ? denied.filter(id => id !== agentId) : [...new Set([...denied, agentId])],
      });
    },
    onSuccess: result => cache.setQueryData(queryKey, result),
    onError: () => void refetch(),
  });
  if (isError) return <button onClick={() => void refetch()}>{t('web.loadError')}</button>;
  if (!data?.employees.some(e => e.agentId === agentId && e.tenantId === tenantId)) return null;
  return <div className="agent-activity-card mb-2">
    <label className="flex gap-2 items-center text-[13px]">
      <Globe2 size={16}/>{t('defaults.permission')}
      <input className="ml-auto" type="checkbox" role="switch" checked={!data.denied.includes(agentId)}
        disabled={isFetching || update.isPending} onChange={e => update.mutate(e.target.checked)}/>
    </label>
    {update.isError && <button role="alert" onClick={() => void refetch()}>{t('web.saveError')}</button>}
  </div>;
}
