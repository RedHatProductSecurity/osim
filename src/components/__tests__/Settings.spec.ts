import { mount } from '@vue/test-utils';
import { describe, it, expect } from 'vitest';
import { createTestingPinia } from '@pinia/testing';

import Settings from '@/components/Settings/Settings.vue';

const subject = mount(Settings, {
  plugins: [createTestingPinia()],
});

describe('settings', () => {
  it('renders 1 input', () => {
    const inputs = subject.findAll('input.form-control');
    expect(subject.find('div.osim-content.container')).toBeTruthy();
    expect(inputs.length).toBe(1);
    expect(
      inputs.every(
        input =>
          (input.element as HTMLInputElement).placeholder === '[none saved]',
      ),
    ).toBe(true);
  });
});
