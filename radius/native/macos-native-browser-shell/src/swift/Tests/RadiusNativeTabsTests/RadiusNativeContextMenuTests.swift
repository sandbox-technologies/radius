import AppKit
import Foundation
import Testing

@testable import RadiusNativeTabs

@Suite("Native tab context menu", .serialized)
struct RadiusNativeContextMenuTests {
  @MainActor
  private final class ContextParent: NSResponder {
    var rightClicks = 0
    override func rightMouseDown(with event: NSEvent) { rightClicks += 1 }
  }

  @Test("an asynchronous row context menu consumes its right-click exactly once")
  @MainActor
  func rightClickHasOneOwner() throws {
    let parent = ContextParent()
    let row = RadiusNativeTabRowView(item: .init(id: "tab:1", kind: .tab,
      tabIds: [1], groupId: nil, title: "Page", active: true, pinned: false,
      collapsed: false, frame: .init(x: 0, y: 0, width: 240, height: 34)))
    row.nextResponder = parent
    var requests = 0
    row.onContextMenu = { _, _, _ in requests += 1 }
    let event = try #require(NSEvent.mouseEvent(with: .rightMouseDown,
      location: .init(x: 10, y: 10), modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
    row.rightMouseDown(with: event)
    #expect(requests == 1)
    #expect(parent.rightClicks == 0)
  }

  @Test("menu symbols become fixed-size template images without changing actions")
  @MainActor
  func menuIconPresentation() throws {
    let request = try JSONDecoder().decode(RadiusNativeContextMenuRequest.self, from: Data("""
      {"presentationTarget":"native-shell-tab","tabId":1,"items":[
        {"kind":"action","label":"Pin","action":"pin-tab","symbolName":"pin"},
        {"kind":"action","label":"Add to Bookmarks...","action":"bookmark-tab","enabled":false,"symbolName":"bookmark"},
        {"kind":"submenu","label":"Move to Window","symbolName":"macwindow","items":[
          {"kind":"action","label":"New Window","action":"move-tab-to-new-window"}
        ]},
        {"kind":"action","label":"Close Other Tabs","action":"close-other-tabs"}
      ]}
      """.utf8))
    let menu = RadiusNativeContextMenuSession(request: request,
      sourceView: NSView(frame: CGRect(x: 0, y: 0, width: 300, height: 40)),
      anchorPoint: nil).buildMenu(title: "Tab")
    #expect(menu.items.map(\.title) == ["Pin", "Add to Bookmarks...", "Move to Window", "Close Other Tabs"])
    for item in menu.items.prefix(3) {
      let image = try #require(item.image)
      #expect(image.isTemplate)
      #expect(image.representations.contains { $0 is NSBitmapImageRep })
      #expect(image.size == CGSize(width: 14, height: 14))
      #expect(image.tiffRepresentation != nil)
    }
    #expect(!menu.items[1].isEnabled)
    #expect(menu.items[2].submenu?.items.first?.title == "New Window")
    #expect(menu.items[3].image == nil)
  }

  @MainActor
  private final class MenuObservation {
    var items: [String] = []
    var timer: Timer?
  }

  @Test("dismissal encodes an explicit null action instead of an empty reply")
  func dismissalEncoding() throws {
    let data = try JSONEncoder().encode(RadiusNativeContextMenuResponse.dismissed)
    let payload = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(payload["action"] is NSNull)
    #expect(payload.count == 1)
  }

