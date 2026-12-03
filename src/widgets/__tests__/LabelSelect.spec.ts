import { mount } from '@vue/test-utils';

import LabelSelect from '@/widgets/LabelSelect/LabelSelect.vue';

const primaryHighlight = 'border-start border-primary border-3 bg-primary bg-opacity-10 ps-2'.split(' ');
const warningHighlight = 'border-start border-warning border-3 bg-warning bg-opacity-10 ps-2'.split(' ');

function mountLabelSelect(props: { highlighted?: boolean; warning?: boolean } = {}) {
  const wrapper = mount(LabelSelect, {
    props: { error: null, label: 'Impact', options: { CRITICAL: 'CRITICAL', LOW: 'LOW' }, ...props },
  });
  return wrapper.get('span.form-label');
}

describe('labelSelect', () => {
  it('renders the label and options without any highlight classes', () => {
    const label = mountLabelSelect();

    expect(label.text()).toContain('Impact');
    expect(label.classes()).toEqual(['form-label', 'col-3']);
  });

  it('codes bot-applied labels with the primary highlight', () => {
    const classes = mountLabelSelect({ highlighted: true }).classes();

    expect(classes).toEqual(expect.arrayContaining(primaryHighlight));
    expect(classes).not.toContain('border-warning');
    expect(classes).not.toContain('bg-warning');
  });

  it('codes labels with a pending suggestion using the warning highlight', () => {
    const classes = mountLabelSelect({ warning: true }).classes();

    expect(classes).toEqual(expect.arrayContaining(warningHighlight));
    expect(classes).not.toContain('border-primary');
    expect(classes).not.toContain('bg-primary');
  });

  it('prefers the warning highlight over the bot-applied highlight', () => {
    const classes = mountLabelSelect({ highlighted: true, warning: true }).classes();

    expect(classes).toEqual(expect.arrayContaining(warningHighlight));
    expect(classes).not.toContain('border-primary');
    expect(classes).not.toContain('bg-primary');
  });
});
