type Admission = <T>(operation: () => Promise<T>) => Promise<T>
let admission: Admission = operation => operation()

/** A standalone controller can still use explicitly injected test backends.
 * Production main installs its one application-owned, demand-loaded runtime. */
export function setContentFetchAdmission(next: Admission): () => void {
  const previous = admission
  admission = next
  return () => { if (admission === next) admission = previous }
}

export function runContentFetch<T>(operation: () => Promise<T>): Promise<T> {
  return admission(operation)
}
