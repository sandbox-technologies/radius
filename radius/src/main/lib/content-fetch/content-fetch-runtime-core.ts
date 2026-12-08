export interface ContentFetchRuntimeImplementation {
  install(): void
  dispose(): Promise<void>
}

/** Optional extraction implementations are one demand-loaded service, not
 * window/React lifetimes. Shutdown neither starts it nor replays failed reads. */
export function createContentFetchRuntime(load: () => Promise<ContentFetchRuntimeImplementation>) {
  let loading: Promise<void> | undefined
  let implementation: ContentFetchRuntimeImplementation | undefined
  let closed = false, closing: Promise<void> | undefined
  const active = new Set<Promise<unknown>>()
  const ready = () => loading ??= Promise.resolve().then(() => {
    if (closed) throw Error('Content extraction is closed')
    return load()
  }).then(value => {
    if (closed) throw Error('Content extraction is closed')
    implementation = value
    value.install()
  })
  return {
    run<T>(operation: () => Promise<T>): Promise<T> {
      if (closed) return Promise.reject(Error('Content extraction is closed'))
      const result = ready().then(() => {
        if (closed) throw Error('Content extraction is closed')
        return operation()
      })
      active.add(result)
      void result.finally(() => active.delete(result)).catch(() => {})
      return result
    },
    close(): Promise<void> {
      if (closing) return closing
      closed = true
      closing = Promise.allSettled([...active]).then(async () => { await implementation?.dispose() })
      return closing
    },
  }
}
