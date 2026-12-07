import LabelDiv from '@/widgets/LabelDiv/LabelDiv.vue';
import { mountWithConfig } from '@/__tests__/helpers';

const primaryHighlight = 'border-start border-primary border-3 bg-primary bg-opacity-10 ps-2'.split(' ');
const warningHighlight = 'border-start border-warning border-3 bg-warning bg-opacity-10 ps-2'.split(' ');

function mountLabelDiv(props: { highlighted?: boolean; warning?: boolean } = {}) {
  const wrapper = mountWithConfig(LabelDiv, { props: { label: 'Title', ...props } });
  return wrapper.get('span.form-label');
}

describe('labelDiv', () => {
  it('renders the label without any highlight classes', () => {
    const label = mountLabelDiv();

    expect(label.text()).toContain('Title');
    expect(label.classes()).toEqual(['form-label', 'col-3', 'position-relative']);
  });

  it('codes bot-applied labels with the primary highlight', () => {
    const classes = mountLabelDiv({ highlighted: true }).classes();

    expect(classes).toEqual(expect.arrayContaining(primaryHighlight));
    expect(classes).not.toContain('border-warning');
    expect(classes).not.toContain('bg-warning');
  });

  it('codes labels with a pending suggestion using the warning highlight', () => {
    const classes = mountLabelDiv({ warning: true }).classes();

    expect(classes).toEqual(expect.arrayContaining(warningHighlight));
    expect(classes).not.toContain('border-primary');
    expect(classes).not.toContain('bg-primary');
  });

  it('prefers the warning highlight over the bot-applied highlight', () => {
    const classes = mountLabelDiv({ highlighted: true, warning: true }).classes();

    expect(classes).toEqual(expect.arrayContaining(warningHighlight));
    expect(classes).not.toContain('border-primary');
    expect(classes).not.toContain('bg-primary');
  });
});
