/* eslint-disable no-empty-pattern */
import { test } from 'vitest';
import * as sampleFlawFull from '@test-fixtures/sampleFlawFull.json';
import * as sampleFlawEmpty from '@test-fixtures/sampleFlawEmpty.json';

import type { ZodFlawType } from '@/types';

let flaw: null | ZodFlawType = null;
export const osimEmptyFlawTest = test.extend<{ flaw: ZodFlawType }>({
  flaw: async ({}, use) => {
    flaw = structuredClone(sampleFlawEmpty) as ZodFlawType;
    await use(flaw);
    flaw = null;
  },
});

export const osimFullFlawTest = test.extend<{ flaw: ZodFlawType }>({
  flaw: async ({}, use) => {
    flaw = structuredClone(sampleFlawFull) as ZodFlawType;
    await use(flaw);
    flaw = null;
  },
});
