import AppKit
import Foundation
import XCTest

@testable import RadiusNativeTabs

final class RadiusNativeAddProjectDialogTests: XCTestCase {
  private func request(_ json: String) throws -> RadiusNativeAddProjectDialogRequest {
    try JSONDecoder().decode(RadiusNativeAddProjectDialogRequest.self, from: Data(json.utf8))
  }

  private static let mixed = #"""
    {"id":"machine:mini","name":"mini","kind":"mini","detail":"devrunner@workstation-mini.local","state":"added","machine":"mini"},
    {"id":"host:studio","name":"studio","kind":"studio","detail":"dev@workstation-studio.local","state":"available","actionLabel":"Add"},
    {"id":"host:builder","name":"builder","detail":"builder@workstation-studio.local","state":"working","message":"Installing Radius on builder (this downloads about 320 MB there)"},
    {"id":"host:workstation-default","name":"workstation-default","detail":"runner@192.0.2.10","state":"needs-terminal","message":"workstation-default wants a login typed by a person (a password, a passphrase or a code). Run this in a terminal, then come back:","command":"radius machine add workstation-default","actionLabel":"Try Again"},
    {"id":"host:old","name":"old-mini","detail":"me@old-mini.local","state":"needs-install","message":"Radius is not installed on old-mini.","actionLabel":"Install Radius"},
    {"id":"host:gone","name":"gone","detail":"me@gone.local","state":"failed","message":"Cannot reach gone: ssh: connect to host gone.local port 22: Operation timed out","actionLabel":"Try Again"}
    """#

  private func otherMac(_ machines: String = RadiusNativeAddProjectDialogTests.mixed, dark: Bool = false, extra: String = "") throws -> RadiusNativeAddProjectDialogRequest {
    try request(#"{"dark":\#(dark),"source":"other-mac","machines":[\#(machines)]\#(extra)}"#)
  }

  private static let mini = #"{"id":"machine:mini","name":"mini","kind":"mini","detail":"devrunner@workstation-mini.local","state":"added","machine":"mini"}"#

  /// What was read of a folder on mini, as the main process sends it.
  private func folders(_ path: String, _ names: [String], loading: Bool = false, error: String = "") -> String {
    let list = names.map { #""\#($0)""# }.joined(separator: ",")
    return #","folders":{"machine":"mini","path":"\#(path)","names":[\#(list)],"loading":\#(loading),"error":"\#(error)"}"#
  }

  /// What was said apart from readings of folders: the card reads a picked Mac's folders ahead, whatever comes next.
  private func decisions(_ events: [RadiusNativeAddProjectDialogEvent]) -> [RadiusNativeAddProjectDialogEvent] {
    events.filter { event in
      if case .listFolders = event { return false }
      return true
    }
  }

  @MainActor private func host(
    _ request: RadiusNativeAddProjectDialogRequest,
    size: CGSize = CGSize(width: 1000, height: 760)
  ) -> (NSWindow, NSView, RadiusNativeAddProjectDialogSession, () -> [RadiusNativeAddProjectDialogEvent]) {
    let window = NSWindow(contentRect: CGRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
    let root = NSView(frame: CGRect(origin: .zero, size: size))
    root.wantsLayer = true
    root.layer?.backgroundColor = (request.dark ? NSColor(white: 0.12, alpha: 1) : NSColor(white: 0.96, alpha: 1)).cgColor
    window.contentView = root
    final class Box { var events: [RadiusNativeAddProjectDialogEvent] = [] }
    let box = Box()
    let session = RadiusNativeAddProjectDialogSession(
      promptId: "prompt-1",
      request: request,
      rootView: root,
      overlayFrame: root.bounds
    ) { box.events.append($0) }
    return (window, root, session, { box.events })
  }

  @MainActor func testConnectRemoteHostOpensDirectlyOnHostsAndClosesWithDone() throws {
    let model = try request(#"{"source":"connect-host","machines":[]}"#)
    let (_, _, session, events) = host(model)
    XCTAssertTrue(session.present())
    let overlay = try XCTUnwrap(session.overlay)
    XCTAssertEqual(overlay.face, .addMac)
    XCTAssertEqual(overlay.debugTitle, "Connect Remote Host")
    XCTAssertEqual(overlay.debugCancelTitle, "Done")
    overlay.debugTypeTarget("build-host")
    overlay.debugPressTargetAdd()
    XCTAssertEqual(events().last, .addTarget(target: "build-host"))
    overlay.debugPressCancel()
    XCTAssertEqual(events().last, .cancel)
  }

  func testRequestDecodingIsBoundedAndForgiving() throws {
    let decoded = try otherMac()
    XCTAssertEqual(decoded.source, .otherMac)
    XCTAssertFalse(decoded.dark)
    XCTAssertEqual(decoded.machines.map(\.state), [.added, .available, .working, .needsTerminal, .needsInstall, .failed])
    XCTAssertEqual(decoded.machines[0].machine, "mini")
    XCTAssertEqual(decoded.machines[0].kind, .mini)
    XCTAssertEqual(decoded.machines[1].kind, .studio)
    XCTAssertEqual(decoded.machines[3].command, "radius machine add workstation-default")
    XCTAssertEqual(decoded.machines[1].actionLabel, "Add")
    XCTAssertNil(decoded.folders)
    XCTAssertNil(decoded.chosen)
    XCTAssertFalse(decoded.picking)

    // Nothing but what is needed has to be sent, a row without an id is dropped, and an unknown state reads as a failure.
    let sparse = try request(#"{"machines":[{"id":"","name":"x"},{"id":"host:a","name":"a","state":"something-new","kind":"mainframe"}]}"#)
    XCTAssertEqual(sparse.source, .thisMac)
    XCTAssertEqual(sparse.machines.map(\.id), ["host:a"])
    XCTAssertEqual(sparse.machines[0].state, .failed)
    // A kind of Mac not known here is drawn as a desktop; this Mac, unsaid, as a laptop.
    XCTAssertEqual(sparse.machines[0].kind, .desktop)
    XCTAssertEqual(sparse.thisMacKind, .laptop)
    XCTAssertEqual(sparse.machinesNote, "")
    XCTAssertFalse(sparse.busy)

    let long = String(repeating: "m", count: 5_000)
    let bounded = try request(#"{"machines":[{"id":"host:a","name":"a","state":"failed","message":"\#(long)"}],"folderError":"\#(long)"}"#)
    XCTAssertEqual(bounded.machines[0].message.count, 2_000)
    XCTAssertEqual(bounded.folderError.count, 2_000)

    // A folder's name is one step down: anything that would read as more is left out.
    let listed = try request(#"{"folders":{"machine":"mini","path":"/Users/dev","names":["code","","a/b","..",".","Desktop"],"loading":true}}"#)
    XCTAssertEqual(listed.folders?.machine, "mini")
    XCTAssertEqual(listed.folders?.path, "/Users/dev")
    XCTAssertEqual(listed.folders?.names, ["code", "Desktop"])
    XCTAssertEqual(listed.folders?.loading, true)
    XCTAssertEqual(listed.folders?.error, "")
    // Folders that cannot be read as such are no folders, not a card that cannot open.
    XCTAssertNil(try request(#"{"folders":"nonsense"}"#).folders)

    // The folder that was chosen: where it is and what it is called. One with no path is none.
    let chosen = try request(#"{"thisMacKind":"studio","picking":true,"chosen":{"machine":"mini","path":"/Users/dev/code/my app/"}}"#)
    XCTAssertEqual(chosen.thisMacKind, .studio)
    XCTAssertTrue(chosen.picking)
    XCTAssertEqual(chosen.chosen?.machine, "mini")
    XCTAssertEqual(chosen.chosen?.name, "my app")
    XCTAssertEqual(try request(#"{"chosen":{"machine":"","path":"/"}}"#).chosen?.name, "/")
    XCTAssertNil(try request(#"{"chosen":{"machine":"mini","path":""}}"#).chosen)
    XCTAssertNil(try request(#"{"chosen":7}"#).chosen)
  }

  func testEventsEncodeAsActionsWithTheirArguments() throws {
    func json(_ event: RadiusNativeAddProjectDialogEvent) throws -> [String: String] {
      try JSONDecoder().decode([String: String].self, from: JSONEncoder().encode(event))
    }
    XCTAssertEqual(try json(.cancel), ["action": "cancel"])
    XCTAssertEqual(try json(.chooseLocalFolder), ["action": "choose-local-folder"])
    XCTAssertEqual(try json(.addMachine(id: "host:studio")), ["action": "add-machine", "id": "host:studio"])
    XCTAssertEqual(try json(.addTarget(target: "me@host")), ["action": "add-target", "target": "me@host"])
    XCTAssertEqual(
      try json(.listFolders(machine: "mini", path: "/Users/dev/code")),
      ["action": "list-folders", "machine": "mini", "path": "/Users/dev/code"]
    )
    XCTAssertEqual(
      try json(.chooseRemoteFolder(machine: "mini", folder: "~/code")),
      ["action": "choose-remote-folder", "machine": "mini", "folder": "~/code"]
    )
    XCTAssertEqual(try json(.clearFolder), ["action": "clear-folder"])
    XCTAssertEqual(try json(.createProject(name: "My app")), ["action": "create-project", "name": "My app"])
    // Only a cancel takes the card away by itself: everything else is answered by whoever opened it.
    XCTAssertTrue(RadiusNativeAddProjectDialogEvent.cancel.closesDialog)
    for event in [
      RadiusNativeAddProjectDialogEvent.chooseLocalFolder, .addMachine(id: "x"), .addTarget(target: "x"),
      .listFolders(machine: "m", path: ""), .chooseRemoteFolder(machine: "m", folder: ""), .clearFolder,
      .createProject(name: ""),
    ] {
      XCTAssertFalse(event.closesDialog, "\(event)")
    }
  }

  func testTypedTargetsAreOneWordThatSshWouldNotReadAsAnOption() {
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    XCTAssertEqual(Presentation.usableTarget("  me@studio.local "), "me@studio.local")
    XCTAssertEqual(Presentation.usableTarget("studio:2222"), "studio:2222")
    XCTAssertNil(Presentation.usableTarget(""))
    XCTAssertNil(Presentation.usableTarget("   "))
    XCTAssertNil(Presentation.usableTarget("-oProxyCommand=evil"))
    XCTAssertNil(Presentation.usableTarget("me@host extra"))
  }

  func testThePlaceIsOneOfThePersonsMacsAndAMacJustAddedIsKnownAsSuch() throws {
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    let before = try otherMac().machines
    XCTAssertEqual(Presentation.addedMachines(before), ["mini"])
    let after = try otherMac(#"""
      {"id":"machine:mini","name":"mini","detail":"","state":"added","machine":"mini"},
      {"id":"host:studio","name":"studio","detail":"","state":"added","machine":"studio"},
      {"id":"host:studio-lan","name":"studio-lan","detail":"","state":"added","machine":"studio"}
      """#).machines
    // The same Mac under two names in the ssh config is one Mac to pick.
    XCTAssertEqual(Presentation.addedMachines(after), ["mini", "studio"])
    // A host the person added while the card was open; one that only appears already added is not that.
    XCTAssertEqual(Presentation.newlyAdded(previous: before, next: after), "studio")
    XCTAssertNil(Presentation.newlyAdded(previous: after, next: after))
    XCTAssertNil(Presentation.newlyAdded(previous: [], next: after))
    // What is picked stays while it is there; a Mac removed elsewhere leaves this Mac.
    XCTAssertEqual(Presentation.place(.machine("studio"), among: after), .machine("studio"))
    XCTAssertEqual(Presentation.place(.machine("studio"), among: before), .thisMac)
    XCTAssertEqual(Presentation.place(.thisMac, among: after), .thisMac)
  }

  func testFoldersAreWalkedByTheirPaths() {
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    XCTAssertEqual(Presentation.parent(of: "/Users/dev/code"), "/Users/dev")
    XCTAssertEqual(Presentation.parent(of: "/Users/"), "/")
    XCTAssertEqual(Presentation.parent(of: "/Users"), "/")
    XCTAssertNil(Presentation.parent(of: "/"))
    XCTAssertNil(Presentation.parent(of: ""))
    XCTAssertEqual(Presentation.child(of: "/Users/dev", named: "my code"), "/Users/dev/my code")
    XCTAssertEqual(Presentation.child(of: "/", named: "Users"), "/Users")
  }

  func testEveryKindOfMacHasAPictureOfItsOwnDrawnAsOneSet() throws {
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    let kinds = [RadiusNativeAddProjectComputerKind.laptop, .mini, .studio, .pro, .desktop]
    var drawn: [Data] = []
    for kind in kinds {
      let image = kind.image
      // One size, and coloured by whoever shows it, like the card's other pictures.
      XCTAssertEqual(image.size, CGSize(width: 18, height: 16), "\(kind)")
      XCTAssertTrue(image.isTemplate, "\(kind)")
      drawn.append(try XCTUnwrap(image.tiffRepresentation))
      XCTAssertNotNil(Presentation.picture(named: kind.pictureName))
    }
    XCTAssertEqual(Set(drawn).count, kinds.count, "each kind looks like itself")
    XCTAssertEqual(RadiusNativeAddProjectComputerKind.mini.pictureName, "computer:mini")
    // The card's other pictures are the system's, by their names; a name that is nothing is no picture.
    XCTAssertNotNil(Presentation.picture(named: "plus"))
    XCTAssertNil(Presentation.picture(named: "computer:mainframe"))
  }

  func testCopyPutsTheCommandOnThePasteboardItIsGiven() {
    let pasteboard = NSPasteboard.withUniqueName()
    defer { pasteboard.releaseGlobally() }
    RadiusNativeAddProjectDialogPresentation.copy("radius machine add 'my host'", to: pasteboard)
    XCTAssertEqual(pasteboard.string(forType: .string), "radius machine add 'my host'")
  }

  @MainActor func testAButtonSaysItsWordsOnceHoweverOftenItIsRedrawn() {
    // What draws the words is also what AppKit reads the title back from: a button that
    // rebuilt its words from its title grew a chevron every time the pointer crossed it.
    let button = RadiusNativeAddProjectDialogButton(frame: CGRect(x: 0, y: 0, width: 120, height: 24))
    button.kind = .inline
    button.symbol = "chevron.down"
    button.title = "this Mac"
    let width = button.preferredWidth
    for _ in 0..<5 {
      button.debugHover(true)
      button.debugHover(false)
      button.dark.toggle()
    }
    XCTAssertEqual(button.title, "this Mac")
    XCTAssertEqual(button.debugDrawnTitle, "this Mac")
    XCTAssertEqual(button.preferredWidth, width)
    // The chevron is a picture after the words, one of it.
    XCTAssertNotNil(button.image)
    XCTAssertEqual(button.imagePosition, .imageTrailing)
    button.title = "mini"
    XCTAssertEqual(button.debugDrawnTitle, "mini")
  }

  @MainActor func testAProjectIsMadeOfAFolderOnThisMacOrOfANameAlone() throws {
    typealias Style = RadiusNativeAddProjectDialogStyle
    func sent(_ extra: String = "") throws -> RadiusNativeAddProjectDialogRequest {
      try request(#"{"source":"this-mac"\#(extra)}"#)
    }
    let (window, root, session, events) = host(try sent())
    XCTAssertTrue(session.present())
    let overlay = try XCTUnwrap(session.overlay)
    XCTAssertTrue(overlay.superview === root)
    XCTAssertEqual(overlay.face, .project)
    XCTAssertEqual(overlay.place, .thisMac)
    XCTAssertEqual(overlay.debugTitle, "Create project")
    XCTAssertEqual(overlay.debugNamePlaceholder, "Project name")
    XCTAssertTrue(overlay.debugQuestionShown)
    XCTAssertFalse(overlay.debugChosenShown)
    XCTAssertEqual(overlay.debugPlaceButton.title, "this Mac")
    XCTAssertEqual(overlay.debugChooseButton.title, "Add")
    XCTAssertEqual(overlay.debugCancelTitle, "Cancel")
    XCTAssertTrue(overlay.debugCreateShown)
    XCTAssertFalse(overlay.debugUseShown)
    XCTAssertEqual(overlay.debugCardFrame.width, Style.width)
    XCTAssertEqual(overlay.debugCardFrame.height, Style.projectHeight)
    XCTAssertEqual(overlay.debugCardFrame.midX, root.bounds.midX, accuracy: 1)
    // What lights up under the pointer on the place stays clear of the words before it, by more than a hair
    // and less than a second word space.
    let gap = overlay.debugPlaceMinX - overlay.debugLeadTextMaxX
    XCTAssertGreaterThanOrEqual(gap, 2)
    XCTAssertLessThanOrEqual(gap, 4)

    // With no folder and no name there is nothing to make a project of.
    XCTAssertFalse(overlay.debugCreateEnabled)
    overlay.debugPressCreate()
    XCTAssertEqual(events(), [])
    // A name alone is enough: the project gets a folder of its own, as a chat outside any project does.
    overlay.debugTypeName("  Notes ")
    XCTAssertTrue(overlay.debugCreateEnabled)
    overlay.debugPressCreate()
    XCTAssertEqual(events(), [.createProject(name: "Notes")])
    XCTAssertTrue(session.isVisible, "whoever opened the card takes it away")
    overlay.debugTypeName("   ")
    XCTAssertFalse(overlay.debugCreateEnabled)

    // "Add" opens the folder picker over the card. Until it is closed the button says so and nothing else starts.
    overlay.debugPressChoose()
    XCTAssertEqual(events().last, .chooseLocalFolder)
    XCTAssertTrue(session.isVisible)
    XCTAssertTrue(session.update(try sent(#","picking":true"#)))
    XCTAssertEqual(overlay.debugChooseButton.title, "Opening…")
    XCTAssertFalse(overlay.debugChooseButton.isEnabled)
    XCTAssertFalse(overlay.debugPlaceButton.isEnabled)
    overlay.debugTypeName("Notes")
    XCTAssertFalse(overlay.debugCreateEnabled)
    let count = events().count
    overlay.debugPressChoose()
    overlay.debugPressPlace()
    overlay.debugPressCreate()
    XCTAssertEqual(events().count, count)
    XCTAssertNil(overlay.debugMenu)
    // The picker was cancelled: the card is as it was.
    XCTAssertTrue(session.update(try sent()))
    XCTAssertEqual(overlay.debugChooseButton.title, "Add")
    XCTAssertTrue(overlay.debugQuestionShown)

    // A folder was chosen: it stands on the card in place of the question, and names the project unless a name is typed.
    overlay.debugTypeName("")
    XCTAssertTrue(session.update(try sent(#","chosen":{"machine":"","path":"/Users/me/code/browser-use"}"#)))
    XCTAssertFalse(overlay.debugQuestionShown)
    XCTAssertTrue(overlay.debugChosenShown)
    XCTAssertEqual(overlay.debugChosenName, "browser-use")
    XCTAssertEqual(overlay.debugChosenPlace, "", "a folder on this Mac needs no Mac said beside it")
    XCTAssertEqual(overlay.debugNamePlaceholder, "browser-use")
    XCTAssertEqual(overlay.debugCardFrame.height, Style.frameHeight + Style.projectHeaderHeight + Style.chosenBoxHeight)
    XCTAssertTrue(overlay.debugCreateEnabled)
    overlay.debugPressCreate()
    XCTAssertEqual(events().last, .createProject(name: ""))
    overlay.debugTypeName(" My app ")
    overlay.debugPressCreate()
    XCTAssertEqual(events().last, .createProject(name: "My app"))
    // No second folder is asked for while one stands there.
    let after = events().count
    overlay.debugPressChoose()
    XCTAssertEqual(events().count, after)

    // Taking the folder away brings the question back; the name that was typed stays.
    overlay.debugPressClear()
    XCTAssertEqual(events().last, .clearFolder)
    XCTAssertTrue(session.update(try sent()))
    XCTAssertTrue(overlay.debugQuestionShown)
    XCTAssertTrue(overlay.debugCreateEnabled, "the name is still there")
    XCTAssertEqual(overlay.debugNamePlaceholder, "Project name")

    XCTAssertTrue(session.dismiss())
    XCTAssertFalse(session.isVisible)
    XCTAssertFalse(window.isVisible)
  }

  @MainActor func testCancelCloseAndBeingTakenAwayAreEachSaidOnce() throws {
    let (_, _, session, events) = host(try request(#"{"source":"this-mac"}"#))
    XCTAssertTrue(session.present())
    session.overlay?.debugPressCancel()
    XCTAssertEqual(events(), [.cancel])
    XCTAssertFalse(session.isVisible)
    XCTAssertFalse(session.dismiss(notify: .cancel))
    XCTAssertFalse(session.update(try request(#"{"source":"this-mac"}"#)))
    XCTAssertEqual(events(), [.cancel])

    // The close button closes from wherever the card is, where Back only goes back.
    let (_, _, closed, closedEvents) = host(try otherMac())
    XCTAssertTrue(closed.present())
    closed.overlay?.showAddMac()
    closed.overlay?.debugPressClose()
    XCTAssertEqual(decisions(closedEvents()), [.cancel])
    XCTAssertFalse(closed.isVisible)

    // Taken away by the window (a Space change): reported as a cancel.
    let (_, _, taken, takenEvents) = host(try request(#"{"source":"this-mac"}"#))
    XCTAssertTrue(taken.present())
    XCTAssertTrue(taken.dismiss(notify: .cancel))
    XCTAssertEqual(takenEvents(), [.cancel])
    // Hidden by whoever opened it: not a word.
    let (_, _, hidden, hiddenEvents) = host(try request(#"{"source":"this-mac"}"#))
    XCTAssertTrue(hidden.present())
    XCTAssertTrue(hidden.dismiss())
    XCTAssertEqual(hiddenEvents(), [])
  }

  @MainActor func testTheMenuOnThePlaceIsTheWholeChoiceOfWhereWithAPictureOfEachMac() throws {
    let two = RadiusNativeAddProjectDialogTests.mixed + #","# + #"{"id":"host:studio-added","name":"workstation-primary","kind":"studio","detail":"","state":"added","machine":"workstation-primary"}"#
    func sent(_ machines: String, extra: String = "") throws -> RadiusNativeAddProjectDialogRequest {
      try request(#"{"source":"this-mac","thisMacKind":"laptop","machines":[\#(machines)]\#(extra)}"#)
    }
    // With no other Mac yet, the menu is this Mac and the way to add one.
    let (_, _, lone, _) = host(try sent(""))
    XCTAssertTrue(lone.present())
    XCTAssertEqual(lone.overlay?.debugMenuTitles, ["✓ This Mac <computer:laptop>", "Add a Mac… <plus>"])

    let (_, _, session, events) = host(try sent(two))
    XCTAssertTrue(session.present())
    let overlay = try XCTUnwrap(session.overlay)
    // This Mac, the person's other Macs by name, and adding one, each with the picture of what it is.
    // Hosts that are not theirs yet are not in it.
    XCTAssertEqual(overlay.debugMenuTitles, [
      "✓ This Mac <computer:laptop>", "[Other Macs]", "mini <computer:mini>", "workstation-primary <computer:studio>", "Add a Mac… <plus>",
    ])
    let height = overlay.debugCardFrame.height

    // The menu opens under the place, inside the window, and the keyboard walks it: headers are stepped over.
    XCTAssertNil(overlay.debugMenu)
    overlay.debugPressPlace()
    let menu = try XCTUnwrap(overlay.debugMenu)
    overlay.layoutSubtreeIfNeeded()
    XCTAssertTrue(overlay.bounds.contains(menu.frame))
    XCTAssertGreaterThanOrEqual(menu.frame.minY, overlay.convert(overlay.debugPlaceButton.bounds, from: overlay.debugPlaceButton).maxY)
    XCTAssertNil(menu.highlighted)
    XCTAssertTrue(overlay.debugKey(125))
    XCTAssertEqual(menu.highlighted.map { menu.items[$0].id }, "this-mac")
    XCTAssertTrue(overlay.debugKey(125))
    XCTAssertEqual(menu.highlighted.map { menu.items[$0].id }, "machine:mini")
    XCTAssertTrue(overlay.debugKey(126))
    XCTAssertTrue(overlay.debugKey(126))
    XCTAssertEqual(menu.highlighted.map { menu.items[$0].id }, "add-mac", "up from the top goes round to the bottom")
    XCTAssertTrue(overlay.debugKey(125))
    XCTAssertTrue(overlay.debugKey(125))
    // What the Macs are is learned while the menu is open: it is drawn again where it was.
    let learned = two.replacingOccurrences(of: #""name":"mini","kind":"mini""#, with: #""name":"mini","kind":"laptop""#)
    XCTAssertTrue(session.update(try sent(learned)))
    let redrawn = try XCTUnwrap(overlay.debugMenu)
    XCTAssertEqual(redrawn.items.first { $0.id == "machine:mini" }?.symbol, "computer:laptop")
    XCTAssertEqual(redrawn.highlighted.map { redrawn.items[$0].id }, "machine:mini")
    // Return picks what is lit. Picking a Mac changes the sentence, not the card.
    XCTAssertTrue(overlay.debugKey(36))
    XCTAssertNil(overlay.debugMenu)
    XCTAssertEqual(overlay.place, .machine("mini"))
    XCTAssertEqual(overlay.face, .project)
    XCTAssertEqual(overlay.debugPlaceButton.title, "mini")
    XCTAssertEqual(overlay.debugTitle, "Create project")
    XCTAssertEqual(overlay.debugCardFrame.height, height)
    XCTAssertEqual(overlay.debugMenuTitles[2], "✓ mini <computer:laptop>")
    // Its home folder is read at once, so its folders are there when they are asked for.
    XCTAssertEqual(events(), [.listFolders(machine: "mini", path: "")])

    // Escape closes the menu and leaves the card; pressing the place again closes it too.
    overlay.debugPressPlace()
    XCTAssertNotNil(overlay.debugMenu)
    XCTAssertTrue(overlay.debugKey(53))
    XCTAssertNil(overlay.debugMenu)
    XCTAssertTrue(session.isVisible)
    overlay.debugPressPlace()
    overlay.debugPressPlace()
    XCTAssertNil(overlay.debugMenu)
    XCTAssertEqual(events().count, 1)

    // A Mac that is not one of theirs cannot be picked.
    overlay.choose(.machine("studio"))
    XCTAssertEqual(overlay.place, .thisMac)
    // An update from the main process does not move the person.
    overlay.choose(.machine("workstation-primary"))
    XCTAssertTrue(session.update(try sent(two)))
    XCTAssertEqual(overlay.place, .machine("workstation-primary"))
    // The Mac that was picked was removed elsewhere: back to this Mac.
    XCTAssertTrue(session.update(try sent("")))
    XCTAssertEqual(overlay.place, .thisMac)
    // Nothing was decided: only the two Macs that were picked were read ahead, each once.
    XCTAssertEqual(events(), [.listFolders(machine: "mini", path: ""), .listFolders(machine: "workstation-primary", path: "")])

    // Opened for another Mac: the first of them is picked; with none, it opens on adding one.
    let (_, _, other, _) = host(try otherMac())
    XCTAssertTrue(other.present())
    XCTAssertEqual(other.overlay?.place, .machine("mini"))
    XCTAssertEqual(other.overlay?.face, .project)
    let (_, _, none, _) = host(try request(#"{"source":"other-mac","machines":[]}"#))
    XCTAssertTrue(none.present())
    XCTAssertEqual(none.overlay?.face, .addMac)
  }

  @MainActor func testTheMenuScrollsWhenItIsTallerThanTheWindowAndIsReadAndPressedByAssistiveSoftware() throws {
    let macs = (0..<14).map { #"{"id":"machine:m\#($0)","name":"mac-\#($0)","kind":"mini","detail":"","state":"added","machine":"mac-\#($0)"}"# }
      .joined(separator: ",")
    let size = CGSize(width: 900, height: RadiusNativeAddProjectDialogStyle.minimumWindowHeight)
    let (_, _, session, events) = host(try request(#"{"source":"this-mac","machines":[\#(macs)]}"#), size: size)
    XCTAssertTrue(session.present())
    let overlay = try XCTUnwrap(session.overlay)
    overlay.debugPressPlace()
    let menu = try XCTUnwrap(overlay.debugMenu)
    overlay.layoutSubtreeIfNeeded()
    menu.layoutSubtreeIfNeeded()
    // Fourteen Macs make a menu taller than the shortest window: it is kept inside the window, and scrolls.
    XCTAssertGreaterThan(menu.preferredSize.height, size.height)
    XCTAssertTrue(overlay.bounds.insetBy(dx: 7, dy: 7).contains(menu.frame), "\(menu.frame)")
    let last = menu.items.count - 1
    XCTAssertFalse(menu.debugVisible.contains(menu.debugFrame(of: last)))
    // What is out of sight is brought into it by going to it: up from the top goes round to the bottom, and back.
    XCTAssertTrue(overlay.debugKey(126))
    XCTAssertEqual(menu.highlighted, last)
    XCTAssertTrue(menu.debugVisible.contains(menu.debugFrame(of: last)))
    XCTAssertFalse(menu.debugVisible.contains(menu.debugFrame(of: 0)))
    XCTAssertTrue(overlay.debugKey(125))
    XCTAssertEqual(menu.highlighted, 0)
    XCTAssertTrue(menu.debugVisible.contains(menu.debugFrame(of: 0)))
    // The first Mac comes into sight with the words over its group.
    XCTAssertTrue(overlay.debugKey(125))
    XCTAssertTrue(menu.debugVisible.contains(menu.debugFrame(of: 1)))

    // The menu moves under a pointer that stays put: what is lit is the choice under the pointer now,
    // not the one that was there before. While the keyboard walks the menu, what is lit is the keyboard's.
    menu.debugScroll(to: 0, pointer: CGPoint(x: -50, y: -50))
    let pointer = menu.debugCentre(of: 3)
    menu.debugPoint(at: pointer)
    XCTAssertEqual(menu.highlighted, 3)
    menu.debugScroll(to: RadiusNativeAddProjectMenuView.rowHeight * 2, pointer: pointer)
    XCTAssertEqual(menu.highlighted, 5)
    XCTAssertTrue(overlay.debugKey(125))
    XCTAssertEqual(menu.highlighted, 6)
    menu.debugScroll(to: 0, pointer: pointer)
    XCTAssertEqual(menu.highlighted, 6, "the keyboard's choice is not taken from it by the menu scrolling")
    // A pointer that is off the menu changes nothing.
    menu.debugPoint(at: pointer)
    menu.debugScroll(to: 0, pointer: CGPoint(x: -50, y: -50))
    XCTAssertEqual(menu.highlighted, 3)
    XCTAssertTrue(overlay.debugKey(126))
    XCTAssertTrue(overlay.debugKey(126))
    XCTAssertTrue(overlay.debugKey(126))
    XCTAssertEqual(menu.highlighted, last)

    // Each choice is there for assistive software by its name, with which one is in force; the words over a group are words.
    XCTAssertEqual(Array(menu.debugAccessibleLines.prefix(3)), ["item:This Mac ✓", "words:Other Macs", "item:mac-0"])
    XCTAssertEqual(menu.debugAccessibleLines.last, "item:Add a Mac…")
    XCTAssertEqual(menu.debugAccessibleLines.count, menu.items.count)
    // A choice can be pressed there, with what pressing it does; words cannot.
    XCTAssertFalse(menu.debugPressAccessible(1))
    XCTAssertNotNil(overlay.debugMenu)
    XCTAssertTrue(menu.debugPressAccessible(3))
    XCTAssertEqual(overlay.place, .machine("mac-1"))
    XCTAssertNil(overlay.debugMenu)
    overlay.debugPressPlace()
    let again = try XCTUnwrap(overlay.debugMenu)
    XCTAssertEqual(again.debugAccessibleLines[3], "item:mac-1 ✓")
    XCTAssertEqual(again.debugAccessibleLines[0], "item:This Mac")
    XCTAssertTrue(again.debugPressAccessible(last))
    XCTAssertEqual(overlay.face, .addMac)
    XCTAssertEqual(decisions(events()), [])
  }

  @MainActor func testAddingAMacListsHostsAndComesBackWithTheOneThatWasAdded() throws {
    let (_, _, session, events) = host(try request(#"{"source":"this-mac","machines":[\#(RadiusNativeAddProjectDialogTests.mixed)]}"#))
    XCTAssertTrue(session.present())
    let overlay = try XCTUnwrap(session.overlay)
    overlay.showAddMac()
    XCTAssertEqual(overlay.face, .addMac)
    XCTAssertEqual(overlay.debugTitle, "Add a Mac")
    XCTAssertEqual(overlay.debugCancelTitle, "Back")
    XCTAssertFalse(overlay.debugCreateShown)
    XCTAssertFalse(overlay.debugUseShown)
    XCTAssertFalse(overlay.debugQuestionShown)
    XCTAssertEqual(overlay.debugRowCount, 6)

    // A row that has something to say is taller than one that does not, and the list scrolls past its cap.
    XCTAssertEqual(overlay.debugRowFrame(0).height, RadiusNativeAddProjectDialogStyle.rowMinHeight)
    XCTAssertGreaterThan(overlay.debugRowFrame(3).height, overlay.debugRowFrame(2).height)
    XCTAssertGreaterThan(overlay.debugRowFrame(2).height, overlay.debugRowFrame(1).height)
    XCTAssertEqual(overlay.debugListFrame.height, RadiusNativeAddProjectDialogStyle.listMaxHeight)
    XCTAssertTrue(overlay.bounds.contains(overlay.debugCardFrame))

    overlay.debugPressRowAction(1)
    overlay.debugPressRowAction(4)
    XCTAssertEqual(events(), [.addMachine(id: "host:studio"), .addMachine(id: "host:old")])

    // A typed destination is sent once and the field is emptied; nothing usable sends nothing.
    overlay.debugPressTargetAdd()
    overlay.debugTypeTarget("-oProxyCommand=evil")
    overlay.debugPressTargetAdd()
    XCTAssertEqual(events().count, 2, "nothing usable was typed, so nothing was sent")
    overlay.debugTypeTarget(" me@new-mac.local ")
    overlay.debugPressTargetAdd()
    XCTAssertEqual(events().last, .addTarget(target: "me@new-mac.local"))
    XCTAssertEqual(events().count, 3)

    // While a host is being added nothing moves: what is being typed is still there.
    overlay.debugTypeTarget("half-typed")
    let working = RadiusNativeAddProjectDialogTests.mixed.replacingOccurrences(of: #""state":"available","actionLabel":"Add""#, with: #""state":"working""#)
    XCTAssertTrue(session.update(try request(#"{"source":"this-mac","machines":[\#(working)]}"#)))
    XCTAssertEqual(overlay.face, .addMac)
    // It was added: the card is back at the question with that Mac picked, without a click.
    let added = RadiusNativeAddProjectDialogTests.mixed.replacingOccurrences(of: #""state":"available","actionLabel":"Add""#, with: #""state":"added","machine":"studio""#)
    XCTAssertTrue(session.update(try request(#"{"source":"this-mac","machines":[\#(added)]}"#)))
    XCTAssertEqual(overlay.face, .project)
    XCTAssertEqual(overlay.place, .machine("studio"))
    XCTAssertEqual(overlay.debugPlaceButton.title, "studio")
    XCTAssertEqual(overlay.debugMenuTitles, [
      "This Mac <computer:laptop>", "[Other Macs]", "mini <computer:mini>", "✓ studio <computer:studio>", "Add a Mac… <plus>",
    ])

    // Back from adding is back to the question as it was; a row that is already theirs picks that Mac.
    overlay.showAddMac()
    overlay.debugPressTargetAdd()
    XCTAssertEqual(events().last, .addTarget(target: "half-typed"), "the typed destination survived the updates")
    overlay.debugPressCancel()
    XCTAssertEqual(overlay.face, .project)
    XCTAssertEqual(overlay.place, .machine("studio"))
    XCTAssertTrue(session.isVisible)
    overlay.showAddMac()
    overlay.debugSelectRow(0)
    XCTAssertEqual(overlay.face, .project)
    XCTAssertEqual(overlay.place, .machine("mini"))
    XCTAssertEqual(decisions(events()).count, 4)
    // The Mac that was added, and the one that was picked from the list, were each read ahead.
    XCTAssertEqual(events().filter { !decisions([$0]).contains($0) }, [.listFolders(machine: "studio", path: ""), .listFolders(machine: "mini", path: "")])
  }

  @MainActor func testAFolderOnAnotherMacIsChosenByWalkingItsFolders() throws {
    typealias Style = RadiusNativeAddProjectDialogStyle
    let mini = RadiusNativeAddProjectDialogTests.mini
    func sent(_ extra: String = "") throws -> RadiusNativeAddProjectDialogRequest { try otherMac(mini, extra: extra) }
    let (_, _, session, events) = host(try sent())
    XCTAssertTrue(session.present())
    let overlay = try XCTUnwrap(session.overlay)
    XCTAssertEqual(overlay.place, .machine("mini"))
    XCTAssertEqual(overlay.debugPlaceButton.title, "mini")
    // The Mac that is picked has its home folder read as the card comes up: before it is asked for.
    XCTAssertEqual(events(), [.listFolders(machine: "mini", path: "")])

    // The same button as on this Mac: here it opens that Mac's folders, starting at its home folder.
    overlay.debugPressChoose()
    XCTAssertEqual(overlay.face, .folders)
    XCTAssertEqual(overlay.debugTitle, "Choose a folder on mini")
    XCTAssertEqual(overlay.debugCancelTitle, "Back")
    XCTAssertTrue(overlay.debugUseShown)
    XCTAssertFalse(overlay.debugCreateShown)
    XCTAssertEqual(events().count, 2)
    // Nothing is known yet. For a moment the card only waits; said so once it has been a while.
    XCTAssertEqual(overlay.debugFolderNote, "")
    XCTAssertFalse(overlay.debugWaitShown)
    XCTAssertFalse(overlay.debugUseEnabled, "there is no folder yet to use")
    XCTAssertFalse(overlay.debugUpEnabled)
    overlay.debugLetWaitShow()
    XCTAssertEqual(overlay.debugFolderNote, "Reading the folders on mini…")
    let height = overlay.debugCardFrame.height

    XCTAssertTrue(session.update(try sent(folders("/Users/dev", ["code", "Desktop", "Documents"]))))
    XCTAssertEqual(overlay.debugPath, "/Users/dev")
    XCTAssertEqual(overlay.debugFolderNames, ["code", "Desktop", "Documents"])
    XCTAssertEqual(overlay.debugFolderNote, "")
    XCTAssertTrue(overlay.debugUseEnabled)
    XCTAssertTrue(overlay.debugUpEnabled)
    XCTAssertFalse(overlay.debugWaitShown, "the wait is over")
    XCTAssertEqual(overlay.debugCardFrame.height, height, "walking folders does not resize the card")

    // Into a folder, and up out of one.
    overlay.debugOpenFolder(0)
    XCTAssertEqual(events().last, .listFolders(machine: "mini", path: "/Users/dev/code"))
    // While it is read the last folder's stay as they are: a reading that is over in a moment greys nothing out.
    XCTAssertTrue(session.update(try sent(folders("/Users/dev", ["code", "Desktop", "Documents"], loading: true))))
    XCTAssertEqual(overlay.debugFolderNames.count, 3)
    XCTAssertFalse(overlay.debugFoldersDimmed)
    XCTAssertTrue(overlay.debugUseEnabled)
    // One that goes on is shown as a wait: the folders dim, and still nothing jumps.
    overlay.debugLetWaitShow()
    XCTAssertTrue(overlay.debugFoldersDimmed)
    XCTAssertEqual(overlay.debugFolderNames.count, 3)
    // Somewhere else can be gone to meanwhile: the last place asked for is the one that is shown.
    overlay.debugOpenFolder(1)
    XCTAssertEqual(events().last, .listFolders(machine: "mini", path: "/Users/dev/Desktop"))
    overlay.debugOpenFolder(0)
    XCTAssertTrue(session.update(try sent(folders("/Users/dev/code", []))))
    XCTAssertFalse(overlay.debugFoldersDimmed)
    XCTAssertEqual(overlay.debugPath, "/Users/dev/code")
    XCTAssertEqual(overlay.debugFolderNote, "No folders in here.")
    overlay.debugPressUp()
    XCTAssertEqual(events().last, .listFolders(machine: "mini", path: "/Users/dev"))

    // A typed path is gone to with Return; one that is not there is said under the list,
    // with what was shown left as it was, until the person types again.
    overlay.debugTypePath("  ~/nope ", go: true)
    XCTAssertEqual(events().last, .listFolders(machine: "mini", path: "~/nope"))
    let missing = "There is no folder ~/nope on mini that can be opened."
    XCTAssertTrue(session.update(try sent(folders("/Users/dev/code", [], loading: true))))
    XCTAssertTrue(session.update(try sent(folders("/Users/dev/code", [], error: missing))))
    XCTAssertEqual(overlay.debugNote, missing)
    XCTAssertEqual(overlay.debugPath, "  ~/nope ", "what was typed is still there to be put right")
    overlay.debugTypePath("~/code")
    XCTAssertEqual(overlay.debugNote, "")

    // A path that reads another way to the folder already shown is read and answered like any other:
    // the field then says the folder as it is really named, which is the one that can be used.
    overlay.debugTypePath("/Users/dev/code/sub/..", go: true)
    XCTAssertTrue(session.update(try sent(folders("/Users/dev/code", [], loading: true))))
    XCTAssertEqual(overlay.debugPath, "/Users/dev/code/sub/..")
    XCTAssertTrue(session.update(try sent(folders("/Users/dev/code", []))))
    XCTAssertEqual(overlay.debugPath, "/Users/dev/code")
    // An update about something else leaves what is being typed alone.
    overlay.debugTypePath("/Users/dev/co")
    XCTAssertTrue(session.update(try sent(folders("/Users/dev/code", []))))
    XCTAssertEqual(overlay.debugPath, "/Users/dev/co")

    // The folder that is used is what is in the field: here the one that was typed, trimmed.
    overlay.debugTypePath(" ~/code/app ")
    overlay.debugPressUse()
    XCTAssertEqual(events().last, .chooseRemoteFolder(machine: "mini", folder: "~/code/app"))
    XCTAssertTrue(session.isVisible, "the card stays while the folder is checked")
    // It is being checked: nothing can be pressed twice, and there is no going back to choose
    // something else behind the check's back. Closing the card is still there. A check that is
    // over in a moment shows none of this; one that goes on says so.
    XCTAssertTrue(session.update(try sent(folders("/Users/dev/code", []) + #","busy":true"#)))
    XCTAssertEqual(overlay.debugNote, "")
    XCTAssertTrue(overlay.debugUseEnabled)
    XCTAssertFalse(overlay.debugFoldersDimmed)
    let early = events().count
    overlay.debugPressUse()
    overlay.debugPressCancel()
    XCTAssertEqual(overlay.face, .folders)
    XCTAssertEqual(events().count, early, "shown or not, a check in flight is not started twice or walked away from")
    overlay.debugLetWaitShow()
    XCTAssertEqual(overlay.debugNote, "Checking the folder…")
    XCTAssertFalse(overlay.debugUseEnabled)
    XCTAssertFalse(overlay.debugCancelEnabled)
    let count = events().count
    overlay.debugPressUse()
    overlay.debugPressUp()
    overlay.debugPressCancel()
    XCTAssertTrue(overlay.debugKey(53))
    XCTAssertEqual(overlay.face, .folders)
    XCTAssertEqual(events().count, count)
    // It could not be used: said, and it can be tried again.
    let refused = "There is no folder /Users/dev/code/app on mini."
    XCTAssertTrue(session.update(try sent(folders("/Users/dev/code", []) + #","folderError":"\#(refused)""#)))
    XCTAssertEqual(overlay.debugNote, refused)
    XCTAssertTrue(overlay.debugUseEnabled)
    XCTAssertTrue(overlay.debugCancelEnabled)

    // With nothing typed over it, the folder that is used is the one being looked at.
    XCTAssertTrue(session.update(try sent(folders("/Users/dev", ["code"], loading: true))))
    XCTAssertTrue(session.update(try sent(folders("/Users/dev", ["code"]))))
    XCTAssertEqual(overlay.debugPath, "/Users/dev")
    overlay.debugPressUse()
    XCTAssertEqual(events().last, .chooseRemoteFolder(machine: "mini", folder: "/Users/dev"))

    // It can be used: the card is back at the project with the folder standing on it and the Mac said beside it.
    let chosen = #","chosen":{"machine":"mini","path":"/Users/dev/code/browser-use"}"#
    XCTAssertTrue(session.update(try sent(folders("/Users/dev", ["code"]) + chosen)))
    XCTAssertEqual(overlay.face, .project)
    XCTAssertTrue(overlay.debugChosenShown)
    XCTAssertEqual(overlay.debugChosenName, "browser-use")
    XCTAssertEqual(overlay.debugChosenPlace, "mini")
    XCTAssertEqual(overlay.debugNamePlaceholder, "browser-use")
    XCTAssertEqual(overlay.debugCardFrame.height, Style.frameHeight + Style.projectHeaderHeight + Style.chosenBoxHeight)
    overlay.debugPressCreate()
    XCTAssertEqual(events().last, .createProject(name: ""))
    // Taken away again: the question is back, still about that Mac.
    overlay.debugPressClear()
    XCTAssertEqual(events().last, .clearFolder)
    XCTAssertTrue(session.update(try sent(folders("/Users/dev", ["code"]))))
    XCTAssertTrue(overlay.debugQuestionShown)
    XCTAssertEqual(overlay.place, .machine("mini"))

    // Back from the folders is back to the question, with the Mac still picked; the Mac going away is too.
    overlay.debugPressChoose()
    XCTAssertEqual(overlay.face, .folders)
    // What was read before is shown at once, and read again.
    XCTAssertEqual(overlay.debugFolderNames, ["code"])
    XCTAssertEqual(events().last, .listFolders(machine: "mini", path: "/Users/dev"))
    overlay.debugPressCancel()
    XCTAssertEqual(overlay.face, .project)
    XCTAssertEqual(overlay.place, .machine("mini"))
    XCTAssertTrue(session.isVisible)
    overlay.debugPressChoose()
    XCTAssertTrue(session.update(try request(#"{"source":"other-mac","machines":[]}"#)))
    XCTAssertEqual(overlay.face, .project)
    XCTAssertEqual(overlay.place, .thisMac)
  }

  @MainActor func testCloudMacsGroupUnderCloudMacsHeaderWithCloudIcon() throws {
    let cloudMac = #"{"id":"machine:Cloud Mac","name":"Cloud Mac","kind":"cloud","detail":"Radius Cloud Mac","state":"added","message":"","command":"","actionLabel":"","machine":"Cloud Mac"}"#
    let mini = RadiusNativeAddProjectDialogTests.mini
    let (_, _, session, _) = host(try request(#"{"source":"this-mac","machines":[\#(cloudMac),\#(mini)]}"#))
    XCTAssertTrue(session.present())
    let overlay = try XCTUnwrap(session.overlay)

    XCTAssertEqual(overlay.debugMenuTitles, [
      "✓ This Mac <computer:laptop>",
      "[Cloud Macs]",
      "Cloud Mac <computer:cloud>",
      "[Other Macs]",
      "mini <computer:mini>",
      "Add a Mac… <plus>",
    ])
    XCTAssertNotNil(RadiusNativeAddProjectDialogPresentation.picture(named: "computer:cloud"))
  }

  @MainActor func testTheFoldersOfAMacAreWalkedWithTheKeyboardAndScrollingLeavesNothingLit() throws {
    let names = (0..<30).map { "folder-\($0)" }
    func sent(_ path: String, _ names: [String], loading: Bool = false) throws -> RadiusNativeAddProjectDialogRequest {
      try otherMac(RadiusNativeAddProjectDialogTests.mini, extra: folders(path, names, loading: loading))
    }
    let (window, _, session, events) = host(try sent("/Users/dev", names))
    XCTAssertTrue(session.present())
    let overlay = try XCTUnwrap(session.overlay)
    overlay.debugPressChoose()
    XCTAssertTrue(session.update(try sent("/Users/dev", names)))
    overlay.layoutSubtreeIfNeeded()
    XCTAssertNil(overlay.debugFolderSelection)

    // Down and up pick a row, stopping at the ends; the row that is picked is kept in sight.
    XCTAssertTrue(overlay.debugKey(125))
    XCTAssertEqual(overlay.debugFolderSelection, 0)
    XCTAssertTrue(overlay.debugKey(126))
    XCTAssertEqual(overlay.debugFolderSelection, 0)
    for _ in 0..<12 { XCTAssertTrue(overlay.debugKey(125)) }
    XCTAssertEqual(overlay.debugFolderSelection, 12)
    // On a folder, Return goes into it: it does not use the folder that is open.
    XCTAssertTrue(overlay.debugKey(36))
    XCTAssertEqual(events().last, .listFolders(machine: "mini", path: "/Users/dev/folder-12"))
    XCTAssertTrue(session.update(try sent("/Users/dev", names, loading: true)))
    XCTAssertTrue(session.update(try sent("/Users/dev/folder-12", ["inner"])))
    XCTAssertNil(overlay.debugFolderSelection, "a new folder starts with nothing picked")
    // Right goes in too, left goes up, and Return with nothing picked uses the folder that is open.
    XCTAssertTrue(overlay.debugKey(125))
    XCTAssertTrue(overlay.debugKey(124))
    XCTAssertEqual(events().last, .listFolders(machine: "mini", path: "/Users/dev/folder-12/inner"))
    XCTAssertTrue(overlay.debugKey(123))
    XCTAssertEqual(events().last, .listFolders(machine: "mini", path: "/Users/dev"))
    XCTAssertTrue(session.update(try sent("/Users/dev", names, loading: true)))
    XCTAssertTrue(session.update(try sent("/Users/dev", names)))
    XCTAssertTrue(overlay.debugKey(36))
    XCTAssertEqual(events().last, .chooseRemoteFolder(machine: "mini", folder: "/Users/dev"))

    // The rows move under a pointer that stays put: the one under it is lit, and the one that left is not.
    overlay.layoutSubtreeIfNeeded()
    let pointer = overlay.debugFolderCentre(1)
    overlay.debugScrollFolders(to: 0, pointer: pointer)
    XCTAssertEqual(overlay.debugLitFolders, [1])
    overlay.debugScrollFolders(to: RadiusNativeAddProjectDialogStyle.folderRowHeight * 3, pointer: pointer)
    XCTAssertEqual(overlay.debugLitFolders, [4])
    // A pointer that is off the list lights nothing.
    overlay.debugScrollFolders(to: 0, pointer: CGPoint(x: -50, y: -50))
    XCTAssertEqual(overlay.debugLitFolders, [])
    XCTAssertFalse(window.isVisible)
  }

  @MainActor func testTheCardFitsTheShortestWindowItIsShownInWhateverItHasToSay() throws {
    typealias Style = RadiusNativeAddProjectDialogStyle
    let long = String(repeating: "There is no folder /Users/me/a/very/long/path on mini. ", count: 12)
    let rows = (0..<12).map { #"{"id":"host:h\#($0)","name":"host-\#($0)","detail":"me@host-\#($0).local","state":"needs-terminal","message":"host-\#($0) wants a login typed by a person (a password, a passphrase or a code). Run this in a terminal, then come back:","command":"radius machine add host-\#($0)","actionLabel":"Try Again"}"# }
      .joined(separator: ",")
    let names = (0..<40).map { "folder-\($0)" }
    let sent = try otherMac(RadiusNativeAddProjectDialogTests.mini + "," + rows, extra: folders("/Users/dev", names) + #","folderError":"\#(long)""#)
    for height in [Style.minimumWindowHeight, 640, 760, 1400] {
      for face in [RadiusNativeAddProjectFace.project, .addMac, .folders] {
        let (_, root, session, _) = host(sent, size: CGSize(width: 900, height: height))
        XCTAssertTrue(session.present(), "\(height)")
        let overlay = try XCTUnwrap(session.overlay)
        switch face {
        case .project: break
        case .addMac: overlay.showAddMac()
        case .folders:
          overlay.debugPressChoose()
          XCTAssertTrue(session.update(sent))
          XCTAssertFalse(overlay.debugNote.isEmpty)
        }
        overlay.layoutSubtreeIfNeeded()
        XCTAssertEqual(overlay.face, face)
        let inset = Style.outerInset
        XCTAssertTrue(root.bounds.insetBy(dx: inset, dy: inset).contains(overlay.debugCardFrame), "the whole card is in a \(height)-point window: \(face) \(overlay.debugCardFrame)")
        if face != .project {
          XCTAssertGreaterThanOrEqual(overlay.debugListFrame.height, Style.listMinHeight)
          XCTAssertLessThanOrEqual(overlay.debugListFrame.height, Style.listMaxHeight)
          if height >= 760 { XCTAssertEqual(overlay.debugListFrame.height, Style.listMaxHeight) }
        }
        // What each face comes to without its list is what the least window is worked out from: held together here.
        switch face {
        case .project:
          XCTAssertEqual(overlay.debugCardFrame.height, Style.projectHeight)
        case .addMac:
          XCTAssertEqual(overlay.debugCardFrame.height, Style.addMacChromeHeight + overlay.debugListFrame.height)
        case .folders:
          XCTAssertEqual(overlay.debugCardFrame.height, Style.foldersChromeHeight + overlay.debugListFrame.height)
          if height == Style.minimumWindowHeight { XCTAssertEqual(overlay.debugListFrame.height, Style.listMinHeight) }
        }
        // Growing and shrinking the window keeps it so.
        XCTAssertTrue(session.updateOverlayFrame(CGRect(x: 0, y: 0, width: 900, height: Style.minimumWindowHeight)))
        overlay.layoutSubtreeIfNeeded()
        XCTAssertTrue(overlay.bounds.insetBy(dx: inset, dy: inset).contains(overlay.debugCardFrame))
      }
    }
  }

  @MainActor func testAWindowTooSmallForTheCardDoesNotShowItAndShrinkingClosesIt() throws {
    let (_, _, cramped, _) = host(try otherMac(), size: CGSize(width: 420, height: 300))
    XCTAssertFalse(cramped.present())
    XCTAssertFalse(cramped.isVisible)
    // A point short of where its tallest face fits is too short, even for the question alone: the others are a click away.
    let (_, _, short, _) = host(try request(#"{"source":"this-mac"}"#), size: CGSize(width: 900, height: RadiusNativeAddProjectDialogStyle.minimumWindowHeight - 1))
    XCTAssertFalse(short.present())

    let (_, _, session, events) = host(try otherMac())
    XCTAssertTrue(session.present())
    XCTAssertTrue(session.updateOverlayFrame(CGRect(x: 0, y: 0, width: 800, height: 700)))
    XCTAssertEqual(session.overlay?.frame.size, CGSize(width: 800, height: 700))
    XCTAssertFalse(session.updateOverlayFrame(CGRect(x: 0, y: 0, width: 300, height: 200)))
    XCTAssertFalse(session.isVisible)
    XCTAssertEqual(decisions(events()), [.cancel])
  }

  /// The card as the sidebar's own controller shows it, in a window that is never put on screen.
  @MainActor private func shell(
    _ body: (NSWindow, RadiusNativeBrowserShellController) throws -> Void
  ) throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1100, height: 760),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let content = try XCTUnwrap(window.contentView)
    let suite = "AddProjectDialog.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let state = RadiusNativeBrowserShellState(shellId: "add-project", activeTabId: 1,
      sidebarWidth: 250, singlePaneLayout: .init(enabled: true, targetWebContentsId: 1),
      tabs: [.init(tabId: 1, title: "Example", url: "https://example.test", active: true)])
    let controller = RadiusNativeBrowserShellController(sourceView: content, state: state,
      intentDelivery: .legacyJSON { _ in }, sidebarPreferenceStore: .init(defaults: defaults))
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    try body(window, controller)
    XCTAssertFalse(window.isVisible)
  }

  @MainActor private func press(_ code: UInt16, in window: NSWindow) throws {
    let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero,
      modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil,
      characters: code == 36 ? "\r" : "\u{1b}", charactersIgnoringModifiers: "",
      isARepeat: false, keyCode: code))
    try XCTUnwrap(window.firstResponder).keyDown(with: event)
  }

  @MainActor func testTheSidebarShowsTheCardOverTheWholeWindowAndItOwnsEscapeAndReturn() throws {
    try shell { window, controller in
      var events: [RadiusNativeAddProjectDialogEvent] = []
      XCTAssertTrue(controller.showAddProjectDialog(promptId: "one", request: try request(#"{"source":"this-mac"}"#)) { events.append($0) })
      let overlay = try XCTUnwrap(controller.debugAddProjectDialogOverlay)
      // Over the sidebar and the page alike, with the card in the middle of the window.
      let content = try XCTUnwrap(window.contentView)
      XCTAssertEqual(overlay.convert(overlay.bounds, to: content).size, content.bounds.size)
      XCTAssertEqual(overlay.convert(overlay.debugCardFrame, to: content).midX, content.bounds.midX, accuracy: 1)
      XCTAssertEqual((window.firstResponder as? NSView)?.accessibilityIdentifier(), "radius.add-project-dialog")

      // With nothing to make a project of yet, Return is the way to a folder: the folder picker comes next, over the card.
      try press(36, in: window)
      XCTAssertEqual(events, [.chooseLocalFolder])
      XCTAssertNotNil(controller.debugAddProjectDialogOverlay)
      // Whoever opened it hides it once a folder is chosen.
      XCTAssertTrue(controller.hideAddProjectDialog(promptId: "one"))
      XCTAssertNil(controller.debugAddProjectDialogOverlay)

      // Escape backs out one step: from another face to the question, from the question out, once.
      events = []
      XCTAssertTrue(controller.showAddProjectDialog(promptId: "two", request: try otherMac()) { events.append($0) })
      let second = try XCTUnwrap(controller.debugAddProjectDialogOverlay)
      second.showAddMac()
      try press(53, in: window)
      XCTAssertEqual(decisions(events), [])
      XCTAssertEqual(second.face, .project)
      try press(53, in: window)
      XCTAssertEqual(decisions(events), [.cancel])
      XCTAssertNil(controller.debugAddProjectDialogOverlay)

      // Opened again while one is up: the first is told it was cancelled. Hidden from outside: not a word.
      events = []
      var later: [RadiusNativeAddProjectDialogEvent] = []
      XCTAssertTrue(controller.showAddProjectDialog(promptId: "three", request: try otherMac()) { events.append($0) })
      XCTAssertFalse(controller.updateAddProjectDialog(promptId: "someone-else", request: try otherMac()))
      XCTAssertTrue(controller.updateAddProjectDialog(promptId: "three", request: try otherMac(dark: true)))
      XCTAssertTrue(controller.showAddProjectDialog(promptId: "four", request: try otherMac()) { later.append($0) })
      XCTAssertEqual(decisions(events), [.cancel])
      XCTAssertFalse(controller.hideAddProjectDialog(promptId: "three"))
      XCTAssertTrue(controller.hideAddProjectDialog(promptId: "four"))
      XCTAssertEqual(decisions(later), [])
      XCTAssertNil(controller.debugAddProjectDialogOverlay)

      if let directory = ProcessInfo.processInfo.environment["RADIUS_ADD_PROJECT_IMAGES"] {
        XCTAssertTrue(controller.showAddProjectDialog(promptId: "picture", request: try otherMac()) { _ in })
        content.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(NSBitmapImageRep(
          bitmapDataPlanes: nil, pixelsWide: Int(content.bounds.width), pixelsHigh: Int(content.bounds.height),
          bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
          colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ))
        bitmap.size = content.bounds.size
        content.cacheDisplay(in: content.bounds, to: bitmap)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
          .write(to: URL(fileURLWithPath: directory).appendingPathComponent("add-project-in-window.png"))
        XCTAssertTrue(controller.hideAddProjectDialog(promptId: "picture"))
      }
    }
  }

  /// Not an assertion: set RADIUS_ADD_PROJECT_IMAGES to a folder to get pictures of the card.
  @MainActor func testWritesPicturesOfTheCardWhenAsked() throws {
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_ADD_PROJECT_IMAGES"] else { return }
    let home = ["1code", "21st-sdk", "Applications", "browser-use", "build-tools-release-worktrees", "build-tools-worktrees", "conductor", "Desktop", "Documents", "Downloads"]
    let cases: [(String, RadiusNativeAddProjectDialogRequest)] = [
      ("this-mac-light", try request(#"{"source":"this-mac"}"#)),
      ("this-mac-dark", try request(#"{"source":"this-mac","dark":true}"#)),
      ("other-mac-light", try otherMac()),
      ("menu-light", try request(#"{"source":"this-mac","thisMacKind":"laptop","machines":[\#(RadiusNativeAddProjectDialogTests.mini),{"id":"machine:xnu","name":"xnu","kind":"desktop","detail":"","state":"added","machine":"xnu"},{"id":"host:workstation-primary","name":"workstation-primary","kind":"studio","detail":"","state":"added","machine":"workstation-primary"},{"id":"host:tower","name":"tower","kind":"pro","detail":"","state":"added","machine":"tower"},{"id":"host:book","name":"macbook-air","kind":"laptop","detail":"","state":"added","machine":"macbook-air"}]}"#)),
      ("menu-dark", try request(#"{"source":"this-mac","dark":true,"thisMacKind":"laptop","machines":[\#(RadiusNativeAddProjectDialogTests.mini)]}"#)),
      ("chosen-this-mac-light", try request(#"{"source":"this-mac","chosen":{"machine":"","path":"/Users/me/code/browser-use"}}"#)),
      ("chosen-other-mac-light", try otherMac(extra: #","chosen":{"machine":"mini","path":"/Users/dev/code/browser-use"}"#)),
      ("chosen-other-mac-dark", try otherMac(dark: true, extra: #","chosen":{"machine":"mini","path":"/Users/dev/code/browser-use"}"#)),
      ("add-mac-light", try otherMac()),
      ("add-mac-dark", try otherMac(dark: true)),
      ("add-mac-empty-light", try request(#"{"source":"other-mac","machines":[],"machinesNote":"Your ssh config lists no hosts. Type how ssh reaches a Mac below."}"#)),
      ("folders-light", try otherMac(extra: folders("/Users/dev", home))),
      ("folders-reading-light", try otherMac()),
      ("folders-error-dark", try otherMac(dark: true, extra: folders("/Users/dev", home, error: "There is no folder ~/nope on mini that can be opened."))),
    ]
    for (name, request) in cases {
      let (_, root, session, _) = host(request, size: CGSize(width: 900, height: 720))
      XCTAssertTrue(session.present())
      let overlay = try XCTUnwrap(session.overlay)
      if name.hasPrefix("add-mac") { overlay.showAddMac() }
      if name == "this-mac-light" || name == "other-mac-light" { overlay.debugPlaceButton.debugHover(true) }
      if name.hasPrefix("menu") {
        overlay.debugPressPlace()
        _ = overlay.debugKey(125)
        _ = overlay.debugKey(125)
      }
      if name.hasPrefix("chosen") { overlay.debugTypeName(name.contains("dark") ? "" : "sdfsadf") }
      if name.hasPrefix("folders") {
        overlay.debugPressChoose()
        XCTAssertTrue(session.update(request))
      }
      root.layoutSubtreeIfNeeded()
      let scale = 2
      let bitmap = try XCTUnwrap(NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: Int(root.bounds.width) * scale, pixelsHigh: Int(root.bounds.height) * scale,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
      ))
      bitmap.size = root.bounds.size
      root.cacheDisplay(in: root.bounds, to: bitmap)
      let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
      try png.write(to: URL(fileURLWithPath: directory).appendingPathComponent("add-project-\(name).png"))
    }
  }
}
