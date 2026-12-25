import { defaultFor, roleModels, rememberBinding } from '../../stores/role-models';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Cpu, LoaderCircle, X } from 'lucide-react';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import type { ModelProfileSummary, ReasoningEffort } from '../../contracts/api';
import { useTranslation } from '../../i18n/react';
import { formatApiError } from '../../i18n/errors';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import './ComposerModel.css';

type Pane = 'root' | 'models' | 'effort';
type Row = { name:string; group?:string; detail?:string; selected?:boolean; action:()=>void };
const labels: Record<ReasoningEffort,string> = {
  default:'Default', off:'Off', minimal:'Minimal', low:'Low', medium:'Medium', high:'High', xhigh:'Xhigh', max:'Max',
};

function score(text:string, query:string) {
  const value=text.toLowerCase();
  if (value.startsWith(query)) return 0;
  let cursor=0;
  for (const char of query) {
    const pos=value.indexOf(char,cursor);
    if (pos<0) return Infinity;
    cursor=pos+1;
  }
  return cursor;
}

export function ComposerModel({tenantId,employeeId,current,fallback,configure,variant='compact',paused=false,modelCutoverPending=false,onOpenOrganization}:{
  tenantId:string; employeeId?:string; current?:ModelProfileSummary|null; fallback?:string; configure:()=>void;
  variant?:'compact'|'full'; paused?:boolean; modelCutoverPending?:boolean; onOpenOrganization?:()=>void;
}) {
  const { t } = useTranslation('chief');
  const {client,getTenantSignal}=useAppRuntime();
  const cache=useQueryClient();
  const enabled=!!client?.requestModelSwitch && !!employeeId;
  const inspector=useQuery({
    queryKey:tenantQueryKey(tenantId,'organization','employee',employeeId), enabled,
    queryFn:({signal})=>client!.getEmployeeInspector(tenantId,employeeId!,{signal}),
  });
  const bootstrap=useQuery({queryKey:['system','bootstrap-status'],enabled,
    queryFn:()=>client!.getBootstrapStatus()});
  const employee=inspector.data?.profile;
  const state=employee?.modelSwitch;
  const pending=state?.status==='pending';
  const profiles=(bootstrap.data?.modelProfiles??[]).filter(p=>p.status==='valid' && p.configurationRevision);
  const company = bootstrap.data?.companies.find(c => c.tenantId === tenantId);
  const inherited = company && employee ? defaultFor(roleModels(company, bootstrap.data?.launcherSummaries?.[tenantId]), employee.role) : null;
  const inheritedProfile = profiles.find(p => p.profileId === inherited);
  const source=employee?.modelProfile??current;
  const target=pending?profiles.find(p=>p.profileId===state.targetProfileId):undefined;
  const profile=target??source;
  const selected=target?state?.targetEffort:state?.currentEffort;
  const effort=selected && selected!=='default'?selected:profile?.defaultEffort??'default';
  const hideOff=profile?.providerId==='deepseek-official' && profile.defaultEffort!=='off';
  const levels=(profile?.reasoningLevels??[]).filter(id=>id!=='off'||!hideOff);
  const display=profile?.modelName??profile?.modelId;
  const [pane,setPane]=useState<Pane>();
  const [query,setQuery]=useState('');
  const [index,setIndex]=useState(0);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const sending=useRef(false);
  const trigger=useRef<HTMLButtonElement>(null);
  const popup=useRef<HTMLDivElement>(null);
  const search=useRef<HTMLInputElement>(null);
  const searchable=pane==='models' && profiles.length>4;
  const blocked=state?.status==='blocked';
  const close=()=>{setPane(undefined);trigger.current?.focus()};
  function open(next:Pane) {
    setQuery('');setError('');setPane(next);
    setIndex(next==='root' && pane==='effort'?1:0);
  }
  function back() {
    if(pane==='root') close(); else open('root');
  }
  async function select(p:ModelProfileSummary,level?:ReasoningEffort, mode: 'manual' | 'default' | 'effort' = 'manual') {
    if (sending.current || !state || !client?.requestModelSwitch || !employeeId || !p.configurationRevision) return;
    const signal=getTenantSignal();
    if(signal.aborted) return;
    sending.current=true;trigger.current?.focus();setBusy(true);setError('');
    try {
      await client.requestModelSwitch(tenantId,employeeId,{
        operationKey:createOperationKey(),expectedControlRevision:state.controlRevision,
        expectedSwitchRevision:state.switchRevision,currentProfileId:state.currentProfileId,
        currentProfileRevision:state.currentProfileRevision,modelProfileId:p.profileId,
        expectedProfileRevision:p.configurationRevision,reasoningEffort:level,
      },{signal});
      if(mode !== 'effort') rememberBinding(tenantId, employeeId, {
        profileId:p.profileId, revision:state.switchRevision+1, manual:mode === 'manual',
      });
      if(!signal.aborted) close();
    } catch(e) {
      if(!signal.aborted) setError(e instanceof ApiClientError && e.status<500 ? formatApiError(e) : t('model.unconfirmed'));
    } finally {
      if(!signal.aborted) {
        await Promise.all([cache.invalidateQueries({queryKey:tenantQueryKey(tenantId,'organization')}),
          cache.invalidateQueries({queryKey:['system','bootstrap-status']})]);
        sending.current=false;setBusy(false);
      }
    }
  }

  const rows:Row[]=[];
  if(pane==='models') {
    const term=query.trim().toLowerCase();
    if(!term && inheritedProfile)
      rows.push({name:t('model.inherit'),detail:inheritedProfile.modelName ?? inheritedProfile.modelId,
        action:()=>void select(inheritedProfile, inheritedProfile.defaultEffort, 'default')});
    if(!term && (pending || blocked) && source)
      rows.push({name:t('model.keepCurrent'),detail:source.modelName??source.modelId,action:()=>void select(source)});
    const groups=new Map<string,ModelProfileSummary[]>();
    for(const p of profiles) {
      if(!term && (pending || blocked) && source?.profileId===p.profileId) continue;
      if(!groups.has(p.providerId)) groups.set(p.providerId,[]);
      groups.get(p.providerId)!.push(p);
    }
    for (const [provider,items] of groups) {
      const group=bootstrap.data?.modelProviders?.find(p=>p.routes.some(r=>r.id===provider))?.name??provider;
      const matches=items.map(p=>({p,rank:Math.min(score(p.modelId,term),score(p.modelName??p.modelId,term),score(p.label,term))}))
        .filter(m=>Number.isFinite(m.rank)).sort((a,b)=>a.rank-b.rank);
      for (const {p} of matches) rows.push({name:p.modelName??p.modelId,group,selected:p.profileId===profile?.profileId,
        action:()=>{
          if(p.profileId===profile?.profileId&&!blocked && state && employeeId) {
            try {
              rememberBinding(tenantId, employeeId, { profileId:p.profileId, revision:state.switchRevision, manual:true });
              close();
            } catch { setError(t('model.preferenceError')); }
          } else void select(p,p.profileId===source?.profileId?undefined:p.defaultEffort);
        }});
    }
  } else if(pane==='effort' && profile) {
    for(const level of profile.defaultEffort?levels:['default' as const,...levels]) rows.push({name:labels[level],selected:effort===level,
      action:()=>level===effort?close():void select(profile,level,'effort')});
  } else {
    rows.push({name:t('model.model'),detail:display??t('model.selectModel'),action:()=>open('models')});
    if(levels.length) rows.push({name:t('model.effort'),detail:labels[effort],action:()=>open('effort')});
  }

  useLayoutEffect(()=>{
    if(!pane) return;
    function place(){
      if(!popup.current || !trigger.current) return;
      const box=trigger.current.getBoundingClientRect();
      const width=Math.min(window.innerWidth-24,pane==='models'?340:268);
      Object.assign(popup.current.style,{width:width+'px',left:Math.max(12,Math.min(box.right-width,window.innerWidth-width-12))+'px',
        ...(box.top < 360 && window.innerHeight-box.bottom > box.top
          ? { top:box.bottom+8+'px',bottom:'auto',maxHeight:Math.min(370,window.innerHeight-box.bottom-20)+'px' }
          : { top:'auto',bottom:window.innerHeight-box.top+8+'px',maxHeight:Math.min(370,box.top-20)+'px' })});
    }
    place();
    const outside=(e:Event)=>{
      if(!popup.current?.contains(e.target as Node)&&!trigger.current?.contains(e.target as Node))setPane(undefined);
    };
    document.addEventListener('pointerdown',outside,true);
    window.addEventListener('resize',place);
    if(pane!=='root') setIndex(Math.max(0,rows.findIndex(r=>r.selected)));
    return ()=>{document.removeEventListener('pointerdown',outside,true);window.removeEventListener('resize',place)};
  },[pane]);
  useLayoutEffect(()=>{
    if(!pane || busy) return;
    const item=popup.current?.querySelector<HTMLButtonElement>('[data-active=true]');
    (search.current??item)?.focus({preventScroll:true});
    item?.scrollIntoView({block:'nearest'});
  },[pane,index,query,busy,!!state]);
  useEffect(()=>{if(!enabled) setPane(undefined)},[enabled]);

  const providerName =
    bootstrap.data?.modelProviders?.find(p => p.routes.some(r => r.id === profile?.providerId))?.name ??
    (profile?.providerId === 'compatible' ? t('model.custom') : profile?.providerId);
  const modelIdText = profile?.modelId ?? fallback ?? (variant === 'full' ? t('model.unconfigured') : t('model.selectModel'));
  const Icon=busy?LoaderCircle:pane?ChevronUp:ChevronDown;
  const pausedUnavailable = paused && !state;
  const cutoverUnavailable = modelCutoverPending && !state;
  const unavailableHint = cutoverUnavailable
    ? t('model.cutoverHint')
    : pausedUnavailable
      ? t(onOpenOrganization ? 'model.pausedHintWithOrg' : 'model.pausedHint')
      : inspector.isFetching
        ? t('model.loading')
        : t('model.unavailable');
  return <>
    <button ref={trigger} type="button" aria-expanded={!!pane} aria-haspopup="dialog"
      aria-label={variant === 'full' ? t('model.switchAria', { name: `${providerName ? `${providerName} · ` : ''}${modelIdText}` }) : undefined}
      className={variant==='full' ? 'composer-choice composer-choice-full' : 'composer-choice'}
      title={[modelIdText,blocked?state.reason:cutoverUnavailable?t('model.cutoverTitle'):pausedUnavailable?t('model.pausedTitle'):pending?t('model.nextTurn'):t('model.chooseTitle')].filter(Boolean).join(' · ')}
      onKeyDown={e=>{
        if(e.key==='Escape')close();
        if(e.key==='ArrowDown' && enabled && !busy){e.preventDefault();open('root')}
      }}
      onClick={()=>{if(busy)return;if(pane)close();else if(!enabled)configure();else open('root')}}>
      {variant === 'full' ? (
        <>
          <Cpu className="choice-full-icon" size={18} strokeWidth={1.7} aria-hidden="true" />
          <span className="choice-full-body">
            <span className="choice-full-provider">
              <span className="truncate">{providerName ?? t('model.model')}</span>
              {(pending || blocked) && (
                <span className="shrink-0">{blocked ? t('model.blockedShort') : t('model.nextTurnShort')}</span>
              )}
            </span>
            <span className="choice-full-model truncate">{modelIdText}</span>
          </span>
          <Icon size={14} className={busy ? 'animate-spin shrink-0' : 'shrink-0'} />
        </>
      ) : (
        <>
          <span className="truncate">{modelIdText}</span>
          {(pending || blocked) && <span className="shrink-0">{blocked ? t('model.blockedShort') : t('model.nextTurnShort')}</span>}
          <Icon size={13} className={busy ? 'animate-spin shrink-0' : 'shrink-0'} />
        </>
      )}
    </button>
    {pane && createPortal(<div className="composer-options" ref={popup} role="dialog" aria-label={t('model.dialogLabel')} aria-busy={busy}
      onKeyDown={e=>{
        e.stopPropagation();
        if(e.nativeEvent.isComposing)return;
        if(e.key==='Escape'||(e.key==='Tab'&&e.shiftKey)){e.preventDefault();back();return}
        if(!rows.length||busy||!state||inspector.isError||bootstrap.isError)return;
        if(['ArrowDown','ArrowUp'].includes(e.key)){
          e.preventDefault();setIndex((index+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length);
        }else if(e.key==='Enter'||e.key==='Tab'){e.preventDefault();rows[index]?.action()}
      }}>
      {pane!=='root' && <div className="choice-header">
        <button type="button" aria-label={t('model.back')} onClick={back}><ChevronLeft size={15}/></button>
        {searchable?<input ref={search} value={query} aria-label={t('model.searchLabel')} placeholder={t('model.searchPlaceholder')}
          onChange={e=>{setQuery(e.target.value);setIndex(0)}}/>:pane==='models'?t('model.model'):t('model.effort')}
        {query&&<button type="button" aria-label={t('model.clearSearch')} onClick={()=>{setQuery('');setIndex(0);search.current?.focus()}}><X size={14}/></button>}
      </div>}
      {error&&<p role="alert">{error}</p>}
      {blocked&&<p role="alert">{state.reason??t('model.blockedFallback')}</p>}
      {pending&&<p role="status">{t('model.pendingBanner', { name: source?.modelName??source?.modelId??'' })}</p>}
      {!state||inspector.isError||bootstrap.isError ? (
        <div className="space-y-1.5 px-2 py-1.5">
          <p role="status" className="!p-0">{unavailableHint}</p>
          {(pausedUnavailable || cutoverUnavailable) && onOpenOrganization && (
            <button type="button" className="choice-row" onClick={() => { close(); onOpenOrganization(); }}>
              <span>{t('model.openTeamProfile')}</span>
              <ChevronRight size={14} />
            </button>
          )}
        </div>
      ) :
        rows.map((row,i)=><div key={i}>
          {row.group && row.group!==rows[i-1]?.group && <div className="choice-group">{row.group}</div>}
          <button type="button" className="choice-row" data-active={index===i} aria-pressed={row.selected} disabled={busy}
            title={[row.name,row.detail].filter(Boolean).join(' · ')}
            onMouseMove={()=>setIndex(i)} onClick={row.action}>
            <span className="truncate">{row.name}</span>
            {row.detail&&<span className="choice-detail">{row.detail}</span>}
            {pane==='root'?<ChevronRight size={14}/>:row.selected?<Check size={14}/>:null}
          </button>
        </div>)}
      {!rows.length&&<p role="status">{t(query ? 'model.noMatch' : 'model.noModels')}</p>}
      {pane==='models'&&!profiles.length&&<button className="choice-row" type="button" onClick={()=>{close();configure()}}>{t('model.configure')}</button>}
    </div>,document.body)}
  </>;
}
