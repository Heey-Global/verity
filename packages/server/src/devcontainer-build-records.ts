import { sql, type Kysely } from 'kysely';
import type { Database } from '@verity/store';
import type { DockerClient } from './docker.js';

/**
 * Server-owned evidence of the devcontainer images this installation built.
 *
 * Every devcontainer build writes a `build.requested` event (project, derived
 * tag, configuration fingerprint) and, once the image exists, a `build.succeeded`
 * event carrying the image ID the tag resolved to right after the build (ADR
 * 0028). Both live in the hash-chained audit trail in Postgres, which only the
 * Server writes. Anyone else with daemon access can move a tag or label an
 * image, but cannot add a row here, and cannot make a different image carry an
 * ID the Server recorded: a local image ID is the digest of its configuration,
 * which names every layer digest. A recorded ID therefore identifies exactly
 * the bytes the Server's own build produced.
 */

/** True when the Server recorded `imageId` as the result of a successful build of
 *  `imageTag` with `configFingerprint` for `projectId`. Matching every field
 *  keeps a record of one project, tag or input hash from vouching for another. */
export async function recordedDevcontainerBuild(
  db: Kysely<Database>,
  build: { projectId: string; imageTag: string; configFingerprint: string; imageId: string },
): Promise<boolean> {
  const row = await db
    .selectFrom('audit_events as succeeded')
    .innerJoin('audit_events as requested', 'requested.operation_id', 'succeeded.operation_id')
    .select('succeeded.operation_id')
    .where('succeeded.kind', '=', 'build.succeeded')
    .where('succeeded.image_id', '=', build.imageId)
    .where('succeeded.project_id', '=', build.projectId)
    .where('requested.kind', '=', 'build.requested')
    .where('requested.project_id', '=', build.projectId)
    .where(
      sql<boolean>`requested.event_json::jsonb -> 'payload' ->> 'imageTag' = ${build.imageTag}`,
    )
    .where(
      sql<boolean>`requested.event_json::jsonb -> 'payload' ->> 'configFingerprint' = ${build.configFingerprint}`,
    )
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/** Every image ID the Server recorded as the output of a successful devcontainer
 *  build. `build.*` events are written only by the devcontainer build path, so
 *  membership proves Verity built the image, whatever its tags are now. */
export async function recordedDevcontainerBuildImageIds(
  db: Kysely<Database>,
): Promise<ReadonlySet<string>> {
  const rows = await db
    .selectFrom('audit_events')
    .select('image_id')
    .distinct()
    .where('kind', '=', 'build.succeeded')
    .where('image_id', 'is not', null)
    .execute();
  return new Set(rows.flatMap((row) => (row.image_id === null ? [] : [row.image_id])));
}

/**
 * Whether a protected build may reuse its derived tag instead of building again.
 *
 * A daemon tag alone proves neither project ownership nor that the image was
 * built under policy, so a protected build used to rebuild on every resolve.
 * That was not the cheap layer-cache hit it was meant to be: each pass imported
 * a new multi-GB image (observed: one tag rebuilt four times in six hours, each
 * leaving a 5.85 GB untagged image behind). Reuse is sound when the tag resolves
 * to the image ID the Server recorded after its own successful build of this
 * project with this input hash. The input hash (`devcontainerContentHash` in
 * provisioner.ts) covers the `.devcontainer` content, the base image, the
 * toolkit Feature identity and, for protected builds only, a
 * `protected-build-v1:<project>` marker. A build made before protection was
 * enabled therefore has another tag and fingerprint and never matches; a Feature
 * or base image upgrade changes the hash and rebuilds. The protected hash also covers the project id,
 * and the record is matched on project, tag and hash, so another project's build
 * never vouches for this one. Any failure answers false and keeps the rebuild.
 */
export async function recordedImageCurrent(
  docker: Pick<DockerClient, 'inspectImageIdentity'>,
  db: Kysely<Database>,
  projectId: string,
  image: { derivedTag: string; hash: string },
): Promise<boolean> {
  try {
    const current = await docker.inspectImageIdentity?.(image.derivedTag);
    if (current === undefined) return false;
    return await recordedDevcontainerBuild(db, {
      projectId,
      imageTag: image.derivedTag,
      configFingerprint: image.hash,
      imageId: current.id,
    });
  } catch {
    return false;
  }
}

/** What a successful build produced, for the audit trail. Missing facts stay null
 *  rather than being guessed (ADR 0028). */
export async function builtImageIdentity(
  docker: Pick<DockerClient, 'inspectImageIdentity'>,
  imageTag: string,
  baseImageRef: string | null,
): Promise<{ imageId: string | null; sizeBytes: number | null; baseImageDigest: string | null }> {
  let image: Awaited<ReturnType<NonNullable<DockerClient['inspectImageIdentity']>>> | undefined;
  try {
    image = await docker.inspectImageIdentity?.(imageTag);
  } catch {
    image = undefined;
  }
  // A daemon's local tag can differ from the image resolved by BuildKit.
  // Only an explicitly pinned digest establishes the base's identity here.
  const baseDigest =
    baseImageRef === null ? null : /@(sha256:[0-9a-f]{64})$/.exec(baseImageRef)?.[1];
  return {
    imageId: image?.id ?? null,
    sizeBytes: image?.sizeBytes ?? null,
    baseImageDigest: baseDigest ?? null,
  };
}