  @Test("real project menu cancellation and Settings selection have distinct wire replies",
    .enabled(if: ProcessInfo.processInfo.environment["RADIUS_CONTEXT_MENU_VERIFY"] == "1"))
  @MainActor
  func presentedProjectMenuResponses() throws {
    let displayID = try #require(ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init))
    let screen = try #require(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let foregroundPID = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSPanel(contentRect: CGRect(x: screen.frame.minX + 40,
      y: screen.frame.minY + 300, width: 640, height: 500),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.hidesOnDeactivate = false
    defer { window.close() }
    #expect(screen.frame.contains(window.frame))
    let source = NSView(frame: CGRect(x: 0, y: 0, width: 640, height: 500))
    try #require(window.contentView).addSubview(source)
    let suite = "ProjectMenuDismissalTests.\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let controller = RadiusNativeBrowserShellController(sourceView: source,
      state: .init(shellId: "menu-test", sidebarWidth: 300,
        tabGroups: [.init(id: "g", name: "Folder", tabIds: [], projectId: "owned-project")],
        tabSections: [.init(id: "owned-project", title: "Owned Project", groupIds: ["g"], collapsed: false)]),
      intentHandler: { _ in }, sidebarPreferenceStore: .init(defaults: defaults))
    #expect(controller.attach())
    defer { controller.detach() }
    window.contentView?.layoutSubtreeIfNeeded()
    window.orderFront(nil)
    let request = try JSONDecoder().decode(RadiusNativeContextMenuRequest.self, from: Data("""
      {"presentationTarget":"native-shell-section","sectionId":"owned-project","items":[
        {"kind":"action","label":"New Worktree","action":"create-worktree"},
        {"kind":"action","label":"Settings","action":"open-project-settings"},
        {"kind":"action","label":"Collapse","action":"toggle-section-collapsed"}
      ]}
      """.utf8))
    for selectSettings in [false, true, false] {
      let observation = MenuObservation()
      let observer = NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification,
        object: nil, queue: .main) { notification in
        MainActor.assumeIsolated {
          guard let menu = notification.object as? NSMenu, menu.title == "Project" else { return }
          observation.items = menu.items.map(\.title)
          let dismiss = Timer(timeInterval: 0.15, repeats: false) { _ in
            MainActor.assumeIsolated {
              if selectSettings { menu.performActionForItem(at: 1) }
              else { menu.cancelTrackingWithoutAnimation() }
            }
          }
          observation.timer = dismiss
          RunLoop.main.add(dismiss, forMode: .eventTracking)
          RunLoop.main.add(dismiss, forMode: .default)
        }
      }
      defer { NotificationCenter.default.removeObserver(observer); observation.timer?.invalidate() }
      let response = try #require(controller.showContextMenu(request: request))
      #expect(observation.items == ["New Worktree", "Settings", "Collapse"])
      let json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(response)) as? [String: Any])
      if selectSettings {
        #expect(json["action"] as? String == "open-project-settings")
      } else {
        #expect(json["action"] is NSNull)
        #expect(response == .dismissed)
      }
    }
    #expect(NSWorkspace.shared.frontmostApplication?.processIdentifier == foregroundPID)
  }

  @Test("project menu preserves the section identity and keeps Settings product-owned")
  func projectSectionRouting() throws {
    let request = try JSONDecoder().decode(RadiusNativeContextMenuRequest.self,
      from: Data("{\"presentationTarget\":\"native-shell-section\",\"sectionId\":\"project-owned\"}".utf8))
    #expect(request.presentationTarget == .section)
    #expect(request.sectionId == "project-owned")
    let invocation = RadiusNativeContextMenuInvocation(request: request, envelope: .init(
      sourceRevision: 9, sourceNativeRevision: 17, sourceNativeLayoutRevision: 28, shellId: "owner"))
    let command = try #require(invocation.command(for: .init(action: "create-worktree", handledInNative: nil,
      targetGroupId: nil, targetSavedGroupId: nil, targetBookmarkFolderId: nil)))
    #expect(command.intent.action == .newWorktreeInSection)
    #expect(command.intent.jsonObject(envelope: command.envelope)["sectionId"] as? String == "project-owned")
    for action in ["open-project-settings", "close-project-section", "toggle-section-collapsed"] {
      #expect(invocation.command(for: .init(action: action, handledInNative: nil,
        targetGroupId: nil, targetSavedGroupId: nil, targetBookmarkFolderId: nil)) == nil)
    }
  }

  @Test("one menu invocation retains its opening identity across deferred delivery")
  func openingEnvelope() throws {
    let request = try JSONDecoder().decode(RadiusNativeContextMenuRequest.self,
      from: Data("{\"presentationTarget\":\"native-shell-tab\",\"tabId\":42}".utf8))
    let original = RadiusNativeShellIntentEnvelope(commandId: "opened-menu", sourceRevision: 9,
      sourceNativeRevision: 9_007_199_254_740_999, sourceNativeLayoutRevision: 28, shellId: "owner")
    let invocation = RadiusNativeContextMenuInvocation(request: request, envelope: original)
    for action in ["pin-tab", "unpin-tab", "close-tab", "duplicate-tab", "new-tab-to-right"] {
      let response = RadiusNativeContextMenuResponse(action: action, handledInNative: nil,
        targetGroupId: nil, targetSavedGroupId: nil, targetBookmarkFolderId: nil)
      let command = try #require(invocation.command(for: response))
      #expect(command.envelope == original)
      #expect(command.intent.targetTabId == 42)
      #expect(command.envelope.isCurrent(in: .init(revision: 9,
        nativeRevision: original.sourceNativeRevision, nativeLayoutRevision: 28, shellId: "owner")))
      // The action still carries the old fence after a state publication. No
      // fresh command ID or browser revision is pasted onto the old target.
      #expect(!command.envelope.isCurrent(in: .init(revision: 10,
        nativeRevision: original.sourceNativeRevision, nativeLayoutRevision: 28, shellId: "owner")))
    }
  }

  @Test("menu, rename and binding fences check window, presentation, model and layout independently")
  func everyFence() {
    let original = RadiusNativeShellIntentEnvelope(commandId: "menu", sourceRevision: 9,
      sourceNativeRevision: 17, sourceNativeLayoutRevision: 28, shellId: "owner")
    let cases: [RadiusNativeBrowserShellState] = [
      .init(revision: 10, nativeRevision: 17, nativeLayoutRevision: 28, shellId: "owner"),
      .init(revision: 9, nativeRevision: 18, nativeLayoutRevision: 28, shellId: "owner"),
      .init(revision: 9, nativeRevision: 17, nativeLayoutRevision: 29, shellId: "owner"),
      .init(revision: 9, nativeRevision: 17, nativeLayoutRevision: 28, shellId: "other"),
    ]
    for state in cases { #expect(!original.isCurrent(in: state)) }
    #expect(original.isCurrent(in: .init(revision: 9, nativeRevision: 17,
      nativeLayoutRevision: 28, shellId: "owner")))
  }

  @Test("dismissal and product-only actions never become native tab commands")
  func dismissedInvocation() throws {
    let request = try JSONDecoder().decode(RadiusNativeContextMenuRequest.self,
      from: Data("{\"presentationTarget\":\"native-shell-group\",\"groupId\":\"group-2\"}".utf8))
    let invocation = RadiusNativeContextMenuInvocation(request: request, envelope: .init(
      sourceRevision: 9, sourceNativeRevision: 17, sourceNativeLayoutRevision: 28, shellId: "owner"))
    #expect(invocation.command(for: .dismissed) == nil)
    #expect(invocation.command(for: .init(action: "bookmark-tab", handledInNative: nil,
      targetGroupId: nil, targetSavedGroupId: nil, targetBookmarkFolderId: nil)) == nil)
    let command = try #require(invocation.command(for: .init(action: "new-tab-in-group", handledInNative: nil,
      targetGroupId: nil, targetSavedGroupId: nil, targetBookmarkFolderId: nil)))
    #expect(command.envelope == invocation.envelope)
    #expect(command.intent.jsonObject(envelope: command.envelope)["groupId"] as? String == "group-2")
  }

  @Test("request decoding preserves native target, stable targets, and enabled state")
  func requestDecoding() throws {
    let data = """
    {
      "appearance":"dark",
      "presentationTarget":"native-shell-tab",
      "tabId":42,
      "nativeAnchorPoint":{"x":18,"y":24},
      "items":[
        {"kind":"action","identifier":"radius.context-menu.action.pin-tab","label":"Pin","enabled":false,"action":"pin-tab"},
        {"kind":"separator"},
        {"kind":"submenu","identifier":"radius.context-menu.submenu.move-to-group","label":"Move to Group","enabled":true,"items":[
          {"kind":"action","identifier":"radius.context-menu.group.group-2","label":"Research","enabled":true,"action":"add-tab-to-group","targetGroupId":"group-2","color":"blue"}
        ]}
      ]
    }
    """.data(using: .utf8)!

    let request = try JSONDecoder().decode(RadiusNativeContextMenuRequest.self, from: data)

    #expect(request.presentationTarget == .tab)
    #expect(request.tabId == 42)
    #expect(request.nativeAnchorPoint == .init(x: 18, y: 24))
    #expect(request.items.count == 3)
    #expect(request.items[0].enabled == false)
    #expect(request.items[2].items.first?.targetGroupId == "group-2")
  }

  @Test("menu accelerators preserve displayed command modifiers")
  func accelerators() {
    let close = RadiusNativeContextMenuPresentation.keyEquivalent(
      for: "CommandOrControl+W"
    )
    let copy = RadiusNativeContextMenuPresentation.keyEquivalent(
      for: "CommandOrControl+Shift+C"
    )

    #expect(close.key == "w")
    #expect(close.modifiers == [.command])
    #expect(copy.key == "c")
    #expect(copy.modifiers == [.command, .shift])
  }

  @Test("remapped accelerators in Electron spelling keep the Option modifier")
  func electronAltAccelerator() {
    let remapped = RadiusNativeContextMenuPresentation.keyEquivalent(
      for: "Alt+Shift+Command+T"
    )

    #expect(remapped.key == "t")
    #expect(remapped.modifiers == [.command, .shift, .option])
  }

  @Test("Space submenu targets survive native decoding and response encoding")
  func spaceTargetRoundTrip() throws {
    let item = try JSONDecoder().decode(RadiusNativeContextMenuItem.self, from: Data(
      #"{"kind":"action","action":"move-group-to-space","targetSpaceId":"work"}"#.utf8
    ))
    #expect(item.targetSpaceId == "work")
    let response = RadiusNativeContextMenuResponse(action: item.action, handledInNative: nil,
      targetGroupId: nil, targetSavedGroupId: nil, targetBookmarkFolderId: nil, targetSpaceId: item.targetSpaceId)
    let decoded = try JSONDecoder().decode(RadiusNativeContextMenuResponse.self, from: JSONEncoder().encode(response))
    #expect(decoded.targetSpaceId == "work")
    #expect(decoded.action == "move-group-to-space")
    #expect(response.markingHandledInNative().targetSpaceId == "work")
  }

  @Test("semantic response encoding preserves submenu targets")
  func responseEncoding() throws {
    let response = RadiusNativeContextMenuResponse(
      action: "bookmark-tab-in-folder",
      handledInNative: nil,
      targetGroupId: nil,
      targetSavedGroupId: nil,
      targetBookmarkFolderId: "folder-7"
    )
    let json = String(decoding: try JSONEncoder().encode(response), as: UTF8.self)

    #expect(json.contains("bookmark-tab-in-folder"))
    #expect(json.contains("folder-7"))
  }

  @Test("native-handled rename response remains explicit")
  func handledRenameEncoding() throws {
    let response = RadiusNativeContextMenuResponse(
      action: "rename-tab",
      handledInNative: nil,
      targetGroupId: nil,
      targetSavedGroupId: nil,
      targetBookmarkFolderId: nil
    ).markingHandledInNative()
    let json = String(decoding: try JSONEncoder().encode(response), as: UTF8.self)

    #expect(response.handledInNative == true)
    #expect(json.contains("rename-tab"))
    #expect(json.contains("handledInNative"))
  }

  @Test("safe native menu actions route through revision-fenced shell commands")
  func nativeCommandRouting() throws {
    let tabRequest = try JSONDecoder().decode(
      RadiusNativeContextMenuRequest.self,
      from: Data("""
      {
        "presentationTarget":"native-shell-tab",
        "tabId":42,
        "items":[]
      }
      """.utf8)
    )
    let groupRequest = try JSONDecoder().decode(
      RadiusNativeContextMenuRequest.self,
      from: Data("""
      {
        "presentationTarget":"native-shell-group",
        "groupId":"group-2",
        "items":[]
      }
      """.utf8)
    )
    let envelope = RadiusNativeShellIntentEnvelope(
      commandId: "context-menu",
      sourceRevision: 1,
      sourceNativeRevision: 2,
      sourceNativeLayoutRevision: 3,
      shellId: "shell"
    )
    let tabCases = [
      ("new-tab-to-right", "new-tab-right"),
      ("duplicate-tab", "duplicate"),
      ("new-group-with-tab", "new-group"),
      ("pin-tab", "pin"),
      ("unpin-tab", "unpin"),
      ("mute-tab", "mute"),
      ("unmute-tab", "unmute"),
      ("separate-tab-from-split", "separate-split"),
      ("move-tab-left", "move-left"),
      ("move-tab-right", "move-right"),
      ("close-other-tabs", "close-others"),
      ("close-tabs-to-right", "close-to-right"),
      ("close-tab", "close"),
    ]
    for (action, command) in tabCases {
      let response = RadiusNativeContextMenuResponse(
        action: action,
        handledInNative: nil,
        targetGroupId: nil,
        targetSavedGroupId: nil,
        targetBookmarkFolderId: nil
      )
      let intent = try #require(
        RadiusNativeContextMenuCommandRouting.intent(for: response, request: tabRequest)
      )
      #expect(intent.jsonObject(envelope: envelope)["command"] as? String == command)
    }

    let groupCases = [
      ("new-tab-in-group", "new-tab-in-group"),
      ("toggle-group-collapsed", "toggle-collapsed"),
      ("pin-group", "pin-group"),
      ("unpin-group", "unpin-group"),
      ("ungroup-group", "ungroup"),
      ("close-group", "close-group"),
      ("delete-group", "close-group"),
    ]
    for (action, command) in groupCases {
      let response = RadiusNativeContextMenuResponse(
        action: action,
        handledInNative: nil,
        targetGroupId: nil,
        targetSavedGroupId: nil,
        targetBookmarkFolderId: nil
      )
      let intent = try #require(
        RadiusNativeContextMenuCommandRouting.intent(for: response, request: groupRequest)
      )
      #expect(intent.jsonObject(envelope: envelope)["command"] as? String == command)
    }

    let rendererOwnedResponse = RadiusNativeContextMenuResponse(
      action: "bookmark-tab",
      handledInNative: nil,
      targetGroupId: nil,
      targetSavedGroupId: nil,
      targetBookmarkFolderId: nil
    )
    #expect(
      RadiusNativeContextMenuCommandRouting.intent(
        for: rendererOwnedResponse,
        request: tabRequest
      ) == nil
    )
  }
}
