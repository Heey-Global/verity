import { fireEvent, render, screen } from '@testing-library/react-native';
import {
  schedulingCardDecision,
  schedulingCardEdit,
  type SchedulingCardEdit,
  type SchedulingEditable,
} from '@verity/mobile';
import { SchedulingApprovalEditor } from '../components/SchedulingApprovalEditor';

const editable: SchedulingEditable = {
  original: {
    title: 'Intro call',
    language: 'en',
    emailSubject: 'Pick a time: Intro call',
    emailBody: 'Hi Anna, Intro call\n{link}',
  },
  meeting: '30 min · Google Meet',
  defaultEmail: {
    en: { subject: 'Pick a time: {title}', body: 'Hi Anna, {title}\n{link}' },
    de: { subject: 'Terminauswahl: {title}', body: 'Hallo Anna, {title}\n{link}' },
  },
};

async function renderEditor(edit: SchedulingCardEdit = schedulingCardEdit(editable)) {
  const onChange = jest.fn();
  await render(
    <SchedulingApprovalEditor
      editable={editable}
      edit={edit}
      onChange={onChange}
      error={undefined}
      disabled={false}
    />,
  );
  return onChange;
}

it('shows the default email in the chosen language and title, as the server will send it', async () => {
  await renderEditor({ ...schedulingCardEdit(editable), title: 'Kickoff', language: 'de' });
  expect(screen.getByDisplayValue('Terminauswahl: Kickoff')).toBeTruthy();
  expect(screen.getByDisplayValue('Hallo Anna, Kickoff\n{link}')).toBeTruthy();
});

it('turns the first email keystroke into the operator’s own text, which is then sent', async () => {
  const onChange = await renderEditor({ ...schedulingCardEdit(editable), language: 'de' });
  await fireEvent.changeText(screen.getByDisplayValue('Terminauswahl: Intro call'), 'Termin');
  const edit = onChange.mock.calls[0]![0] as SchedulingCardEdit;
  // The body the operator saw is kept, not the English original it was generated from.
  expect(edit).toMatchObject({
    emailEdited: true,
    emailSubject: 'Termin',
    emailBody: 'Hallo Anna, Intro call\n{link}',
  });
  expect(schedulingCardDecision(editable, edit)).toEqual({
    updatedInput: {
      language: 'de',
      emailSubject: 'Termin',
      emailBody: 'Hallo Anna, Intro call\n{link}',
    },
  });
});

it('passes a changed title and language on', async () => {
  const onChange = await renderEditor();
  await fireEvent.changeText(screen.getByDisplayValue('Intro call'), 'Kickoff');
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Kickoff' }));
  await fireEvent.press(screen.getByText('Deutsch'));
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ language: 'de' }));
});

it('spells out hidden text-direction characters the fields would not show', async () => {
  await renderEditor({ ...schedulingCardEdit(editable), title: 'Intro\u202Ecall' });
  expect(screen.getByText('Contains hidden text-direction characters')).toBeTruthy();
  expect(screen.getByText(/Intro<U\+202E>call/u)).toBeTruthy();
});
