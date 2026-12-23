import { PhoneSession, UnfoldedProgress } from './parts';

/** Tapped on Code while the agent works and there is no pull request yet. */
export default function RunningCode() {
  return (
    <PhoneSession
      messages={[
        { from: 'user', text: 'Füge dem CSV-Export einen Datumsfilter hinzu.' },
        {
          from: 'agent',
          text: 'The plan is approved. I am adding the filter to the export route.',
        },
      ]}
      bar={
        <UnfoldedProgress
          open="code"
          input={{
            planning: 'implemented',
            planTitle: 'Date filter for the CSV export',
            branch: 'feat/export-date-filter',
            working: true,
            todo: {
              entries: [
                { content: 'Read the export route', status: 'completed' },
                { content: 'Add the date filter', status: 'in_progress' },
                { content: 'Test the filtered export', status: 'pending' },
              ],
              completed: 1,
              current: 'Add the date filter',
            },
          }}
        />
      }
    />
  );
}
