import { DiagnosticsPage, Fill } from './parts';

/** After a failed check the page says what is wrong and where the way stops. */
export default function ConnectionTestMockup() {
  return (
    <Fill>
      <DiagnosticsPage
        connection={{
          ok: false,
          icon: 'wifi-off',
          title: "Can't reach your server",
          detail: 'Make sure it is switched on and online.',
          hops: [
            { title: 'This iPhone', ok: true },
            { title: 'Internet relay', ok: true },
            { title: 'Your server', ok: false },
          ],
        }}
      />
    </Fill>
  );
}
