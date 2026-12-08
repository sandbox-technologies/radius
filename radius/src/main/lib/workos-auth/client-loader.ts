type WorkOSModule = Pick<typeof import('@workos-inc/node'), 'createWorkOS'>
type WorkOSClient = import('@workos-inc/node').PublicWorkOS

/** Cached-session reads need secure storage, not a provider SDK. */
export function createWorkOSClientLoader(
  clientId: string,
  load: () => Promise<WorkOSModule> = () => import('@workos-inc/node'),
): () => Promise<WorkOSClient> {
  let client: Promise<WorkOSClient> | undefined
  return () => client ??= Promise.resolve().then(load).then(module => module.createWorkOS({ clientId }))
}
