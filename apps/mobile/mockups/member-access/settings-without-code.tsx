import { MemberProjectSettings } from './parts';

/** A member who may run turns but not work with code. */
export default function SettingsWithoutCode() {
  return <MemberProjectSettings code={false} />;
}
