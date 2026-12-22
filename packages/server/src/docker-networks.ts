import type { HttpResponse } from './github.js';

/** `POST /networks/create` with a body, and the client's error for a refused reply. */
export interface NetworkCreateTransport {
  post(body: unknown): Promise<HttpResponse>;
  error(response: HttpResponse): Promise<Error>;
}

/** The create-only network verbs of the Docker client. Neither adopts an existing network. */
export interface DockerNetworkCreation {
  /** Create-only internal bridge of one code review: no gateway, so no route out of it.
   *  A conflict is an error; an existing network is never adopted. */
  createReviewNetwork?(name: string, labels: Record<string, string>): Promise<{ id: string }>;
  /** Create-only generation bridge. Conflicts must never adopt an existing network. */
  createEgressNetwork?(
    name: string,
    bridge: string,
    labels?: Record<string, string>,
  ): Promise<{ id: string }>;
}

async function createdId(
  transport: NetworkCreateTransport,
  body: unknown,
  what: string,
): Promise<{ id: string }> {
  const res = await transport.post(body);
  if (!res.ok) throw await transport.error(res);
  const json = (await res.json()) as { Id?: unknown };
  if (typeof json.Id !== 'string' || !/^[a-f0-9]{64}$/u.test(json.Id))
    throw new Error(`Invalid ${what} network identity`);
  return { id: json.Id };
}

export function dockerNetworkCreation(
  transport: NetworkCreateTransport,
): Required<DockerNetworkCreation> {
  return {
    createReviewNetwork: async (name, labels) => {
      if (!/^verity-review-net-[a-zA-Z0-9]{1,32}$/u.test(name))
        throw new Error('Invalid review network');
      return createdId(
        transport,
        { Name: name, Driver: 'bridge', CheckDuplicate: true, Internal: true, Labels: labels },
        'review',
      );
    },
    createEgressNetwork: async (name, bridge, labels) => {
      if (!/^verity-egress-[a-f0-9]{32}$/u.test(name) || !/^vep[a-f0-9]{12}$/u.test(bridge))
        throw new Error('Invalid generation network');
      const digest = name.slice('verity-egress-'.length);
      const subnet = `fd${digest.slice(0, 2)}:${digest.slice(2, 6)}:${digest.slice(6, 10)}:${digest.slice(10, 14)}::/64`;
      return createdId(
        transport,
        {
          Name: name,
          Driver: 'bridge',
          CheckDuplicate: true,
          EnableIPv6: true,
          ...(labels ? { Labels: labels } : {}),
          IPAM: { Config: [{ Subnet: subnet }] },
          Options: { 'com.docker.network.bridge.name': bridge },
        },
        'generation',
      );
    },
  };
}
