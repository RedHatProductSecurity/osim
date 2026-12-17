import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';

import FlawComments from '@/components/FlawComments/FlawComments.vue';

import { type ZodFlawCommentType } from '@/types/zodFlaw';
import { searchJiraUsers } from '@/services/JiraService';
import { mountWithConfig } from '@/__tests__/helpers';

vi.mock('@/services/JiraService', () => ({
  searchJiraUsers: vi.fn(() => Promise.resolve([])),
  jiraTaskUrl: vi.fn((taskKey: string) => `http://jira-backend/browse/${taskKey}`),
  jiraUserUrl: vi.fn(),
  getJiraUser: vi.fn(() => Promise.resolve(null)),
}));

function mountComments(overrides: Record<string, unknown> = {}) {
  return mountWithConfig(FlawComments, {
    props: {
      internalComments: [] as ZodFlawCommentType[],
      internalCommentsAvailable: true,
      isLoadingInternalComments: false,
      taskKey: 'sampleKey',
      isSaving: false,
      ...overrides,
    },
  });
}

describe('flawComments', () => {
  let subject: any;

  beforeEach(() => {
    vi.useFakeTimers();
    subject = mountComments();
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.useRealTimers();
  });

  it('shows an add internal comment button that opens the form', async () => {
    const addCommentButton = subject.findAll('button').find((b: any) => b.text() === 'Add Internal Comment');
    expect(addCommentButton).toBeTruthy();
    await addCommentButton!.trigger('click');
    const newCommentInput = subject.find('textarea');
    expect(newCommentInput.exists()).toBeTruthy();
  });

  it('shows message if no comments', () => {
    const commentElements = subject.findAll('ul.comments li');
    expect(commentElements.length).toBe(0);
    expect(subject.text()).toContain('No internal comments');
  });

  it('shows an alert when internal comments are not available', () => {
    subject = mountComments({ internalCommentsAvailable: false });
    expect(subject.find('.alert-danger').text()).toBe('Internal comments not available');

    const addCommentButton = subject.findAll('button').find((b: any) => b.text() === 'Add Internal Comment');
    expect(addCommentButton!.attributes('disabled')).toBeDefined();
  });

  it('shows Jira link button', async () => {
    subject = mountComments({
      internalComments: [
        { creator: 'noonerelevant', text: 'First internal comment', created_dt: '2023-09-20T16:50:50Z' },
      ] as ZodFlawCommentType[],
    });
    await flushPromises();
    const jiraLinkBtn = subject.findAll('a')[0];
    expect(jiraLinkBtn.text()).toBe('View in Jira');
  });

  it('correctly displays internal comments ordered by date', async () => {
    subject = mountComments({
      internalComments: [
        { creator: 'noonerelevant', text: 'First internal comment', created_dt: '2023-09-20T16:50:50Z' },
        { creator: 'onelessrelevant', text: 'Second internal comment', created_dt: '2021-07-29T16:50:50Z' },
      ] as ZodFlawCommentType[],
    });
    await flushPromises();
    const commentElements = subject.findAll('ul.comments li');
    expect(commentElements.length).toBe(2);
    // First internal comment checks
    const firstHeader = commentElements[0].findAll('div')[0];
    const firstBody = commentElements[0].findAll('p')[0];
    expect(firstHeader.text()).toBe('noonerelevant - 2023-09-20 04:50 PM UTC');
    expect(firstBody.text()).toBe('First internal comment');
    // Second internal comment checks
    const secondHeader = commentElements[1].findAll('div')[0];
    const secondBody = commentElements[1].findAll('p')[0];
    expect(secondHeader.text()).toBe('onelessrelevant - 2021-07-29 04:50 PM UTC');
    expect(secondBody.text()).toBe('Second internal comment');
  });

  it('should call `searchJiraUsers` on internal comments', async () => {
    vi.mocked(searchJiraUsers, { partial: true }).mockResolvedValueOnce({
      data: [{ accountId: 'test-id', displayName: 'Test User' }],
    });

    const addCommentButton = subject.findAll('button').find((b: any) => b.text() === 'Add Internal Comment');
    await addCommentButton!.trigger('click');

    const newCommentInput = subject.find('textarea');
    await newCommentInput.setValue('test @user');

    vi.runAllTimers();
    await flushPromises();

    expect(searchJiraUsers).toHaveBeenCalledWith('user', 'sampleKey');
  });
});
