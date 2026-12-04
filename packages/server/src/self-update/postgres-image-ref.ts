/**
 * The two facts about a PostgreSQL pin that several self-update modules need without
 * pulling in the reconcile machinery: the label that carries a release's single pin, and
 * the major a reference announces in its tag.
 */

/**
 * The PostgreSQL image a Server release was built against.
 *
 * An OCI LABEL rather than an environment variable, and that is not a style
 * choice. `managed-server-owner.ts` documents at length why
 * Only bundled sibling-image references are allowed to reach a managed Server
 * from its image instead of from the sealed spec. A label is read off the
 * pulled target image by the Updater and never enters any container's
 * environment, so it adds nothing to that comparison.
 */
export const POSTGRES_IMAGE_LABEL = 'org.verity.postgres-image';

/**
 * The major an official pin announces in its own tag.
 *
 * Advisory only, and used only where nothing is about to be changed — the
 * status read in postgres-image.ts, which has to answer for an image that may never have been
 * pulled and so has no inspectable `PG_MAJOR`. The gate that actually guards a
 * swap does not use this; it compares the running server's `server_version_num`
 * against the target image's baked `PG_MAJOR`, because a tag is a claim and
 * those two are facts.
 */
export function postgresMajorFromRef(ref: string): number | undefined {
  const match = /^postgres:([1-9][0-9]{0,2})(?:[.-]|@)/.exec(ref);
  return match === null ? undefined : Number(match[1]);
}
