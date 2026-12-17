/**
 * Public surface of the `page-session` subfeature. Consumers should import
 * from here (`features/browser-harness/page-session`) rather than reaching
 * into individual files; the internal layout is allowed to change.
 */

export {
  BrowserPageSession,
  getBrowserPageSession,
  releaseBrowserPageSession,
} from './browser-page-session.ts'

export type {
  BrowserHelperControl,
  BrowserHelperHeading,
  BrowserHelperInspectButton,
  BrowserHelperInspectControl,
  BrowserHelperInspectForm,
  BrowserHelperInspectPage,
  BrowserHelperObservation,
  BrowserHelperRect,
  BrowserHelperSurface,
  BrowserPageBox,
  BrowserPageClickInput,
  BrowserPageDragInput,
  BrowserPageInputModifiers,
  BrowserPageInspectOptions,
  BrowserPageKeypressInput,
  BrowserPageLocatorDescriptor,
  BrowserPageLocatorKind,
  BrowserPageMouseButton,
  BrowserPageLocatorHooks,
  BrowserPageLocatorReadReview,
  BrowserPagePoint,
  BrowserPageScreenshotOptions,
  BrowserPageScreenshotResult,
  BrowserPageScrollInput,
  BrowserPageViewport,
} from './types.ts'
