import { mount } from '@vue/test-utils';

import { osimRuntime } from '@/stores/osimRuntime';
import type { ZodAffectType } from '@/types';

import ManifestLink from '../ManifestLink.vue';

const MANIFEST_URL = 'https://trust.example.com/manifests/rhel-9-x86_64';
const BOMQ_BASE = 'https://bomq.example.test';

function affect(overrides: Partial<ZodAffectType> = {}): ZodAffectType {
  return {
    uuid: 'c9a30a23-1c9e-4d3f-b1d9-53bfe5df7420',
    ...overrides,
  } as ZodAffectType;
}

const mountLink = (affectToRender: ZodAffectType) =>
  mount(ManifestLink, { props: { affect: affectToRender } });

describe('manifestLink', () => {
  beforeEach(() => {
    (osimRuntime as any).value.backends.bomq = BOMQ_BASE;
  });

  it('links to the manifest URL reported in assist_meta', () => {
    const wrapper = mountLink(affect({
      assist_meta: { manifest_evidence: { manifest_url: MANIFEST_URL } },
    }));

    const link = wrapper.find('a');
    expect(link.attributes('href')).toBe(MANIFEST_URL);
    expect(link.attributes('target')).toBe('_blank');
    expect(link.attributes('rel')).toBe('noopener noreferrer');
    expect(link.text()).toBe('Manifest');
    expect(link.find('i').classes()).toContain('bi-box-arrow-up-right');
    expect(link.attributes('title')).toBe(MANIFEST_URL);
  });

  it('resolves a relative manifest reference against the configured BOMQ backend', () => {
    const wrapper = mountLink(affect({
      assist_meta: { manifest_evidence: { manifest_url: 'manifests/rhel-9-x86_64' } },
    }));

    const link = wrapper.find('a');
    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toBe(`${BOMQ_BASE}/manifests/rhel-9-x86_64`);
  });

  it('renders nothing, and no placeholder href, when manifest data is absent', () => {
    const missingManifestData: Partial<ZodAffectType>[] = [
      {},
      { assist_meta: null },
      { assist_meta: undefined },
      { assist_meta: {} },
      { assist_meta: { manifest_evidence: null } },
      { assist_meta: { manifest_evidence: {} } },
      { assist_meta: { manifest_evidence: { manifest_url: null } } },
      { assist_meta: { manifest_evidence: { manifest_url: '' } } },
      { assist_meta: { source: 'aegis' } },
    ];

    for (const overrides of missingManifestData) {
      const wrapper = mountLink(affect(overrides));
      expect(wrapper.find('a').exists()).toBe(false);
      expect(wrapper.text()).toBe('');
    }
  });

  it('renders nothing when the manifest reference cannot be resolved to a URL', () => {
    const wrapper = mountLink(affect({
      assist_meta: { manifest_evidence: { manifest_url: 'http://[invalid' } },
    }));

    expect(wrapper.find('a').exists()).toBe(false);
    expect(wrapper.text()).toBe('');
  });
});
