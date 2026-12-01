import { toRaw, isRef, isReactive, isProxy, ref, unref, type Ref, type UnwrapRef } from 'vue';

import { DateTime } from 'luxon';
import * as R from 'ramda';
import { watchOnce } from '@vueuse/core';

import { IssuerEnum } from '@/generated-client';
import { CVSS_V3 } from '@/constants';
import type { ZodAffectType, ZodAffectCVSSType, ZodFlawCommentType, DeepMapValues, CvssEntity } from '@/types';

export function unwrap(value: any): any {
  const unwrapped = toRaw(unref(value));
  return isUnwrappable(unwrapped) ? unwrap(unwrapped) : unwrapped;
}

function isUnwrappable(value: any) {
  return isRef(value) || isReactive(value) || isProxy(value);
}

export function deepCopyFromRaw<T extends Record<string, any>>(sourceObj: T): T {
  const objectIterator = (input: any): any => {
    if (isUnwrappable(input)) {
      return objectIterator(unwrap(input));
    }

    if (Array.isArray(input)) {
      return input.map(item => objectIterator(item));
    }

    if (input !== null && typeof input === 'object') {
      return Object.keys(input).reduce((acc, key) => {
        acc[key as keyof typeof acc] = objectIterator(input[key]);
        return acc;
      }, {} as T);
    }
    return input;
  };

  return objectIterator(sourceObj);
}

type DeepMappable = any[] | Record<string, any>;

export const isNonEmptyArray = (value: any) => R.is(Array, value) && value.length > 0;
export const isNonArrayObject = (value: any) => R.is(Object, value) && !R.is(Array, value);
export const isDeepMappable = (value: DeepMappable) => isNonEmptyArray(value) || isNonArrayObject(value);

type deepMapOverload = {
  <T extends object, K>(transform: (arg: any) => K, object: T): DeepMapValues<T, K>;
  <T, K>(transform: (arg: any) => K, object: T[]): K[];
};
export const deepMap: deepMapOverload = (transform: (arg: any) => any, object: DeepMappable): any =>
  R.map(
    (val: any) => isDeepMappable(val)
      ? deepMap(transform, val)
      : transform(val)
    , object,
  );

export const cveRegex = /^CVE-(?:1999|2\d{3})-(?!0{4})(?:0\d{3}|[1-9]\d{3,})$/i;

export const isCveValid = (cve: string) => cveRegex.test(cve);

export const normalizeCveId = (cve: string) => cve.toUpperCase();

export const UUID4Regex = /^[0-9A-F]{8}-[0-9A-F]{4}-[4][0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/i;
export const isUUID4Valid = (uuid: string) => UUID4Regex.test(uuid);

export const uniques = <T>(array: T[]) => Array.from(new Set(array));

export function formatDate(date: Date | string, includeTime: boolean): string {
  const format = includeTime ? 'yyyy-MM-dd T ZZZZ' : 'yyyy-MM-dd';
  const jsDate = new Date(date); // Handles strings in ISO/component format, and Date object
  return DateTime.fromJSDate(jsDate, { zone: 'utc' }).toFormat(format);
}

export function formatDateWithTimezone(value: string, withSeconds = false): string {
  const format = withSeconds ? 'yyyy-MM-dd HH:mm:ss ZZZZ' : 'yyyy-MM-dd HH:mm ZZZZ';
  return DateTime.fromISO(value, { setZone: true })
    .toFormat(format);
}

export function getSpecficCvssScore(scores: any[], issuer: string, version: string) {
  return scores.find(
    score => score.issuer === issuer && score.cvss_version === version,
  );
}

export function isCVSS3issuedByRH(score: ZodAffectCVSSType) {
  return score?.issuer === IssuerEnum.Rh && score?.cvss_version === CVSS_V3;
}

export function affectRhCvss3(affect: CvssEntity) {
  return affect.cvss_scores.find(isCVSS3issuedByRH);
}

export function capitalize(string: string) {
  return string.charAt(0).toUpperCase() + string.slice(1);
}

/** Escapes text for safe v-html rendering, preserving line breaks. */
export function escapeHtmlText(text: string): string {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;')
    .replace(/\n/g, '<br>');
}

type WithModuleComponent = {
  ps_component: string;
  ps_module: string;
  uuid?: null | string;
};

export function matchModuleComponent(first: WithModuleComponent, second: WithModuleComponent) {
  return (first.ps_component === second.ps_component && first.ps_module === second.ps_module);
}

export function affectUUID(affect: ZodAffectType): string {
  const _affect = unref(affect);
  const uuidField = '_uuid' in _affect ? '_uuid' : 'uuid';
  return _affect[uuidField]!;
}

export function doAffectsMatch(first: ZodAffectType, second: ZodAffectType) {
  const doUuidsMatch = affectUUID(first) && affectUUID(second) && (affectUUID(first) === affectUUID(second));
  return doUuidsMatch || matchModuleComponent(first, second);
}

export function isAffectIn(affect: ZodAffectType, affects: ZodAffectType[]) {
  return Boolean(affects.find(affectToMatch => doAffectsMatch(affect, affectToMatch)));
}

export function matcherForAffect(affect: ZodAffectType) {
  return (affectToMatch: ZodAffectType) => doAffectsMatch(affect, affectToMatch);
}

export function watchedRef<T>(): [Ref<T | undefined>, Ref<boolean>];
export function watchedRef<T>(initialValue: T): [Ref<T>, Ref<boolean>];
export function watchedRef<T>(initialValue?: T): [Ref<(T | undefined) | (undefined | UnwrapRef<T>)>, Ref<boolean>] {
  const refValue = ref(initialValue);
  const hasChanged = ref(false);

  watchOnce(refValue, () => hasChanged.value = true);

  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore - TODO: this throws an error on `yarn type-check` but IDE is happy with it
  return [refValue, hasChanged] as const;
}

// Note that Array .sort function will modify input array
export function orderCommentsByDate<T extends ZodFlawCommentType>(comments: T[]): T[] {
  return comments.sort((a, b) => {
    const dateA = DateTime.fromISO(a.created_dt ?? '');
    const dateB = DateTime.fromISO(b.created_dt ?? '');
    if (dateA < dateB) {
      return 1;
    }
    if (dateA > dateB) {
      return -1;
    }
    return 0;
  });
}

export function serializeWithExclude<T extends object>(object: T, excludeKeys: Array<keyof T>): string {
  return JSON.stringify(object, (key, value) => {
    if (excludeKeys.includes(key as keyof T)) {
      return undefined; // Exclude the key from serialization
    }
    return value;
  });
}

export function regexCVSS(keys: string[]) {
  return keys.map(key => new RegExp(`(?<=^|\\/)${key}:(?<${key}>[^/]+)`));
}

export function jsonEquals(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Merge two object arrays by the specific key.
 * Elements in left are overridden by elements in right.
 * Order of elements is kept.
*/
export function mergeBy<T extends object>(left: T[], right: T[], key: keyof T) {
  const rightKeyMap = new Map(right.map(rightElement => [rightElement[key], rightElement]));
  const leftKeys = new Set(left.map(leftElement => leftElement[key]));

  const merged = left.map(leftElement => rightKeyMap.get(leftElement[key]) ?? leftElement);
  const newElements = right.filter(rightElement => !leftKeys.has(rightElement[key]));

  return [
    ...merged,
    ...newElements,
  ];
}
