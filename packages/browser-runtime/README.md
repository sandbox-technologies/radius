# Browser runtime

A UI-independent window session over an injected native browser driver. The
package root has no React, Electron module, authentication, chat, telemetry,
or Radius application imports. The Electron driver and React hook are separate
entry points. This workspace package is not published yet.

## Ownership

Electron/Chromium owns tabs, order, groups, layout, navigation and viewports.
`BrowserWindowSession` owns observation, command dispatch and lazy capabilities
for that native window's lifetime. It does not recreate a browser model in JS.
The application calls `start()` once and `dispose()` when the window closes.
Detaching a UI subscription does not dispose the session or close its tabs.
Group observations carry the native leaf-tab insertion `index`, including
preserved empty groups. Adapters must not substitute a visual row index: split
rows and collapsed groups can each represent several native tabs.
Preserved empty positions can outlive the tabs they referenced and lie beyond
the current tab count; they still retain their native relative order.

```ts
import { BrowserWindowSession } from '@inspector/browser-runtime'
import { electronWindowDriver } from '@inspector/browser-runtime/electron'

const session = new BrowserWindowSession(electronWindowDriver(window, {
  newTabOptions: url => ({ url: url ?? 'about:blank', active: true, resultMode: 'details' }),
  confirmBeforeUnload: async () => false,
}))
session.start()
const unsubscribe = session.subscribe(event => transport.send(event))
await session.execute({ type: 'open', url: 'https://example.com' })
unsubscribe() // The native window continues running.
```

The application chooses profile partitions, preload permissions, initial-page
policy, authentication and before-unload presentation. `driver.authorize` gates
all commands, including capabilities; it is checked again after lazy loading.
Raw transactions use Chromium's expected revision, validation and atomic commit.
Trusted main adapters can submit a single `setSplitSizes` operation using its
required `expectedLayoutRevision`, without a whole-model `expectedRevision`.
Native commits only weights and rejects changed topology/focus; unrelated title
or metadata publications cannot cancel a queued drag. Renderer raw-transaction
IPC still requires a whole-model fence.
`{ type: 'materialize', tabId }` explicitly starts a lazy background page without
selecting it or taking focus. This requires `BrowserWindow.materializeBrowserTab`;
the command acknowledges materialization, not completion of page navigation.

`open` accepts `placement` with exactly one native target:
`{ afterTabId }`, `{ groupId }`, or `{ splitTabId, direction }`.
These forms require `expectedRevision` from the native model observation and
the fork's feature-detectable `BrowserWindow.createPlacedBrowserTab()` API.
Chromium resolves ordering, group membership, pinned inheritance and nested
split geometry in one commit. The returned receipt contains `tabId`,
`acceptedRevision` and `acceptedLayoutRevision`; layout fences are monotonic,
not necessarily consecutive. With `active: false`, selection is preserved.
Missing APIs, stale fences and invalid ownership fail without an ordinary-tab
fallback or UI-side repair. Profiles, preloads and other privileged creation
options still come only from the application's `newTabOptions` policy.

`{ type: 'close', tabId }` closes a specific owned tab; `{ type: 'close-active' }`
resolves the active tab from native state at dispatch, not from a UI snapshot.
Both return `{ closed: boolean }` and preserve before-unload cancellation. An
empty native window returns `closed: false`. Application driver wrappers that
intercept close for undo or last-tab policy should use `resolveCloseCommand`
from the Electron entry point before any asynchronous work, then keep that
resolved identity through the close attempt. Selection changes must not retarget
an already-started close. Detaching the requesting UI is not cancellation.

`{ type: 'close-other', tabId }` and `{ type: 'close-right', tabId }` send a
context anchor, not a UI-computed target list. `resolveCloseCommand` calls the
fork's `getBrowserTabClosePlan()` synchronously before asynchronous application
policy, then dispatches the existing close batch with the native plan's revision.
Chromium protects pinned tabs and the selected set/split partner and determines
descending attempt order. A stale plan fails without replanning or renderer
selection repair. These commands require the companion fork API on first use;
there is no projection-based fallback. `resolveActiveCloseCommand` remains
available for callers handling only single active closes.

`{ type: 'close-tabs', tabIds, expectedRevision?, expectedModelRevision? }` submits one native batch,
with at most 1,000 distinct targets. Native validation rejects invalid ownership,
duplicates or a stale revision before mutation. The first veto or changed target
stops the attempt: the accepted prefix stays closed, and the receipt identifies
the blocked/unattempted suffix. This is deliberately not an atomic rollback
transaction. Native observations remain live while prompts are pending, and
Chromium chooses selection without a renderer-provided successor. Application
wrappers can add main-owned undo policy; raw native undo payloads must not cross
to UI clients. This command requires `BrowserWindow.requestCloseBrowserTabsSession`.

`{ type: 'navigate', url, tabId?, replaceCurrentEntry?, focus? }` resolves an omitted
target from the native active tab at execution. An explicit background target is
neither selected nor focused. Replacement uses Chromium navigation history and
requires the feature-detectable `BrowserWindow.navigateBrowserTabWithOptions` API;
an older fork fails rather than silently pushing a new history entry. An accepted
receipt identifies the tab but does not imply that navigation has committed.
Ordered native observations alone update URL/loading/history presentation.
An empty window returns `{ accepted: false, reason: 'empty-window' }`.

## Remote UI clients

`WindowSessionClient` listens before connecting, reconciles the initial snapshot
with buffered events, applies ordered deltas, and reconnects on a revision gap.
Its transport must authorize the exact owning document and token. Delivery
revisions are distinct from native model/layout revisions. Snapshots are immutable.
Calling `client.dispose()` only detaches that client.

```tsx
import { useWindowSnapshot } from '@inspector/browser-runtime/react'

function Tabs({ client }) {
  const snapshot = useWindowSnapshot(client)
  return snapshot.model.states.map(tab => <button key={tab.id}
    onClick={() => client.execute({ type: 'activate', tabId: tab.id })}>
    {tab.title}
  </button>)
}
```

Connect the client in the window entry, not in the component. The hook manages
only its subscription, including React remounts and Strict Mode.

## Optional capabilities

`driver.capabilities` accepts cheap descriptions and asynchronous factories.
Descriptors appear in the initial snapshot without executing any factory.
The first `{ type: 'capability', capability, command, argument }` command loads
the implementation; concurrent commands share that load. Unknown commands fail
before loading. Failed loads can retry. Window disposal aborts initialization,
disposes late arrivals, and releases every loaded service even if one throws.

Applications register downloads, permissions, extensions, terminals, or other
services explicitly. There are no built-in Radius-specific capabilities and no
fallback to a renderer when a capability is absent. Expensive implementations
can own workers; the framework does not create one worker per service.

## Native dependency

The driver requires the companion Electron window-model APIs, including
`getBrowserTabModelSnapshot`, `applyBrowserTabModelTransaction`, and cancellable
`requestCloseBrowserTab`. Missing APIs fail explicitly. Native ownership survives
host replacement/crashes; renderer document capabilities remain separately fenced.
