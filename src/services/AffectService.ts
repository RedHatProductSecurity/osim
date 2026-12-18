import { createCatchHandler, createSuccessHandler } from '@/composables/service-helpers';

import { isCveValid } from '@/utils/helpers';
import { osidbFetch } from '@/services/OsidbAuthService';
import { osimRuntime } from '@/stores/osimRuntime';
import type { ZodAffectType, ZodAffectCVSSType } from '@/types/';

import { beforeFetch } from './FlawService';

// Affect fields OSIM actually consumes: the AffectsTable columns, the save
// flow, multi-flaw trackers, alerts and the zod schemas that gate saving.
// Everything else the API returns is dead weight, which matters a lot on
// "megaflaws" with 1000+ affects. Nested tracker fields are filtered with
// dot notation (e.g. `tracker.status`).
export const AFFECT_LIST_FIELDS = [
  'uuid',
  'flaw',
  'cve_id',
  'affectedness',
  'not_affected_justification',
  'resolution',
  'impact',
  'ps_update_stream',
  'ps_module',
  'ps_component',
  'purl',
  'subpackage_purls',
  'cvss_scores',
  'embargoed',
  'labels',
  'created_dt',
  'updated_dt',
  'alerts',
  'tracker.uuid',
  'tracker.type',
  'tracker.external_system_id',
  'tracker.status',
  'tracker.resolution',
  'tracker.ps_update_stream',
  'tracker.embargoed',
  'tracker.alerts',
  'tracker.created_dt',
  'tracker.updated_dt',
];

type AffectsResponse = { data: { results: ZodAffectType[] }; response: Response };
type AffectFetchCallback = (fetchedCount: number, totalCount: number) => void;

function affectListParams(cveOrUuid: string): Record<string, any> {
  const field = isCveValid(cveOrUuid) ? 'cve_id' : 'flaw__uuid';
  return {
    [field]: cveOrUuid,
    // Feature flag `affectIncludeFields`: limit the response to the
    // fields OSIM actually consumes (see AFFECT_LIST_FIELDS).
    ...(osimRuntime.value.flags?.affectIncludeFields && {
      include_fields: AFFECT_LIST_FIELDS.join(','),
    }),
  };
}

export async function getAffects(cveOrUuid: string, onFetchedCallback?: AffectFetchCallback):
Promise<AffectsResponse> {
  // First request to get up to 100 affects and the total count
  const firstResponse = await osidbFetch({
    method: 'get',
    url: '/osidb/api/v2/affects',
    params: {
      ...affectListParams(cveOrUuid),
      limit: 100,
    },
  });

  const allAffects = [...firstResponse.data.results];
  let nextUrl = firstResponse.data.next;

  if (onFetchedCallback) {
    onFetchedCallback(allAffects.length, firstResponse.data.count);
  }

  // Fetch remaining affects using the next URL
  while (nextUrl !== null) {
    // Extract the path and query parameters from the full URL
    const url = new URL(nextUrl);
    const relativePath = url.pathname + url.search;

    const response = await osidbFetch({
      method: 'get',
      url: relativePath,
    });

    allAffects.push(...response.data.results);
    nextUrl = response.data.next;

    if (onFetchedCallback) {
      onFetchedCallback(allAffects.length, firstResponse.data.count);
    }

    // Safety check to prevent infinite loops
    if (response.data.results.length === 0) {
      break;
    }
  }

  // Return response in the same format as the original
  return {
    data: {
      ...firstResponse.data,
      results: allAffects,
    },
    response: firstResponse.response,
  };
}

export async function putAffect(uuid: string, affectObject: any) {
  return osidbFetch({
    method: 'put',
    url: `/osidb/api/v1/affects/${uuid}`,
    data: affectObject,
  }, { beforeFetch });
}

export async function putAffectWithHandlers(uuid: string, affectObject: any) {
  return putAffect(uuid, affectObject)
    .then(createSuccessHandler({ title: 'Success!', body: 'Affect Updated.' }))
    .catch(createCatchHandler('Error updating Affect:'));
}

export async function putAffects(affectObjects: any[]) {
  return osidbFetch({
    method: 'put',
    url: '/osidb/api/v2/affects/bulk',
    data: affectObjects,
  })
    .catch(createCatchHandler('Error updating Affects:'));
}

type AffectPost = Omit<ZodAffectType, 'alerts' | 'cvss_scores' | 'trackers'>;
export async function postAffects(affectObjects: AffectPost[]) {
  return osidbFetch({
    method: 'post',
    url: '/osidb/api/v2/affects/bulk',
    data: affectObjects,
  })
    .catch(createCatchHandler('Error creating Affects:'));
}

export async function deleteAffects(affectUuids: string[]) {
  if (affectUuids.length === 0) {
    return;
  }
  return osidbFetch({
    method: 'delete',
    url: '/osidb/api/v2/affects/bulk',
    data: affectUuids,
  })
    .catch(createCatchHandler('Error deleting Affect:'));
}

// {
// "comment": "string",
// "cvss_version": "V2",
// "issuer": "RH",
// "vector": "string",
// "embargoed": true
//   "updated_dt": "2024-02-06T16:02:54.708Z"
// }
export async function putAffectCvssScore(
  affectId: string,
  cvssScoresId: string,
  cvssScoreObject: ZodAffectCVSSType,
) {
  const putObject: Record<string, any> = Object.assign({}, cvssScoreObject);
  delete putObject['uuid'];
  delete putObject['affect'];
  delete putObject['created_dt'];

  return osidbFetch({
    method: 'put',
    url: `/osidb/api/v2/affects/${affectId}/cvss-scores/${cvssScoresId}`,
    data: putObject,
  }, { beforeFetch })
    .then(response => response.data)
    .catch(createCatchHandler('Problem updating affect CVSS scores:'));
}

// {
// "comment": "string",
// "cvss_version": "V2",
// "issuer": "RH",
// "vector": "string",
// "embargoed": true
// }
export async function postAffectCvssScore(affectId: string, cvssScoreObject: ZodAffectCVSSType) {
  const postObject: Record<string, any> = Object.assign({}, cvssScoreObject);
  return osidbFetch({
    method: 'post',
    url: `/osidb/api/v2/affects/${affectId}/cvss-scores`,
    data: postObject,
  })
    .then(response => response.data)
    .catch(createCatchHandler('Problem updating affect CVSS scores:'));
}

export async function deleteAffectCvssScore(affectId: string, cvssScoresId: string) {
  return osidbFetch({
    method: 'delete',
    url: `/osidb/api/v2/affects/${affectId}/cvss-scores/${cvssScoresId}`,
  })
    .then(response => response.data)
    .catch(createCatchHandler('Problem deleting affect CVSS scores:'));
}
