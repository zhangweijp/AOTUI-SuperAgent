import type common from './locales/zh-CN/common.json';
import type nav from './locales/zh-CN/nav.json';
import type launcher from './locales/zh-CN/launcher.json';
import type chief from './locales/zh-CN/chief.json';
import type tasks from './locales/zh-CN/tasks.json';
import type conversations from './locales/zh-CN/conversations.json';
import type organization from './locales/zh-CN/organization.json';
import type governance from './locales/zh-CN/governance.json';
import type settings from './locales/zh-CN/settings.json';
import type status from './locales/zh-CN/status.json';
import type wardrobe from './locales/zh-CN/wardrobe.json';
import type errors from './locales/zh-CN/errors.json';

export type I18nResources = {
  common: typeof common;
  nav: typeof nav;
  launcher: typeof launcher;
  chief: typeof chief;
  tasks: typeof tasks;
  conversations: typeof conversations;
  organization: typeof organization;
  governance: typeof governance;
  settings: typeof settings;
  status: typeof status;
  wardrobe: typeof wardrobe;
  errors: typeof errors;
};

export type I18nNamespace = keyof I18nResources;

export type I18nParams = Record<string, string | number | boolean | null | undefined>;

type StripPluralSuffix<K extends string> = K extends `${infer Base}_zero`
  ? Base
  : K extends `${infer Base}_one`
    ? Base
    : K extends `${infer Base}_other`
      ? Base
      : K;

export type NestedKeyOf<T> = T extends Record<string, unknown>
  ? {
      [K in keyof T & string]: T[K] extends Record<string, unknown>
        ? `${K}.${NestedKeyOf<T[K]>}`
        : K | StripPluralSuffix<K>;
    }[keyof T & string]
  : never;

export type NamespaceKey<NS extends I18nNamespace> = [NestedKeyOf<I18nResources[NS]>] extends [never]
  ? string
  : NestedKeyOf<I18nResources[NS]>;

export type QualifiedI18nKey = {
  [NS in I18nNamespace]: `${NS}:${NamespaceKey<NS>}`;
}[I18nNamespace];
