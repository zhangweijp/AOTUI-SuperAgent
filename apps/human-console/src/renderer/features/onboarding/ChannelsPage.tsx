import { useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CircleAlert, Send, Hash, ChevronRight, ChevronLeft, MessagesSquare } from 'lucide-react';
import { useAppRuntime } from '../../context/AppRuntimeContext';
import type { ChannelChange, ChannelStatus, MessagePlatform } from '../../contracts/api';
import { Trans, useTranslation } from '../../i18n/react';
import { formatLocalTime } from '../../i18n/format';
import { formatApiError } from '../../i18n/errors';
import { ApiClientError } from '../../services/local-api-client';
import './channels.css';

const platforms = ['feishu', 'slack', 'telegram'] as const;
const fields = {
  feishu: [['appId', 'App ID'], ['secret', 'App Secret']],
  slack: [['appToken', 'App Token'], ['botToken', 'Bot Token']],
  telegram: [['botToken', 'Bot Token']],
} as const;
const key = (tenant: string, platform: MessagePlatform) => ['tenant', tenant, 'channels', platform];

export function ChannelsPage({ tenantId, name }: { tenantId: string; name: string }) {
  const { t } = useTranslation('settings');
  const [selected, select] = useState<number | null>(null);
  const { client } = useAppRuntime();
  const queries = useQueries({
    queries: platforms.map(platform => ({
      queryKey: key(tenantId, platform),
      retry: false,
      refetchInterval: 2000,
      staleTime: 0,
      queryFn: async () => {
        if (!client?.getChannel) throw Error();
        return client.getChannel(tenantId, platform);
      },
    })),
  });
  const q = selected == null ? null : queries[selected];
  const platform = selected == null ? null : platforms[selected];
  return (
    <div className="channel-settings">
      {platform && <button type="button" className="flex items-center gap-1 mb-3" onClick={() => select(null)}>
        <ChevronLeft size={15}/>{t('channels.title')}
      </button>}
      <h2>{platform ? t('channels.names.' + platform) : t('channels.title')}</h2>
      <p>{t('channels.subtitle', { name })}</p>
      <p>{t('channels.note')}</p>
      {!platform && <div className="channel-list" role="group" aria-label={t('channels.selectLabel')}>
        {platforms.map((id, i) => {
          const { data: s, isError } = queries[i];
          const Icon = [MessagesSquare, Hash, Send][i];
          const label = t(`channels.names.${id}`);
          const statusText = isError
            ? t('channels.status.readError')
            : !s
              ? t('channels.status.loading')
              : s.uncertain
                ? t('channels.status.uncertain')
                : s.failed
                  ? t('channels.status.failed')
                  : s.connection === 'online'
                    ? t(s.bound ? 'channels.status.bound' : 'channels.status.unlinked')
                    : t(`channels.connection.${s.connection}`);
          return (
            <button key={id} type="button" onClick={() => select(i)}>
              <span className="channel-glyph"><Icon size={18}/></span>
              {label}<small data-online={!isError && !s?.uncertain && !s?.failed && s?.connection === 'online' && s.bound}>{statusText}</small>
              <ChevronRight size={16}/>
            </button>
          );
        })}
      </div>}
      {q && platform && (q.isError ? <button onClick={() => void q.refetch()}>{t('channels.loadError')}</button> :
        !q.data ? <p>{t('channels.loading')}</p> : <ChannelForm key={platform} tenantId={tenantId} platform={platform} s={q.data} />)}
    </div>
  );
}

