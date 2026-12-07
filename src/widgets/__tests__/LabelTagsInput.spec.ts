import { mount } from '@vue/test-utils';

import LabelTagsInput from '@/widgets/LabelTagsInput/LabelTagsInput.vue';

const primaryHighlight = 'border-start border-primary border-3 bg-primary bg-opacity-10 ps-2'.split(' ');
const warningHighlight = 'border-start border-warning border-3 bg-warning bg-opacity-10 ps-2'.split(' ');

function mountLabelTagsInputLabel(props: { highlighted?: boolean; warning?: boolean } = {}) {
  const wrapper = mount(LabelTagsInput, {
    props: { modelValue: [], label: 'Components', ...props },
  });
  return wrapper.get('span.form-label');
}

describe('labelTagsInput', () => {
  it('renders properly', () => {
    const subject = mount(LabelTagsInput, {
      props: {
        modelValue: ['test1', 'test2'],
        error: '',
        label: 'test label',
      },
    });

    expect(subject.text()).toContain('test1');
    expect(subject.text()).toContain('test2');
    expect(subject.text()).toContain('test label');
  });

  it('renders properly with error', () => {
    const subject = mount(LabelTagsInput, {
      props: {
        modelValue: [],
        error: 'some error',
      },
    });

    expect(subject.text()).toContain('error');
  });
});

describe('labelTagsInput highlighting', () => {
  it('renders the label without any highlight classes', () => {
    const label = mountLabelTagsInputLabel();

    expect(label.text()).toContain('Components');
    expect(label.classes()).toEqual(['form-label', 'col-3']);
  });

  it('codes bot-applied labels with the primary highlight', () => {
    const classes = mountLabelTagsInputLabel({ highlighted: true }).classes();

    expect(classes).toEqual(expect.arrayContaining(primaryHighlight));
    expect(classes).not.toContain('border-warning');
    expect(classes).not.toContain('bg-warning');
  });

  it('codes labels with a pending suggestion using the warning highlight', () => {
    const classes = mountLabelTagsInputLabel({ warning: true }).classes();

    expect(classes).toEqual(expect.arrayContaining(warningHighlight));
    expect(classes).not.toContain('border-primary');
    expect(classes).not.toContain('bg-primary');
  });

  it('prefers the warning highlight over the bot-applied highlight', () => {
    const classes = mountLabelTagsInputLabel({ highlighted: true, warning: true }).classes();

    expect(classes).toEqual(expect.arrayContaining(warningHighlight));
    expect(classes).not.toContain('border-primary');
    expect(classes).not.toContain('bg-primary');
  });
});
