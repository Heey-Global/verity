/** Durable operation signal used while a cacheless devcontainer image build
 * runs alongside the still-serving project container. */
export const PROJECT_IMAGE_REBUILDING_WARNING = 'Project image rebuild is in progress.';

/** Provision warning for a devcontainer that asks to run as root. Shared so the
 * app can name it briefly ("Runs as root") instead of matching on free text. */
export const DEVCONTAINER_ROOT_USER_WARNING =
  "The repository's .devcontainer configuration requests remoteUser=root. The sandbox is running, but root containers have a larger blast radius; prefer a non-root remoteUser when possible.";

/** The same warning as servers wrote it before it named the sandbox. Projects
 * keep their stored warning until they are provisioned again, and the app may
 * talk to an older server, so both texts still mean "Runs as root". */
export const LEGACY_DEVCONTAINER_ROOT_USER_WARNING =
  'Devcontainer requests remoteUser=root. The project is running, but root containers have a larger blast radius; prefer a non-root remoteUser when possible.';

export function isDevcontainerRootUserWarning(warning: string | null | undefined): boolean {
  return (
    warning === DEVCONTAINER_ROOT_USER_WARNING || warning === LEGACY_DEVCONTAINER_ROOT_USER_WARNING
  );
}
