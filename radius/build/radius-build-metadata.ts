import type { RadiusBrowserBuildMetadata } from '../src/shared/updates/contracts'
import { readReleaseKitBuildMetadata, releaseKitChannelForLane } from '@sandbox-technologies/release-kit/desktop'
import { radiusReleaseKitProduct } from '../src/main/lib/updates/release-kit-product.ts'

export function readRadiusBrowserBuildMetadata(
  packageMetadata: Record<string, unknown>,
  options: { isPackaged: boolean },
): RadiusBrowserBuildMetadata {
  const releaseKit = packageMetadata.releaseKit && typeof packageMetadata.releaseKit === 'object'
    ? packageMetadata.releaseKit as Record<string, unknown>
    : {}
  const lane = releaseKit.lane ?? packageMetadata.radiusBrowserReleaseLane
  const channel = releaseKit.channel ?? packageMetadata.radiusBrowserReleaseChannel
  const configuredUrl = releaseKit.url ?? packageMetadata.radiusBrowserReleaseKitUrl
  const configuredUpdateChecks =
    releaseKit.updateChecksEnabled ?? packageMetadata.radiusBrowserUpdateChecksEnabled
  const envUpdateChecks =
    process.env.RELEASE_KIT_UPDATE_CHECKS_ENABLED ?? process.env.RADIUS_BROWSER_UPDATE_CHECKS_ENABLED
  const envUpdateChecksDisabled =
    envUpdateChecks === '0' || envUpdateChecks?.toLowerCase() === 'false'
  const envUpdateChecksEnabled =
    envUpdateChecks === '1' || envUpdateChecks?.toLowerCase() === 'true'
  const hasOfficialReleaseMetadata =
    configuredUpdateChecks === true
    || (typeof lane === 'string' && lane.trim() !== '' && lane.trim() !== 'development')
    || (typeof configuredUrl === 'string' && configuredUrl.trim() !== '')
  // Source/dev and unsigned OSS builds never phone home to release-kit.dev by
  // default. Only packaged official release builds (with releaseKit metadata
  // stamped at release time) or explicit env opt-in enable update checks.
  const updateChecksEnabled = envUpdateChecksDisabled
    ? false
    : configuredUpdateChecks === false
      ? false
      : Boolean(
          (options.isPackaged && hasOfficialReleaseMetadata)
          || envUpdateChecksEnabled,
        )
  const metadata = readReleaseKitBuildMetadata({
    ...packageMetadata,
    releaseKit: {
      ...releaseKit,
      lane,
      channel,
      url: configuredUrl,
      updateChecksEnabled,
    },
  }, {
    appId: 'radiusbrowser',
    defaultReleaseKitUrl: updateChecksEnabled ? 'https://release-kit.dev' : '',
    env: {
      ...process.env,
      RELEASE_KIT_LANE: process.env.RELEASE_KIT_LANE ?? process.env.RADIUS_BROWSER_RELEASE_LANE,
      RELEASE_KIT_CHANNEL: process.env.RELEASE_KIT_CHANNEL ?? process.env.RADIUS_BROWSER_RELEASE_CHANNEL,
      RELEASE_KIT_URL: process.env.RELEASE_KIT_URL ?? process.env.RADIUS_BROWSER_RELEASE_KIT_URL,
      RELEASE_KIT_UPDATE_CHECKS_ENABLED: updateChecksEnabled ? '1' : '0',
    },
  })
  // A lane named after one of the product's own channels (wrecking-ball) ships
  // that channel. Builders that predate the lane stamp `stable` for it, so the
  // lane wins. Lanes the SDK already maps (production, nightly, preview) keep
  // their stamped channel.
  const laneChannel = metadata.releaseLane.trim().toLowerCase()
  const laneIsChannel = !releaseKitChannelForLane(laneChannel, '')
    && Object.hasOwn(radiusReleaseKitProduct.appConfig.channels, laneChannel)
  return laneIsChannel ? { ...metadata, releaseChannel: laneChannel } : metadata
}
