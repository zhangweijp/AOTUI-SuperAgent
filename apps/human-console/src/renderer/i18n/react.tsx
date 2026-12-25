import React, { useCallback, useSyncExternalStore } from 'react';
import {
  getActiveLocale,
  getLocaleSnapshot,
  i18n,
  subscribeLocale,
  tNs,
  type I18nNamespace,
  type I18nParams,
  type NamespaceKey,
} from './index';

export function useTranslation<NS extends I18nNamespace = 'common'>(ns: NS = 'common' as NS) {
  useSyncExternalStore(subscribeLocale, getLocaleSnapshot, getLocaleSnapshot);
  const locale = getActiveLocale();
  const t = useCallback(
    (key: NamespaceKey<NS> | (string & {}), params?: I18nParams): string =>
      tNs(ns, key, params, locale),
    [ns, locale],
  );
  return { t, locale, i18n };
}

function renderTaggedString(
  template: string,
  components: Record<string, React.ReactElement>,
): React.ReactNode {
  const tokenRegex = /<([a-zA-Z0-9_]+)\s*\/>|<([a-zA-Z0-9_]+)>([\s\S]*?)<\/\2>/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyCounter = 0;

  while ((match = tokenRegex.exec(template)) !== null) {
    if (match.index > lastIndex) {
      parts.push(template.slice(lastIndex, match.index));
    }
    const selfClosingTag = match[1];
    const pairedTag = match[2];
    const innerText = match[3];
    const tag = selfClosingTag ?? pairedTag;
    const comp = components[tag];
    if (comp) {
      const rendered = pairedTag
        ? React.cloneElement(comp, { key: keyCounter++ }, renderTaggedString(innerText, components))
        : React.cloneElement(comp, { key: keyCounter++ });
      parts.push(rendered);
    } else {
      parts.push(pairedTag ? renderTaggedString(innerText, components) : match[0]);
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < template.length) {
    parts.push(template.slice(lastIndex));
  }
  return parts.length === 1 ? parts[0] : parts;
}

export function Trans<NS extends I18nNamespace = 'common'>({
  ns = 'common' as NS,
  i18nKey,
  values,
  components,
}: {
  ns?: NS;
  i18nKey: NamespaceKey<NS> | (string & {});
  values?: I18nParams;
  components?: Record<string, React.ReactElement>;
}): React.ReactElement {
  useSyncExternalStore(subscribeLocale, getLocaleSnapshot, getLocaleSnapshot);
  const template = tNs(ns, i18nKey, values, getActiveLocale());
  return <>{components ? renderTaggedString(template, components) : template}</>;
}
