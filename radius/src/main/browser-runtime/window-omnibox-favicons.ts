import type { OmniboxContentSource } from '@shared/navigation/omnibox/chromium-session-service'
import type { OmniboxResultMapperHost } from '@shared/navigation/omnibox/result-mapper'

const imageData = (value?: string): string | undefined =>
  value && /^data:image\/[^;,]+[;,]/i.test(value) ? value : undefined

/** Window/profile-scoped artwork. History lookup uses Chromium's local favicon
 * database, never a request to the suggested website from privileged chrome. */
export class WindowOmniboxFavicons implements OmniboxResultMapperHost {
  private key: string | undefined
  private readonly cache = new Map<string, string>()
  private readonly pending = new Map<string, Promise<string | null>>()

  constructor(private readonly context: () => { key: string; authorized: () => boolean },
    private readonly tabImage: (url: string) => string | undefined) {}

  private scope() {
    const context = this.context()
    if (context.key !== this.key) {
      this.key = context.key
      this.cache.clear()
      this.pending.clear()
    }
    return context
  }

  getCachedFavicon = (value: string | undefined): string | undefined => {
    if (!value || !this.scope().authorized()) return undefined
    return imageData(value) ?? this.cache.get(value) ?? imageData(this.tabImage(value))
  }

  ensureFavicon = async (value: string | undefined): Promise<string | null> => this.getCachedFavicon(value) ?? null

  ensureSavedPageFavicon = (url: string, source: OmniboxContentSource | null): Promise<string | null> => {
    const context = this.scope()
    const omnibox = source?.omnibox, lookup = omnibox?.getFaviconForPageUrl
    if (!context.authorized() || !source || source.isDestroyed || !lookup
      || !/^https?:\/\//i.test(url)) return Promise.resolve(null)
    const cached = this.getCachedFavicon(url)
    if (cached) return Promise.resolve(cached)
    const current = () => context.authorized() && this.scope().key === context.key && !source.isDestroyed
    const pending = this.pending.get(url)
    if (pending) return pending.then(image => current() ? image : null)
    const operation = Promise.resolve().then(() => current() ? lookup.call(omnibox, url, 32) : null)
      .then(result => {
        if (!current()) return null
        const bytes = result?.pngData
        if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > 1024 * 1024) return null
        const image = `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
        this.cache.set(url, image)
        if (result?.faviconUrl) this.cache.set(result.faviconUrl, image)
        while (this.cache.size > 512) {
          const oldest = this.cache.keys().next().value
          if (oldest === undefined) break
          this.cache.delete(oldest)
        }
        return image
      }).catch(() => null).finally(() => {
        if (this.pending.get(url) === operation) this.pending.delete(url)
      })
    this.pending.set(url, operation)
    return operation
  }
}
