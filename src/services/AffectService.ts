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

// OSIDB caps list requests at MAX_PAGE_SIZE = 500, asking for more results
// is silently truncated, so this is the largest page we can get.
const AFFECT_PAGE_SIZE = 500;
// How many remaining pages to fetch simultaneously once the count is known.
const AFFECT_PAGE_CONCURRENCY = 4;

export async function getAffects(cveOrUuid: string, onFetchedCallback?: AffectFetchCallback):
Promise<AffectsResponse> {
  // Feature flag `affectParallelPagination`: fetch the largest allowed page
  // in parallel batches instead of chasing the `next` URL page by page.
  if (osimRuntime.value.flags?.affectParallelPagination) {
    return getAffectsInBatches(cveOrUuid, onFetchedCallback);
  }
  return getAffectsSequentially(cveOrUuid, onFetchedCallback);
}

async function getAffectsInBatches(cveOrUuid: string, onFetchedCallback?: AffectFetchCallback):
Promise<AffectsResponse> {
  const fetchPage = (offset: number) => osidbFetch({
    method: 'get',
    url: '/osidb/api/v2/affects',
    params: {
      ...affectListParams(cveOrUuid),
      limit: AFFECT_PAGE_SIZE,
      offset,
    },
  });

  // First request to get the first page and the total count
  const firstResponse = await fetchPage(0);
  const totalCount = firstResponse.data.count;
  const allAffects = [...firstResponse.data.results];

  if (onFetchedCallback) {
    onFetchedCallback(allAffects.length, totalCount);
  }

  // Fetch the remaining pages in parallel batches. Affects are deterministically
  // ordered server-side (created_dt, uuid), so offset-based pagination is stable.
  const offsets: number[] = [];
  for (let offset = AFFECT_PAGE_SIZE; offset < totalCount; offset += AFFECT_PAGE_SIZE) {
    offsets.push(offset);
  }

  for (let i = 0; i < offsets.length; i += AFFECT_PAGE_CONCURRENCY) {
    const batch = await Promise.all(
      offsets.slice(i, i + AFFECT_PAGE_CONCURRENCY).map(fetchPage),
    );

    for (const response of batch) {
      allAffects.push(...response.data.results);
    }

    if (onFetchedCallback) {
      onFetchedCallback(allAffects.length, totalCount);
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

async function getAffectsSequentially(cveOrUuid: string, onFetchedCallback?: AffectFetchCallback):
Promise<AffectsResponse> {
  const pageSize = 100;

  // First request to get up to 100 affects and the total count
  const firstResponse = await osidbFetch({
    method: 'get',
    url: '/osidb/api/v2/affects',
    params: {
      ...affectListParams(cveOrUuid),
      limit: pageSize,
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
