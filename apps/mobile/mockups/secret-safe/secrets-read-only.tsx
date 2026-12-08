import { ProjectSecrets } from './parts';

/** A member with Code but without Manage: the list without actions, and no one else's “Only you” secrets. */
export default function SecretsReadOnlyMockup() {
  return <ProjectSecrets manage={false} />;
}
