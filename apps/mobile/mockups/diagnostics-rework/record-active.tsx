import { DiagnosticsPage, Fill } from './parts';

/**
 * After "No, only now and then": Verity watches for up to an hour. The card
 * sits on top until the person creates the report or the hour is over.
 */
export default function RecordActiveMockup() {
  return (
    <Fill>
      <DiagnosticsPage watching="08:26" />
    </Fill>
  );
}