function ChannelForm({ tenantId, platform, s }: { tenantId: string; platform: MessagePlatform; s: ChannelStatus }) {
  const { t, locale } = useTranslation('settings');
  const { client } = useAppRuntime();
  const cache = useQueryClient();
  const queryKey = key(tenantId, platform);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pair, setPair] = useState<{ code: string; expires?: number }>();
  const [confirm, setConfirm] = useState<'disable' | 'unbind'>();
  const rawName = t(`channels.names.${platform}`);
  const spacedName = locale === 'en-US' ? rawName : (platform === 'feishu' ? rawName : ` ${rawName} `);

  async function act(action: ChannelChange['action']) {
    if (busy || !client?.changeChannel) return;
    setBusy(true);
    setError('');
    setConfirm(undefined);
    try {
      await cache.cancelQueries({ queryKey });
      const { code, ...next } = await client.changeChannel(tenantId, platform, {
        action,
        revision: s.revision,
        ...(action === 'save' && values),
        ...(action === 'confirm' && { requestedAt: s.requestedAt }),
        ...((action === 'received' || action === 'retryUnknown') && { reviewKey: s.reviewKey }),
      });
      await cache.cancelQueries({ queryKey });
      cache.setQueryData(queryKey, next);
      setPair(code ? { code, expires: next.expires } : undefined);
      if (action === 'save') setValues({});
    } catch (e) {
      setError(e instanceof ApiClientError && e.status === 400 ? formatApiError(e) : t('channels.actionError'));
      void cache.invalidateQueries({ queryKey });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section>
        <header>
          <h2>{t('channels.connectHeading', { name: spacedName })}</h2>
          <span role="status" data-online={s.connection === 'online'}>{t(`channels.connection.${s.connection}`)}</span>
        </header>
        <ol>
          <li><Trans ns="settings" i18nKey={`channels.instructions.${platform}1`} components={{ code: <code /> }} /></li>
          <li><Trans ns="settings" i18nKey={`channels.instructions.${platform}2`} components={{ code: <code /> }} /></li>
          <li><Trans ns="settings" i18nKey={`channels.instructions.${platform}3`} components={{ code: <code /> }} /></li>
        </ol>
        <form onSubmit={e => { e.preventDefault(); void act('save'); }}>
          {fields[platform].map(([field, label]) => (
            <input
              className="apple-input"
              aria-label={label}
              key={field}
              type={field === 'appId' ? 'text' : 'password'}
              placeholder={label + (s.configured ? t('channels.savedSuffix') : '')}
              autoComplete={field === 'appId' ? 'off' : 'new-password'}
              value={values[field] ?? ''}
              onChange={e => setValues({ ...values, [field]: e.target.value.trim() })}
            />
          ))}
          <footer>
            <button className="primary" type="submit" disabled={busy || fields[platform].some(([field]) => !values[field])}>
              {t('channels.saveAndConnect')}
            </button>
            {s.configured && (
              <button type="button" disabled={busy} onClick={() => void act('reconnect')}>
                {t(s.enabled ? 'channels.reconnect' : 'channels.enableSaved')}
              </button>
            )}
            {s.enabled && (
              <button type="button" disabled={busy} onClick={() => setConfirm('disable')}>
                {t('channels.disable')}
              </button>
            )}
          </footer>
        </form>
        {['error', 'reconnecting'].includes(s.connection) && <p>{t(`channels.tips.${s.issue ?? 'connection'}`)}</p>}
        {error && <p role="alert"><CircleAlert size={15} />{error}</p>}
      </section>
      {s.enabled && (
        <section>
          <h2>{t(s.bound ? 'channels.boundHeading' : 'channels.bindHeading')}</h2>
          {s.bound ? (
            <>
              <p>{t('channels.boundDesc')}</p>
              <button disabled={busy} onClick={() => setConfirm('unbind')}>{t('channels.unbind')}</button>
            </>
          ) : s.requestedAt ? (
            <>
              <p>{t('channels.pairReceived', { time: formatLocalTime(s.requestedAt) })}</p>
              <button className="primary" disabled={busy} onClick={() => void act('confirm')}>{t('channels.confirmMe')}</button>
              <button disabled={busy} onClick={() => void act('pair')}>{t('channels.rejectAndRegenerate')}</button>
            </>
          ) : (
            <>
              <p>{t('channels.pairInstructions', { name: spacedName })}</p>
              {pair && s.expires === pair.expires && <strong>{pair.code}</strong>}
              <button className="primary" disabled={busy || s.connection !== 'online'} onClick={() => void act('pair')}>
                {t(s.expires ? 'channels.regenerate' : 'channels.generateCode')}
              </button>
            </>
          )}
        </section>
      )}
      {confirm && (
        <section>
          <h2>{t(confirm === 'disable' ? 'channels.confirmDisableTitle' : 'channels.confirmUnbindTitle')}</h2>
          <p>{t('channels.confirmWarning', { name: spacedName })}</p>
          <button disabled={busy} onClick={() => void act(confirm)}>
            {t(confirm === 'disable' ? 'channels.confirmDisable' : 'channels.confirmUnbind')}
          </button>
          <button onClick={() => setConfirm(undefined)}>{t('channels.cancel')}</button>
        </section>
      )}
      {s.uncertain && (
        <section>
          <p role="alert"><AlertTriangle size={15} />{t('channels.uncertainAlert', { name: spacedName })}</p>
          <button disabled={busy} onClick={() => void act('received')}>{t('channels.markReceived')}</button>
          <button disabled={busy} onClick={() => void act('retryUnknown')}>{t('channels.resend')}</button>
        </section>
      )}
      {s.failed && (
        <section>
          <p role="alert"><CircleAlert size={15} />{t('channels.failedAlert')}</p>
          <button disabled={busy} onClick={() => void act('retry')}>{t('channels.retryDelivery')}</button>
        </section>
      )}
    </>
  );
}
