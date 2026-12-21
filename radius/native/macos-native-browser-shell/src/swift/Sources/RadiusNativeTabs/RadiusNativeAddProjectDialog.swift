import AppKit
import Foundation

/// The card that opens from the sidebar's "add a project" button: a name for
/// the project and the folder it works in. The folder is asked for as "Add a
/// folder on [this Mac ⌄]", and the menu on the place is the whole choice of
/// where: this Mac, each of the person's other Macs by name, and adding
/// another. A folder on this Mac is chosen in the system's folder picker, shown
/// over the card. A folder on another Mac is chosen by walking that Mac's
/// folders in the card. Either way the folder then stands on the card, and
/// Create Project makes the project; with a name and no folder it gets a new
/// folder of Radius's own. Adding a Mac lists the hosts named in the ssh
/// config; what ssh needs a person for is shown as the line to run in a
/// terminal.
///
/// Everything it shows comes from the main process and is replaced whole on
/// each update. What the person is in the middle of (which Mac is picked, which
/// of the card's three faces is up, what they have typed) is kept here.

enum RadiusNativeAddProjectSource: String, Codable, Equatable, Sendable {
  case thisMac = "this-mac"
  case otherMac = "other-mac"
  case connectHost = "connect-host"
}

/// Where the project's folder is.
enum RadiusNativeAddProjectPlace: Equatable, Sendable {
  case thisMac
  /// One of the person's other Macs, by the name it was added under.
  case machine(String)
}

/// What the card is showing.
enum RadiusNativeAddProjectFace: Equatable, Sendable {
  /// "Add a folder on …": the place and the way to choose a folder there.
  case project
  /// The hosts that could become one of the person's Macs.
  case addMac
  /// The folders on the Mac that is picked.
  case folders
}

/// What kind of Mac a Mac is, for the picture beside its name.
enum RadiusNativeAddProjectComputerKind: String, Decodable, Equatable, Sendable {
  case laptop, mini, studio, imac, pro, desktop, cloud

  /// What its picture is called where pictures go by name (the menu's items).
  var pictureName: String { "computer:\(rawValue)" }

  /// Its picture. Drawn here, in the line weight of the card's other pictures: the system's own
  /// pictures of Macs mix outlines with filled shapes and do not read as one set side by side.
  var image: NSImage {
    let kind = self
    let image = NSImage(size: CGSize(width: 18, height: 16), flipped: false) { _ in
      NSColor.black.setStroke()
      NSColor.black.setFill()
      func stroke(_ path: NSBezierPath) {
        path.lineWidth = 1.2
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        path.stroke()
      }
      func box(_ rect: CGRect, _ radius: CGFloat) { stroke(NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)) }
      func line(_ from: CGPoint, _ to: CGPoint) {
        let path = NSBezierPath()
        path.move(to: from)
        path.line(to: to)
        stroke(path)
      }
      func dot(_ centre: CGPoint) {
        NSBezierPath(ovalIn: CGRect(x: centre.x - 0.85, y: centre.y - 0.85, width: 1.7, height: 1.7)).fill()
      }
      switch kind {
      case .laptop:
        // A screen on a base wider than it.
        box(CGRect(x: 3.6, y: 5.4, width: 10.8, height: 8), 1.5)
        line(CGPoint(x: 1.6, y: 3), CGPoint(x: 16.4, y: 3))
      case .imac, .desktop:
        // A screen on a stand.
        box(CGRect(x: 2.1, y: 5.6, width: 13.8, height: 8.8), 1.6)
        line(CGPoint(x: 9, y: 5.6), CGPoint(x: 9, y: 2.6))
        line(CGPoint(x: 6.2, y: 2.2), CGPoint(x: 11.8, y: 2.2))
      case .mini:
        // A low box with its light.
        box(CGRect(x: 2.1, y: 5, width: 13.8, height: 6), 1.8)
        dot(CGPoint(x: 12.8, y: 8))
      case .studio:
        // A taller box with a slot and its light.
        box(CGRect(x: 3.1, y: 3, width: 11.8, height: 10), 2.3)
        line(CGPoint(x: 6, y: 6.2), CGPoint(x: 8.6, y: 6.2))
        dot(CGPoint(x: 11.9, y: 6.2))
      case .pro:
        // A tower.
        box(CGRect(x: 5.1, y: 1.6, width: 7.8, height: 12.8), 2)
        line(CGPoint(x: 7.6, y: 11.4), CGPoint(x: 10.4, y: 11.4))
        dot(CGPoint(x: 9, y: 5))
      case .cloud:
        // A cloud outline in the same 1.2pt line weight as the Mac icons.
        let path = NSBezierPath()
        path.move(to: CGPoint(x: 5.2, y: 3.4))
        path.line(to: CGPoint(x: 13.0, y: 3.4))
        path.curve(
          to: CGPoint(x: 13.3, y: 9.2),
          controlPoint1: CGPoint(x: 16.0, y: 3.4),
          controlPoint2: CGPoint(x: 16.2, y: 9.0)
        )
        path.curve(
          to: CGPoint(x: 5.7, y: 10.0),
          controlPoint1: CGPoint(x: 12.7, y: 13.4),
          controlPoint2: CGPoint(x: 6.8, y: 13.6)
        )
        path.curve(
          to: CGPoint(x: 5.2, y: 3.4),
          controlPoint1: CGPoint(x: 2.0, y: 9.8),
          controlPoint2: CGPoint(x: 2.0, y: 3.4)
        )
        path.close()
        stroke(path)
      }
      return true
    }
    // Coloured by whoever shows it, as the system's own are.
    image.isTemplate = true
    return image
  }
}

struct RadiusNativeAddProjectMachine: Decodable, Equatable, Sendable {
  enum State: String, Decodable, Equatable, Sendable {
    /// One of this Mac's machines: it can be picked for the project.
    case added
    /// A host from the ssh config that has not been added.
    case available
    /// Being added, or having Radius installed on it.
    case working
    /// ssh needs a person: `command` is the line to run in a terminal.
    case needsTerminal = "needs-terminal"
    /// Radius is missing there, or too old: the button installs it.
    case needsInstall = "needs-install"
    case failed
  }

  let id: String
  let name: String
  let kind: RadiusNativeAddProjectComputerKind
  /// How it is reached, for reading: `user@host`.
  let detail: String
  let state: State
  let message: String
  let command: String
  /// The row's button; empty for none.
  let actionLabel: String
  /// The machine's name once it is added: what a project on it is filed under.
  let machine: String

  private enum CodingKeys: String, CodingKey {
    case id, name, kind, detail, state, message, command, actionLabel, machine
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    func text(_ key: CodingKeys, _ limit: Int) throws -> String {
      String((try values.decodeIfPresent(String.self, forKey: key) ?? "").prefix(limit))
    }
    id = try text(.id, 1_000)
    name = try text(.name, 200)
    kind = (try? values.decode(RadiusNativeAddProjectComputerKind.self, forKey: .kind)) ?? .desktop
    detail = try text(.detail, 400)
    state = (try? values.decode(State.self, forKey: .state)) ?? .failed
    message = try text(.message, 2_000)
    command = try text(.command, 2_000)
    actionLabel = try text(.actionLabel, 60)
    machine = try text(.machine, 200)
  }
}

/// The folders in one folder on another Mac.
struct RadiusNativeAddProjectFolders: Decodable, Equatable, Sendable {
  /// The Mac being looked at, by the name it was added under.
  let machine: String
  /// The folder as it is really named there; empty until the first answer.
  let path: String
  let names: [String]
  /// Another folder is being read: `path` and `names` are still the last one's.
  let loading: Bool
  /// Why the folder that was asked for could not be read.
  let error: String

  private enum CodingKeys: String, CodingKey {
    case machine, path, names, loading, error
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    machine = String((try values.decodeIfPresent(String.self, forKey: .machine) ?? "").prefix(200))
    path = String((try values.decodeIfPresent(String.self, forKey: .path) ?? "").prefix(4_000))
    names = Array(
      (try values.decodeIfPresent([String].self, forKey: .names) ?? [])
        // A name is one step down: nothing that would be read as more than that.
        .filter { !$0.isEmpty && !$0.contains("/") && $0 != "." && $0 != ".." }
        .map { String($0.prefix(255)) }
        .prefix(1_000)
    )
    loading = try values.decodeIfPresent(Bool.self, forKey: .loading) ?? false
    error = String((try values.decodeIfPresent(String.self, forKey: .error) ?? "").prefix(2_000))
  }
}

/// The folder the project is to work in, once one has been chosen.
struct RadiusNativeAddProjectChosenFolder: Decodable, Equatable, Sendable {
  /// The Mac it is on, by the name it was added under; empty for this Mac.
  let machine: String
  let path: String

  private enum CodingKeys: String, CodingKey {
    case machine, path
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    machine = String((try values.decodeIfPresent(String.self, forKey: .machine) ?? "").prefix(200))
    path = String((try values.decodeIfPresent(String.self, forKey: .path) ?? "").prefix(4_000))
  }

  /// What the folder is called: the last step of its path.
  var name: String {
    let trimmed = path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
    return trimmed.split(separator: "/").last.map(String.init) ?? trimmed
  }
}

struct RadiusNativeAddProjectDialogRequest: Decodable, Equatable, Sendable {
  let dark: Bool
  let thisMacKind: RadiusNativeAddProjectComputerKind
  /// What the card opens on: this Mac, or the first of the person's other Macs
  /// (adding one when there is none). Later updates do not move the person.
  let source: RadiusNativeAddProjectSource
  /// The person's Macs (`added`), and the hosts that could become one.
  let machines: [RadiusNativeAddProjectMachine]
  /// Said in place of the list when it is empty.
  let machinesNote: String
  /// What was last read of another Mac's folders.
  let folders: RadiusNativeAddProjectFolders?
  /// The folder that has been chosen for the project.
  let chosen: RadiusNativeAddProjectChosenFolder?
  /// The folder picker for this Mac has been asked for and is not closed yet.
  let picking: Bool
  /// Why the folder that was asked for cannot be used.
  let folderError: String
  /// The project is being made: the folder on the other Mac is being checked.
  let busy: Bool

  private enum CodingKeys: String, CodingKey {
    case dark, thisMacKind, source, machines, machinesNote, folders, chosen, picking, folderError, busy
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    dark = try values.decodeIfPresent(Bool.self, forKey: .dark) ?? false
    thisMacKind = (try? values.decode(RadiusNativeAddProjectComputerKind.self, forKey: .thisMacKind)) ?? .laptop
    source = (try? values.decode(RadiusNativeAddProjectSource.self, forKey: .source)) ?? .thisMac
    machines = Array(
      (try values.decodeIfPresent([RadiusNativeAddProjectMachine].self, forKey: .machines) ?? [])
        .filter { !$0.id.isEmpty }
        .prefix(200)
    )
    machinesNote = String(
      (try values.decodeIfPresent(String.self, forKey: .machinesNote) ?? "").prefix(400)
    )
    folders = (try? values.decodeIfPresent(RadiusNativeAddProjectFolders.self, forKey: .folders)) ?? nil
    // A folder with no path is no folder.
    let folder = (try? values.decodeIfPresent(RadiusNativeAddProjectChosenFolder.self, forKey: .chosen)) ?? nil
    chosen = folder.flatMap { $0.path.isEmpty ? nil : $0 }
    picking = (try? values.decodeIfPresent(Bool.self, forKey: .picking)) ?? false
    folderError = String(
      (try values.decodeIfPresent(String.self, forKey: .folderError) ?? "").prefix(2_000)
    )
    busy = try values.decodeIfPresent(Bool.self, forKey: .busy) ?? false
  }
}

enum RadiusNativeAddProjectDialogEvent: Equatable, Sendable, Encodable {
  /// Closed without choosing anything.
  case cancel
  /// A folder on this Mac: the folder picker comes next, over the card.
  case chooseLocalFolder
  /// The button of a row in the list of hosts.
  case addMachine(id: String)
  /// A typed ssh destination.
  case addTarget(target: String)
  /// Read the folders in a folder on an added Mac; an empty path is its home folder.
  case listFolders(machine: String, path: String)
  /// Use a folder on an added Mac for the project; an empty folder is that Mac's home folder.
  case chooseRemoteFolder(machine: String, folder: String)
  /// Forget the folder that was chosen.
  case clearFolder
  /// Make the project: in the folder that was chosen, or with only a name in a new folder.
  case createProject(name: String)

  private enum CodingKeys: String, CodingKey {
    case action, id, target, machine, folder, path, name
  }

  func encode(to encoder: Encoder) throws {
    var values = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .cancel:
      try values.encode("cancel", forKey: .action)
    case .chooseLocalFolder:
      try values.encode("choose-local-folder", forKey: .action)
    case let .addMachine(id):
      try values.encode("add-machine", forKey: .action)
      try values.encode(id, forKey: .id)
    case let .addTarget(target):
      try values.encode("add-target", forKey: .action)
      try values.encode(target, forKey: .target)
    case let .listFolders(machine, path):
      try values.encode("list-folders", forKey: .action)
      try values.encode(machine, forKey: .machine)
      try values.encode(path, forKey: .path)
    case let .chooseRemoteFolder(machine, folder):
      try values.encode("choose-remote-folder", forKey: .action)
      try values.encode(machine, forKey: .machine)
      try values.encode(folder, forKey: .folder)
    case .clearFolder:
      try values.encode("clear-folder", forKey: .action)
    case let .createProject(name):
      try values.encode("create-project", forKey: .action)
      try values.encode(name, forKey: .name)
    }
  }

  /// Whether the card closes itself on this, without waiting to be told.
  var closesDialog: Bool {
    switch self {
    case .cancel: return true
    case .chooseLocalFolder, .addMachine, .addTarget, .listFolders, .chooseRemoteFolder, .clearFolder,
      .createProject:
      return false
    }
  }
}

/// The look of the card: a soft rounded sheet with one boxed question, plain
/// text for what backs out and one dark button for what goes on.
enum RadiusNativeAddProjectDialogStyle {
  static let width: CGFloat = 480
  static let padding: CGFloat = 24
  static let topPadding: CGFloat = 22
  static let bottomPadding: CGFloat = 22
  static let cornerRadius: CGFloat = 20
  static let titleHeight: CGFloat = 24
  static let titleGap: CGFloat = 16
  static let footerGap: CGFloat = 18
  static let buttonHeight: CGFloat = 34
  static let fieldHeight: CGFloat = 34
  static let controlRadius: CGFloat = 10
  static let boxRadius: CGFloat = 12
  static let outerInset: CGFloat = 16
  static let nameFieldHeight: CGFloat = 38
  /// Between "Add a folder on" and the place after it.
  static let placeGap: CGFloat = 1
  /// The box that holds "Add a folder on …" and the button under it.
  static let placeBoxHeight: CGFloat = 108
  /// The same box once it holds the folder that was chosen.
  static let chosenBoxHeight: CGFloat = 52
  /// The name, and "Source folder" over the box: what the question's face has above its box.
  static var projectHeaderHeight: CGFloat { nameFieldHeight + 16 + 18 + 8 }
  static let listMaxHeight: CGFloat = 236
  /// What a list is cut down to before anything else gives way: two plain rows.
  static let listMinHeight: CGFloat = 84
  /// The tallest the note under the folders gets; longer text is cut off there.
  static let noteMaxHeight: CGFloat = 72
  static let rowMinHeight: CGFloat = 42
  static let folderRowHeight: CGFloat = 34

  /// The title above and the buttons below: the same on every face.
  static var frameHeight: CGFloat {
    topPadding + titleHeight + titleGap + footerGap + buttonHeight + bottomPadding
  }
  static var projectHeight: CGFloat { frameHeight + projectHeaderHeight + placeBoxHeight }
  /// "Add a Mac" but for its list. `layoutCard` is where this adds up; a test holds the two together.
  static var addMacChromeHeight: CGFloat { frameHeight + (16 + 7) + 14 + (16 + 6) + fieldHeight }
  /// The folders of a Mac but for the list, with the note at its tallest.
  static var foldersChromeHeight: CGFloat { frameHeight + fieldHeight + 10 + 8 + noteMaxHeight }
  /// The shortest window the card is shown in: there every face still fits whole, its list cut down.
  static var minimumWindowHeight: CGFloat {
    max(projectHeight, max(addMacChromeHeight, foldersChromeHeight) + listMinHeight) + outerInset * 2
  }

  private static func rgb(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ alpha: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: r / 255, green: g / 255, blue: b / 255, alpha: alpha)
  }
  static func background(_ dark: Bool) -> NSColor { dark ? rgb(35, 36, 40) : rgb(250, 250, 250) }
  static func box(_ dark: Bool) -> NSColor { dark ? rgb(41, 42, 46) : .white }
  static func title(_ dark: Bool) -> NSColor { dark ? rgb(241, 243, 245) : rgb(31, 35, 40) }
  static func detail(_ dark: Bool) -> NSColor { title(dark).withAlphaComponent(0.72) }
  static func faint(_ dark: Bool) -> NSColor { title(dark).withAlphaComponent(0.52) }
  /// The words of the question before the place it asks about.
  static func lead(_ dark: Bool) -> NSColor { title(dark).withAlphaComponent(0.62) }
  static func border(_ dark: Bool) -> NSColor { dark ? NSColor.white.withAlphaComponent(0.12) : rgb(31, 35, 40, 0.10) }
  static func input(_ dark: Bool) -> NSColor { dark ? rgb(48, 49, 53) : rgb(240, 240, 241) }
  static func secondary(_ dark: Bool) -> NSColor { dark ? NSColor.white.withAlphaComponent(0.08) : rgb(245, 245, 246) }
  static func secondaryHover(_ dark: Bool) -> NSColor { dark ? NSColor.white.withAlphaComponent(0.13) : rgb(236, 236, 238) }
  static func pill(_ dark: Bool) -> NSColor { dark ? NSColor.white.withAlphaComponent(0.10) : rgb(240, 240, 241) }
  static func pillHover(_ dark: Bool) -> NSColor { dark ? NSColor.white.withAlphaComponent(0.16) : rgb(230, 230, 232) }
  static func primary(_ dark: Bool) -> NSColor { dark ? rgb(241, 243, 245) : rgb(29, 29, 32) }
  static func primaryText(_ dark: Bool) -> NSColor { dark ? rgb(29, 29, 32) : .white }
  static func scrim(_ dark: Bool) -> NSColor { dark ? rgb(2, 6, 23, 0.42) : rgb(15, 23, 42, 0.28) }
  static func success(_ dark: Bool) -> NSColor { dark ? rgb(134, 214, 150) : rgb(31, 136, 61) }
  static func problem(_ dark: Bool) -> NSColor { dark ? rgb(255, 161, 150) : rgb(196, 43, 28) }
  static func selection(_ dark: Bool) -> NSColor { dark ? NSColor.white.withAlphaComponent(0.07) : rgb(31, 35, 40, 0.05) }

  static let titleFont = NSFont.systemFont(ofSize: 18, weight: .semibold)
  static let bodyFont = NSFont.systemFont(ofSize: 13, weight: .regular)
  static let nameFont = NSFont.systemFont(ofSize: 13, weight: .medium)
  static let smallFont = NSFont.systemFont(ofSize: 12, weight: .regular)
  static let buttonFont = NSFont.systemFont(ofSize: 13, weight: .medium)
  static let commandFont = NSFont.monospacedSystemFont(ofSize: 11.5, weight: .regular)
}

enum RadiusNativeAddProjectDialogPresentation {
  static let projectTitle = "Create project"
  static let addMacTitle = "Add a Mac"
  static let namePlaceholder = "Project name"
  static let sourceHeader = "Source folder"
  static let sourceLead = "Add a folder on"
  static let thisMac = "this Mac"
  static let thisMacMenu = "This Mac"
  static let cloudMacsMenu = "Cloud Macs"
  static let otherMacsMenu = "Other Macs"
  static let addMacMenu = "Add a Mac…"
  static let chooseFolder = "Add"
  static let openingPicker = "Opening…"
  static let createProject = "Create project"
  static let removeFolder = "Remove the folder"
  static let useFolder = "Use Folder"
  static let cancel = "Cancel"
  static let back = "Back"
  static let machinesHeader = "Your Macs and the hosts in your ssh config"
  static let targetHeader = "Or type how ssh reaches it"
  static let targetPlaceholder = "user@host"
  static let checkingFolder = "Checking the folder…"
  static let noFolders = "No folders in here."

  static func foldersTitle(machine: String) -> String { "Choose a folder on \(machine)" }
  static func readingFolders(machine: String) -> String { "Reading the folders on \(machine)…" }
  static func pathPlaceholder(machine: String) -> String { "A folder on \(machine)" }

  static func title(_ face: RadiusNativeAddProjectFace, place: RadiusNativeAddProjectPlace) -> String {
    switch (face, place) {
    case (.addMac, _): return addMacTitle
    case let (.folders, .machine(machine)): return foldersTitle(machine: machine)
    case (.project, _), (.folders, .thisMac): return projectTitle
    }
  }

  /// The place as the sentence says it: "Add a folder on this Mac", "Add a folder on mini".
  static func placeTitle(_ place: RadiusNativeAddProjectPlace) -> String {
    switch place {
    case .thisMac: return thisMac
    case let .machine(machine): return machine
    }
  }

  /// A typed destination that could be handed on: something, in one word, that ssh would not read as an option.
  static func usableTarget(_ text: String) -> String? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, !trimmed.hasPrefix("-"),
      trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil
    else { return nil }
    return trimmed
  }

  /// The person's other Macs, each once, in the order the list has them.
  static func addedMachines(_ machines: [RadiusNativeAddProjectMachine]) -> [String] {
    var seen = Set<String>()
    return machines
      .filter { $0.state == .added && !$0.machine.isEmpty }
      .map(\.machine)
      .filter { seen.insert($0).inserted }
  }

  /// The Mac a row has just become: it was in the list before, and only now is one of the person's Macs.
  static func newlyAdded(
    previous: [RadiusNativeAddProjectMachine],
    next: [RadiusNativeAddProjectMachine]
  ) -> String? {
    let known = Set(previous.map(\.id))
    let wasAdded = Set(previous.filter { $0.state == .added }.map(\.id))
    return next.last {
      $0.state == .added && !$0.machine.isEmpty && known.contains($0.id) && !wasAdded.contains($0.id)
    }?.machine
  }

  /// The place that is picked, as long as it is still there to pick: a Mac that is gone leaves this Mac.
  static func place(
    _ current: RadiusNativeAddProjectPlace,
    among machines: [RadiusNativeAddProjectMachine]
  ) -> RadiusNativeAddProjectPlace {
    guard case let .machine(machine) = current else { return .thisMac }
    return addedMachines(machines).contains(machine) ? current : .thisMac
  }

  /// The folder above one, read off its path: paths here are as the folders are really named. Nil above `/`.
  static func parent(of path: String) -> String? {
    let trimmed = path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
    guard trimmed.hasPrefix("/"), trimmed != "/", let slash = trimmed.lastIndex(of: "/") else { return nil }
    let above = String(trimmed[..<slash])
    return above.isEmpty ? "/" : above
  }

  /// The folder with this name in one.
  static func child(of path: String, named name: String) -> String {
    path.hasSuffix("/") ? path + name : path + "/" + name
  }

  /// A picture by the name it goes by: one of a kind of Mac, or one of the system's.
  static func picture(named name: String) -> NSImage? {
    if name.hasPrefix("computer:"),
      let kind = RadiusNativeAddProjectComputerKind(rawValue: String(name.dropFirst("computer:".count)))
    {
      return kind.image
    }
    return NSImage(systemSymbolName: name, accessibilityDescription: nil)
  }

  /// Whether the pointer is over a view, as far as that view is on show.
  @MainActor static func pointerIsOver(_ view: NSView, pointer: CGPoint? = nil) -> Bool {
    guard let window = view.window else { return false }
    let point = view.convert(pointer ?? window.mouseLocationOutsideOfEventStream, from: nil)
    // Its own bounds as well: what a view in a scrolled list calls visible can reach past them.
    return view.bounds.intersection(view.visibleRect).contains(point)
  }

  static func cardOrigin(size: CGSize, in bounds: CGRect) -> CGPoint? {
    let inset = RadiusNativeAddProjectDialogStyle.outerInset
    guard bounds.width >= size.width + inset * 2, bounds.height >= size.height + inset * 2
    else { return nil }
    return CGPoint(
      x: floor((bounds.width - size.width) / 2),
      // A little above the middle, where a sheet's weight sits.
      y: max(inset, floor((bounds.height - size.height) * 0.42))
    )
  }

  static func copy(_ text: String, to pasteboard: NSPasteboard) {
    pasteboard.clearContents()
    pasteboard.setString(text, forType: .string)
  }

  static func textHeight(_ text: String, font: NSFont, width: CGFloat) -> CGFloat {
    guard !text.isEmpty, width > 0 else { return 0 }
    let rect = NSAttributedString(string: text, attributes: [.font: font]).boundingRect(
      with: CGSize(width: width, height: 10_000),
      options: [.usesLineFragmentOrigin, .usesFontLeading]
    )
    return ceil(rect.height)
  }
}

@MainActor
private final class RadiusNativeAddProjectFlippedView: NSView {
  override var isFlipped: Bool { true }
}

@MainActor
final class RadiusNativeAddProjectDialogButton: NSButton {
  enum Kind {
    /// The one dark button: what goes on.
    case primary
    /// A bordered button in a row of the list.
    case compact
    /// A soft rounded button in the middle of the card.
    case pill
    /// Words alone: what backs out.
    case plain
    /// Part of a sentence, with a chevron after it: it opens a menu.
    case inline
    /// A picture alone.
    case icon
  }

  var kind: Kind = .compact { didSet { refresh() } }
  var dark = false { didSet { refresh() } }
  /// An SF Symbol: before the words, after them on an inline button, alone on an icon button.
  var symbol: String? { didSet { refresh() } }
  override var isEnabled: Bool { didSet { refresh() } }
  private var hovering = false { didSet { refresh() } }
  private var trackingArea: NSTrackingArea?
  /// The words on the button. Kept here: `attributedTitle`, which draws them,
  /// is also what AppKit reads `title` back from.
  private var words = ""

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    isBordered = false
    focusRingType = .none
    wantsLayer = true
    layer?.cornerCurve = .continuous
    setButtonType(.momentaryChange)
    imageHugsTitle = true
    refresh()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var title: String {
    get { words }
    set {
      words = newValue
      refresh()
    }
  }

  private var side: CGFloat {
    switch kind {
    case .primary: return 16
    case .compact, .pill: return 12
    case .plain: return 10
    case .inline: return 4
    case .icon: return 0
    }
  }

  private var pictureConfiguration: NSImage.SymbolConfiguration {
    switch kind {
    case .inline: return NSImage.SymbolConfiguration(pointSize: 9, weight: .semibold)
    case .icon: return NSImage.SymbolConfiguration(pointSize: 12, weight: .medium)
    case .primary, .compact, .pill, .plain: return NSImage.SymbolConfiguration(pointSize: 12, weight: .regular)
    }
  }

  private var symbolImage: NSImage? {
    guard let symbol else { return nil }
    return NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
      .withSymbolConfiguration(pictureConfiguration)
  }

  var preferredWidth: CGFloat {
    let text = words.isEmpty ? 0 : NSAttributedString(
      string: words,
      attributes: [.font: RadiusNativeAddProjectDialogStyle.buttonFont]
    ).size().width
    let picture = symbolImage.map { $0.size.width + (words.isEmpty ? 0 : 6) } ?? 0
    return ceil(text) + ceil(picture) + side * 2
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let trackingArea { removeTrackingArea(trackingArea) }
    let area = NSTrackingArea(
      rect: bounds,
      options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
      owner: self
    )
    addTrackingArea(area)
    trackingArea = area
  }

  override func mouseEntered(with event: NSEvent) { hovering = true }
  override func mouseExited(with event: NSEvent) { hovering = false }

  override func layout() {
    super.layout()
    // A pill is as round as it is tall.
    if kind == .pill { layer?.cornerRadius = bounds.height / 2 }
  }

  private func refresh() {
    typealias Style = RadiusNativeAddProjectDialogStyle
    let lit = hovering && isEnabled
    var fill = NSColor.clear
    var text = Style.title(dark)
    var radius = Style.controlRadius
    var bordered = false
    switch kind {
    case .primary:
      fill = Style.primary(dark).withAlphaComponent(lit ? 0.88 : 1)
      text = Style.primaryText(dark)
    case .compact:
      fill = lit ? Style.secondaryHover(dark) : Style.secondary(dark)
      radius = 8
      bordered = true
    case .pill:
      fill = lit ? Style.pillHover(dark) : Style.pill(dark)
      radius = bounds.height / 2
    case .plain:
      text = lit ? Style.title(dark) : Style.faint(dark)
    case .inline:
      fill = lit ? Style.selection(dark) : .clear
      radius = 6
    case .icon:
      fill = lit ? Style.selection(dark) : .clear
      text = Style.detail(dark)
      radius = 8
    }
    if !isEnabled {
      text = text.withAlphaComponent(0.45)
      fill = fill.withAlphaComponent(fill.alphaComponent * (kind == .primary ? 0.4 : 0.6))
    }
    layer?.backgroundColor = fill.cgColor
    layer?.cornerRadius = radius
    layer?.borderWidth = bordered ? 1 : 0
    layer?.borderColor = Style.border(dark).cgColor
    let picture = symbolImage
    let leads = picture != nil && !words.isEmpty && kind != .inline
    // AppKit sets a picture hard against the words after it: a space keeps them apart.
    attributedTitle = NSAttributedString(
      string: leads ? " \(words)" : words,
      attributes: [.foregroundColor: text, .font: Style.buttonFont]
    )
    if let picture {
      image = picture
      imagePosition = words.isEmpty ? .imageOnly : kind == .inline ? .imageTrailing : .imageLeading
      contentTintColor = kind == .inline ? text.withAlphaComponent(0.7) : text
    } else {
      image = nil
      imagePosition = .noImage
    }
  }

  // MARK: Tests

  /// Whether the pointer is over the button now: scrolling moves a button under
  /// a pointer that stays put, and no entered or exited is sent for that.
  func syncHover(pointer: CGPoint? = nil) {
    let inside = RadiusNativeAddProjectDialogPresentation.pointerIsOver(self, pointer: pointer)
    if hovering != inside { hovering = inside }
  }

  /// What is drawn as the button's words.
  var debugDrawnTitle: String { attributedTitle.string.trimmingCharacters(in: .whitespaces) }
  func debugHover(_ inside: Bool) { hovering = inside }
}

/// A rounded box holding a plain text field, edged like the boxes of the card.
@MainActor
private final class RadiusNativeAddProjectField: NSView {
  let field = RadiusNativeTextField(frame: .zero)
  var dark = false { didSet { refresh() } }
  var placeholder = "" { didSet { refresh() } }
  /// An SF Symbol in a part of its own before the text, set off by a line.
  var symbol: String? {
    didSet {
      icon.image = symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }
      needsLayout = true
      refresh()
    }
  }
  private let icon = NSImageView(frame: .zero)
  private let divider = NSView(frame: .zero)

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.cornerRadius = RadiusNativeAddProjectDialogStyle.controlRadius
    layer?.cornerCurve = .continuous
    field.isBordered = false
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.isEditable = true
    field.isSelectable = true
    field.font = RadiusNativeAddProjectDialogStyle.bodyFont
    field.lineBreakMode = .byTruncatingHead
    field.cell?.usesSingleLineMode = true
    field.cell?.isScrollable = true
    icon.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular)
    divider.wantsLayer = true
    addSubview(icon)
    addSubview(divider)
    addSubview(field)
    refresh()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layout() {
    super.layout()
    let height: CGFloat = 18
    let lead: CGFloat = symbol == nil ? 0 : 40
    icon.isHidden = symbol == nil
    divider.isHidden = symbol == nil
    icon.frame = CGRect(x: 11, y: floor((bounds.height - 16) / 2), width: 20, height: 16)
    divider.frame = CGRect(x: lead, y: 0, width: 1, height: bounds.height)
    field.frame = CGRect(
      x: lead + 11, y: floor((bounds.height - height) / 2), width: max(0, bounds.width - lead - 22), height: height
    )
  }

  private func refresh() {
    typealias Style = RadiusNativeAddProjectDialogStyle
    layer?.backgroundColor = Style.box(dark).cgColor
    layer?.borderWidth = 1
    layer?.borderColor = Style.border(dark).cgColor
    icon.contentTintColor = Style.detail(dark)
    divider.layer?.backgroundColor = Style.border(dark).cgColor
    field.textColor = Style.title(dark)
    field.placeholderAttributedString = NSAttributedString(
      string: placeholder,
      attributes: [.foregroundColor: Style.faint(dark), .font: Style.bodyFont]
    )
  }
}

/// One Mac in the list: its name and how it is reached, what can be done with
/// it, and under that whatever has to be said about it. One that is already the
/// person's is picked by pressing its row.
@MainActor
private final class RadiusNativeAddProjectMachineRow: NSView {
  static let side: CGFloat = 12
  static let buttonHeight: CGFloat = 26

  let machine: RadiusNativeAddProjectMachine
  var onAction: ((String) -> Void)?
  var onSelect: ((String) -> Void)?
  private let dark: Bool
  private let icon = NSImageView(frame: .zero)
  private let nameLabel = RadiusNativeTextField(labelWithString: "")
  private let detailLabel = RadiusNativeTextField(labelWithString: "")
  private let statusLabel = RadiusNativeTextField(labelWithString: "")
  private let messageLabel = RadiusNativeTextField(wrappingLabelWithString: "")
  private let commandBox = RadiusNativeAddProjectFlippedView(frame: .zero)
  private let commandLabel = RadiusNativeTextField(wrappingLabelWithString: "")
  private let spinner = NSProgressIndicator(frame: .zero)
  private var actionButton: RadiusNativeAddProjectDialogButton?
  private var copyButton: RadiusNativeAddProjectDialogButton?

  override var isFlipped: Bool { true }

  init(machine: RadiusNativeAddProjectMachine, dark: Bool, index: Int) {
    self.machine = machine
    self.dark = dark
    super.init(frame: .zero)
    typealias Style = RadiusNativeAddProjectDialogStyle
    wantsLayer = true

    icon.image = machine.kind.image
    icon.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular)
    icon.contentTintColor = Style.detail(dark)
    addSubview(icon)

    nameLabel.stringValue = machine.name
    nameLabel.font = Style.nameFont
    nameLabel.textColor = Style.title(dark)
    nameLabel.lineBreakMode = .byTruncatingTail
    addSubview(nameLabel)

    detailLabel.stringValue = machine.detail
    detailLabel.font = Style.smallFont
    detailLabel.textColor = Style.faint(dark)
    detailLabel.lineBreakMode = .byTruncatingMiddle
    addSubview(detailLabel)

    statusLabel.font = Style.smallFont
    statusLabel.alignment = .right
    addSubview(statusLabel)

    spinner.style = .spinning
    spinner.controlSize = .small
    spinner.isDisplayedWhenStopped = false
    spinner.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    addSubview(spinner)

    switch machine.state {
    case .added:
      statusLabel.stringValue = "✓ Added"
      statusLabel.textColor = Style.success(dark)
    case .working:
      statusLabel.stringValue = ""
      spinner.startAnimation(nil)
    case .available, .needsTerminal, .needsInstall, .failed:
      statusLabel.stringValue = ""
    }

    if !machine.actionLabel.isEmpty, machine.state != .working, machine.state != .added {
      let button = RadiusNativeAddProjectDialogButton(frame: .zero)
      button.kind = .compact
      button.dark = dark
      button.title = machine.actionLabel
      button.target = self
      button.action = #selector(actionPressed)
      button.setAccessibilityIdentifier("radius.add-project.machine.\(index).action")
      addSubview(button)
      actionButton = button
    }

    messageLabel.stringValue = machine.message
    messageLabel.font = Style.smallFont
    messageLabel.textColor = machine.state == .failed ? Style.problem(dark) : Style.detail(dark)
    messageLabel.isSelectable = true
    messageLabel.isHidden = machine.message.isEmpty
    messageLabel.setAccessibilityIdentifier("radius.add-project.machine.\(index).message")
    addSubview(messageLabel)

    commandBox.wantsLayer = true
    commandBox.layer?.backgroundColor = Style.input(dark).cgColor
    commandBox.layer?.cornerRadius = 8
    commandBox.layer?.cornerCurve = .continuous
    commandBox.isHidden = machine.command.isEmpty
    addSubview(commandBox)
    commandLabel.stringValue = machine.command
    commandLabel.font = Style.commandFont
    commandLabel.textColor = Style.title(dark)
    commandLabel.isSelectable = true
    commandLabel.setAccessibilityIdentifier("radius.add-project.machine.\(index).command")
    commandBox.addSubview(commandLabel)
    if !machine.command.isEmpty {
      let copy = RadiusNativeAddProjectDialogButton(frame: .zero)
      copy.kind = .compact
      copy.dark = dark
      copy.title = "Copy"
      copy.target = self
      copy.action = #selector(copyPressed)
      copy.setAccessibilityIdentifier("radius.add-project.machine.\(index).copy")
      commandBox.addSubview(copy)
      copyButton = copy
    }

    setAccessibilityElement(true)
    setAccessibilityRole(.group)
    setAccessibilityLabel([machine.name, machine.detail, statusLabel.stringValue].filter { !$0.isEmpty }.joined(separator: ", "))
    setAccessibilityIdentifier("radius.add-project.machine.\(index)")
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  private static func messageWidth(_ width: CGFloat) -> CGFloat { max(0, width - side * 2 - 22) }
  private static let copyWidth: CGFloat = 54
  private static func commandTextWidth(_ width: CGFloat) -> CGFloat {
    max(0, messageWidth(width) - 10 - 8 - copyWidth - 6)
  }

  static func height(for machine: RadiusNativeAddProjectMachine, width: CGFloat) -> CGFloat {
    typealias Style = RadiusNativeAddProjectDialogStyle
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    var height = Style.rowMinHeight
    if !machine.message.isEmpty {
      height += Presentation.textHeight(machine.message, font: Style.smallFont, width: messageWidth(width)) + 6
    }
    if !machine.command.isEmpty {
      height += commandHeight(machine.command, width: width) + 8
    }
    if !machine.message.isEmpty || !machine.command.isEmpty { height += 4 }
    return height
  }

  private static func commandHeight(_ command: String, width: CGFloat) -> CGFloat {
    let text = RadiusNativeAddProjectDialogPresentation.textHeight(
      command,
      font: RadiusNativeAddProjectDialogStyle.commandFont,
      width: commandTextWidth(width)
    )
    return max(buttonHeight + 8, text + 14)
  }

  override func layout() {
    super.layout()
    typealias Style = RadiusNativeAddProjectDialogStyle
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    let side = Self.side
    let top = Style.rowMinHeight
    icon.frame = CGRect(x: side - 2, y: floor((top - 16) / 2), width: 20, height: 16)

    var trailing = bounds.width - side
    if let actionButton {
      let width = actionButton.preferredWidth
      actionButton.frame = CGRect(x: trailing - width, y: floor((top - Self.buttonHeight) / 2), width: width, height: Self.buttonHeight)
      trailing = actionButton.frame.minX - 8
    }
    if machine.state == .working {
      spinner.frame = CGRect(x: trailing - 16, y: floor((top - 16) / 2), width: 16, height: 16)
      trailing = spinner.frame.minX - 8
    }
    if !statusLabel.stringValue.isEmpty {
      let width = ceil(statusLabel.attributedStringValue.size().width) + 6
      statusLabel.frame = CGRect(x: trailing - width, y: floor((top - 16) / 2), width: width, height: 16)
      trailing = statusLabel.frame.minX - 8
    }

    let textX = icon.frame.maxX + 8
    let available = max(0, trailing - textX)
    let nameWidth = min(ceil(nameLabel.attributedStringValue.size().width) + 4, available)
    nameLabel.frame = CGRect(x: textX, y: floor((top - 17) / 2), width: nameWidth, height: 17)
    let detailX = nameLabel.frame.maxX + 8
    detailLabel.frame = CGRect(x: detailX, y: floor((top - 16) / 2) + 1, width: max(0, trailing - detailX), height: 16)
    detailLabel.isHidden = detailLabel.frame.width < 24

    var y = top - 2
    let textWidth = Self.messageWidth(bounds.width)
    if !machine.message.isEmpty {
      let height = Presentation.textHeight(machine.message, font: Style.smallFont, width: textWidth)
      messageLabel.frame = CGRect(x: textX, y: y, width: textWidth, height: height)
      y += height + 6
    }
    if !machine.command.isEmpty {
      let height = Self.commandHeight(machine.command, width: bounds.width)
      commandBox.frame = CGRect(x: textX, y: y, width: textWidth, height: height)
      let commandWidth = Self.commandTextWidth(bounds.width)
      let commandTextHeight = Presentation.textHeight(machine.command, font: Style.commandFont, width: commandWidth)
      commandLabel.frame = CGRect(x: 10, y: floor((height - commandTextHeight) / 2), width: commandWidth, height: commandTextHeight)
      copyButton?.frame = CGRect(
        x: textWidth - Self.copyWidth - 6,
        y: floor((height - Self.buttonHeight) / 2),
        width: Self.copyWidth,
        height: Self.buttonHeight
      )
    }
  }

  override func mouseDown(with event: NSEvent) {
    guard let onSelect, machine.state == .added, !machine.machine.isEmpty else {
      super.mouseDown(with: event)
      return
    }
    onSelect(machine.machine)
  }

  override func accessibilityPerformPress() -> Bool {
    guard let onSelect, machine.state == .added, !machine.machine.isEmpty else { return false }
    onSelect(machine.machine)
    return true
  }

  @objc private func actionPressed() {
    onAction?(machine.id)
  }

  @objc private func copyPressed() {
    guard !machine.command.isEmpty else { return }
    RadiusNativeAddProjectDialogPresentation.copy(machine.command, to: .general)
    copyButton?.title = "Copied"
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
      self?.copyButton?.title = "Copy"
    }
  }

  /// The buttons in the row, lit or not by where the pointer is now.
  func syncHover(pointer: CGPoint? = nil) {
    actionButton?.syncHover(pointer: pointer)
    copyButton?.syncHover(pointer: pointer)
  }

  func debugPressAction() { actionPressed() }
}

/// One folder in the list of a Mac's folders: pressing it goes into it.
@MainActor
private final class RadiusNativeAddProjectFolderRow: NSView {
  let name: String
  var onOpen: ((String) -> Void)?
  /// Picked with the keyboard: the row Return goes into.
  var selected = false { didSet { refresh() } }
  private let dark: Bool
  private let icon = NSImageView(frame: .zero)
  private let label = RadiusNativeTextField(labelWithString: "")
  private var hovering = false { didSet { refresh() } }
  private var trackingArea: NSTrackingArea?

  override var isFlipped: Bool { true }

  init(name: String, dark: Bool, index: Int) {
    self.name = name
    self.dark = dark
    super.init(frame: .zero)
    typealias Style = RadiusNativeAddProjectDialogStyle
    wantsLayer = true
    icon.image = NSImage(systemSymbolName: "folder", accessibilityDescription: nil)
    icon.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular)
    icon.contentTintColor = Style.detail(dark)
    addSubview(icon)
    label.stringValue = name
    label.font = Style.bodyFont
    label.textColor = Style.title(dark)
    label.lineBreakMode = .byTruncatingMiddle
    label.usesSingleLineMode = true
    addSubview(label)
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
    setAccessibilityLabel(name)
    setAccessibilityIdentifier("radius.add-project.folder.\(index)")
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layout() {
    super.layout()
    icon.frame = CGRect(x: 14, y: floor((bounds.height - 16) / 2), width: 18, height: 16)
    label.frame = CGRect(x: 40, y: floor((bounds.height - 17) / 2), width: max(0, bounds.width - 54), height: 17)
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let trackingArea { removeTrackingArea(trackingArea) }
    let area = NSTrackingArea(
      rect: bounds,
      options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
      owner: self
    )
    addTrackingArea(area)
    trackingArea = area
  }

  override func mouseEntered(with event: NSEvent) { hovering = true }
  override func mouseExited(with event: NSEvent) { hovering = false }
  override func mouseDown(with event: NSEvent) {}

  override func mouseUp(with event: NSEvent) {
    guard bounds.contains(convert(event.locationInWindow, from: nil)) else { return }
    onOpen?(name)
  }

  override func accessibilityPerformPress() -> Bool {
    onOpen?(name)
    return true
  }

  override func isAccessibilitySelected() -> Bool { selected }

  /// Whether the pointer is over the row now. Scrolling moves rows under a pointer
  /// that stays put, and no entered or exited is sent for that.
  func syncHover(pointer: CGPoint? = nil) {
    let inside = RadiusNativeAddProjectDialogPresentation.pointerIsOver(self, pointer: pointer)
    if hovering != inside { hovering = inside }
  }

  private func refresh() {
    typealias Style = RadiusNativeAddProjectDialogStyle
    layer?.backgroundColor = (selected ? Style.pill(dark) : hovering ? Style.selection(dark) : .clear).cgColor
  }

  var debugLit: Bool { hovering }
}

/// One thing in the menu, as assistive software meets it: a choice that can be
/// pressed, or the words over a group of them.
@MainActor
private final class RadiusNativeAddProjectMenuElement: NSAccessibilityElement {
  var onPress: (() -> Void)?
  /// The choice that is in force now.
  var checked = false

  override func accessibilityPerformPress() -> Bool {
    guard let onPress else { return false }
    onPress()
    return true
  }
}

/// The menu on the place: this Mac, the person's other Macs, and the way to
/// add one, each with its picture. Drawn here, not by the system, so that it
/// looks the same wherever the card is and can be shown in a window that is
/// not on screen. With more in it than there is room for, it scrolls.
@MainActor
final class RadiusNativeAddProjectMenuView: NSView {
  struct Item: Equatable {
    enum Role: Equatable { case choice, header }
    let id: String
    let role: Role
    let title: String
    let symbol: String?
    let checked: Bool
  }

  static let rowHeight: CGFloat = 30
  static let headerHeight: CGFloat = 26
  static let inset: CGFloat = 5

  let items: [Item]
  var onChoose: ((String) -> Void)?
  private(set) var highlighted: Int? { didSet { if highlighted != oldValue { needsLayout = true } } }
  private let dark: Bool
  private let scroll = NSScrollView(frame: .zero)
  private let content = RadiusNativeAddProjectFlippedView(frame: .zero)
  private let highlight = NSView(frame: .zero)
  private var rows: [(icon: NSImageView, label: RadiusNativeTextField, check: NSImageView)] = []
  private var elements: [RadiusNativeAddProjectMenuElement] = []
  private var trackingArea: NSTrackingArea?
  /// What is lit was last moved by the keyboard, not the pointer.
  private var walkedByKeyboard = false

  override var isFlipped: Bool { true }

  init(items: [Item], dark: Bool) {
    self.items = items
    self.dark = dark
    super.init(frame: .zero)
    typealias Style = RadiusNativeAddProjectDialogStyle
    wantsLayer = true
    layer?.backgroundColor = Style.box(dark).cgColor
    layer?.cornerRadius = 12
    layer?.cornerCurve = .continuous
    layer?.borderWidth = 1
    layer?.borderColor = Style.border(dark).cgColor
    layer?.shadowColor = NSColor.black.cgColor
    layer?.shadowOpacity = dark ? 0.4 : 0.16
    layer?.shadowRadius = 14
    layer?.shadowOffset = CGSize(width: 0, height: -6)
    layer?.masksToBounds = false
    scroll.drawsBackground = false
    scroll.borderType = .noBorder
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.scrollerStyle = .overlay
    scroll.documentView = content
    scroll.wantsLayer = true
    scroll.layer?.cornerRadius = 12
    scroll.layer?.cornerCurve = .continuous
    scroll.layer?.masksToBounds = true
    addSubview(scroll)
    highlight.wantsLayer = true
    highlight.layer?.cornerRadius = 7
    highlight.layer?.cornerCurve = .continuous
    highlight.layer?.backgroundColor = Style.pill(dark).cgColor
    content.addSubview(highlight)
    rows = items.map { item in
      let icon = NSImageView(frame: .zero)
      icon.image = item.symbol.flatMap(RadiusNativeAddProjectDialogPresentation.picture(named:))
      icon.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular)
      icon.contentTintColor = Style.detail(dark)
      let label = RadiusNativeTextField(labelWithString: item.title)
      label.lineBreakMode = .byTruncatingMiddle
      label.usesSingleLineMode = true
      switch item.role {
      case .choice:
        label.font = Style.bodyFont
        label.textColor = Style.title(dark)
      case .header:
        label.font = Style.smallFont
        label.textColor = Style.faint(dark)
      }
      let check = NSImageView(frame: .zero)
      check.image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil)
      check.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 11, weight: .medium)
      check.contentTintColor = Style.title(dark)
      check.isHidden = !item.checked
      for view in [icon, label, check] as [NSView] {
        // The words and pictures are for the eye; what is said of each line is said by its element below.
        view.setAccessibilityElement(false)
        content.addSubview(view)
      }
      return (icon, label, check)
    }
    // What assistive software is given: each choice by its name, whether it is the one
    // picked, and a way to press it; the words over a group as words.
    elements = items.map { item in
      let element = RadiusNativeAddProjectMenuElement()
      element.setAccessibilityParent(self)
      element.setAccessibilityLabel(item.title)
      switch item.role {
      case .choice:
        element.setAccessibilityRole(.menuItem)
        // Said as a choice that is, or is not, the one in force.
        element.checked = item.checked
        element.setAccessibilitySelected(item.checked)
        if item.checked { element.setAccessibilityValue("✓") }
        element.setAccessibilityIdentifier("radius.add-project-dialog.menu.\(item.id)")
        element.onPress = { [weak self] in self?.onChoose?(item.id) }
      case .header:
        element.setAccessibilityRole(.staticText)
        element.setAccessibilityValue(item.title)
      }
      return element
    }
    setAccessibilityElement(true)
    setAccessibilityRole(.menu)
    setAccessibilityIdentifier("radius.add-project-dialog.menu")
    setAccessibilityChildren(elements)
    scroll.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(
      self, selector: #selector(scrolled), name: NSView.boundsDidChangeNotification, object: scroll.contentView
    )
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  private func height(_ item: Item) -> CGFloat {
    item.role == .header ? Self.headerHeight : Self.rowHeight
  }

  /// What everything in the menu comes to, top to bottom.
  private var contentHeight: CGFloat { items.map(height).reduce(0, +) + Self.inset * 2 }

  /// The size it would be with room for all of it. Where there is less room it is given less, and scrolls.
  var preferredSize: CGSize {
    typealias Style = RadiusNativeAddProjectDialogStyle
    let widest = items.map { item in
      NSAttributedString(
        string: item.title,
        attributes: [.font: item.role == .header ? Style.smallFont : Style.bodyFont]
      ).size().width
    }.max() ?? 0
    let width = min(320, max(190, ceil(widest) + Self.inset * 2 + 34 + 12 + 30))
    return CGSize(width: width, height: contentHeight)
  }

  /// Where an item is among everything in the menu, scrolled or not.
  private func frame(of index: Int) -> CGRect {
    let y = Self.inset + items[..<index].map(height).reduce(0, +)
    return CGRect(x: Self.inset, y: y, width: bounds.width - Self.inset * 2, height: height(items[index]))
  }

  override func layout() {
    super.layout()
    scroll.frame = bounds
    content.frame = CGRect(x: 0, y: 0, width: bounds.width, height: max(contentHeight, bounds.height))
    for (index, row) in rows.enumerated() {
      let frame = frame(of: index)
      let item = items[index]
      let textX = item.role == .header ? frame.minX + 9 : frame.minX + 34
      row.icon.isHidden = item.role == .header
      row.icon.frame = CGRect(x: frame.minX + 8, y: frame.minY + floor((frame.height - 16) / 2), width: 20, height: 16)
      row.check.frame = CGRect(x: frame.maxX - 24, y: frame.minY + floor((frame.height - 14) / 2), width: 14, height: 14)
      row.label.frame = CGRect(
        x: textX,
        y: frame.minY + floor((frame.height - 17) / 2) + (item.role == .header ? 2 : 0),
        width: max(0, frame.maxX - 30 - textX),
        height: 17
      )
    }
    if let highlighted {
      highlight.isHidden = false
      highlight.frame = frame(of: highlighted)
    } else {
      highlight.isHidden = true
    }
    placeElements()
  }

  /// Tells assistive software where each line is on the screen, as the menu is scrolled now.
  private func placeElements() {
    guard let window else { return }
    for (index, element) in elements.enumerated() {
      let inWindow = content.convert(frame(of: index), to: nil)
      element.setAccessibilityFrame(window.convertToScreen(inWindow))
    }
  }

  private func choice(at event: NSEvent) -> Int? { choice(atWindowPoint: event.locationInWindow) }

  /// The choice at a place in the window, as the menu is scrolled now; nil off the menu and on the words over a group.
  private func choice(atWindowPoint windowPoint: CGPoint) -> Int? {
    guard scroll.frame.contains(convert(windowPoint, from: nil)) else { return nil }
    let point = content.convert(windowPoint, from: nil)
    return items.indices.first { items[$0].role == .choice && frame(of: $0).contains(point) }
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let trackingArea { removeTrackingArea(trackingArea) }
    // One area for the whole menu: the row under the pointer is worked out from where the pointer is.
    let area = NSTrackingArea(
      rect: bounds,
      options: [.mouseEnteredAndExited, .mouseMoved, .activeInKeyWindow, .inVisibleRect],
      owner: self
    )
    addTrackingArea(area)
    trackingArea = area
  }

  override func mouseMoved(with event: NSEvent) {
    walkedByKeyboard = false
    highlighted = choice(at: event)
  }

  override func mouseEntered(with event: NSEvent) {
    walkedByKeyboard = false
    highlighted = choice(at: event)
  }
  override func mouseExited(with event: NSEvent) { highlighted = nil }
  override func mouseDown(with event: NSEvent) { highlighted = choice(at: event) }

  override func mouseUp(with event: NSEvent) {
    guard let index = choice(at: event) else { return }
    onChoose?(items[index].id)
  }

  @objc private func scrolled() {
    placeElements()
    syncHighlight()
  }

  /// After the menu has moved under the pointer: what is lit is what the pointer is over now.
  /// Not while the keyboard is walking the menu: there the scrolling follows what is lit.
  private func syncHighlight(pointer: CGPoint? = nil) {
    guard !walkedByKeyboard, let window else { return }
    let at = pointer ?? window.mouseLocationOutsideOfEventStream
    // A pointer that is somewhere else has nothing to say about the menu.
    guard bounds.contains(convert(at, from: nil)) else { return }
    highlighted = choice(atWindowPoint: at)
  }

  /// Moves the highlight to the next thing that can be chosen, down or up, going round at the ends,
  /// and brings it into sight.
  func move(by step: Int) {
    let choices = items.indices.filter { items[$0].role == .choice }
    guard !choices.isEmpty else { return }
    walkedByKeyboard = true
    if let highlighted, let at = choices.firstIndex(of: highlighted) {
      self.highlighted = choices[(at + step + choices.count) % choices.count]
    } else {
      self.highlighted = step > 0 ? choices.first : choices.last
    }
    reveal()
  }

  func chooseHighlighted() {
    guard let highlighted else { return }
    onChoose?(items[highlighted].id)
  }

  func highlight(id: String) {
    walkedByKeyboard = true
    highlighted = items.firstIndex { $0.id == id && $0.role == .choice }
    reveal()
  }

  private func reveal() {
    guard let highlighted else { return }
    layoutSubtreeIfNeeded()
    // With the words over its group, when it is the first under them.
    var frame = frame(of: highlighted)
    if highlighted > 0, items[highlighted - 1].role == .header { frame = frame.union(self.frame(of: highlighted - 1)) }
    content.scrollToVisible(frame.insetBy(dx: 0, dy: -Self.inset))
    NSAccessibility.post(element: elements[highlighted], notification: .focusedUIElementChanged)
  }

  // MARK: Tests

  /// What assistive software is told of each line: what kind of thing it is, its name, and whether it is the one picked.
  var debugAccessibleLines: [String] {
    elements.map { element in
      let role = element.accessibilityRole() == .menuItem ? "item" : "words"
      return "\(role):\(element.accessibilityLabel() ?? "")\(element.checked ? " ✓" : "")"
    }
  }
  func debugPressAccessible(_ index: Int) -> Bool { elements[index].accessibilityPerformPress() }
  /// The part of everything in the menu that is in sight.
  var debugVisible: CGRect { scroll.contentView.bounds }
  /// Scrolls the menu with the pointer held at a place in the window.
  func debugScroll(to y: CGFloat, pointer: CGPoint) {
    scroll.contentView.scroll(to: CGPoint(x: 0, y: y))
    scroll.reflectScrolledClipView(scroll.contentView)
    placeElements()
    syncHighlight(pointer: pointer)
  }
  /// As if the pointer had moved to a place in the window.
  func debugPoint(at pointer: CGPoint) {
    walkedByKeyboard = false
    highlighted = choice(atWindowPoint: pointer)
  }
  /// Where a line of the menu is in the window now, at its middle.
  func debugCentre(of index: Int) -> CGPoint {
    let frame = frame(of: index)
    return content.convert(CGPoint(x: frame.midX, y: frame.midY), to: nil)
  }
  func debugFrame(of index: Int) -> CGRect { frame(of: index) }
}

/// macOS takes a few hundred milliseconds to make its first folder picker in an
/// app. While the card is up one is kept made, so the one "Add" asks for comes
/// up without that wait.
@MainActor
enum RadiusNativeAddProjectPickerWarmup {
  private static var panel: NSOpenPanel?
  private static var wanted = false

  static func begin() {
    // Not in tests, and not before the app runs its loop: there is no picker to come.
    guard !wanted, NSApp?.isRunning == true else { return }
    wanted = true
    // After the card has been drawn: making the picker holds the main thread for a moment.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
      if wanted, panel == nil { panel = NSOpenPanel() }
    }
  }

  static func end() {
    wanted = false
    panel = nil
  }
}

@MainActor
final class RadiusNativeAddProjectOverlayView: NSView, NSTextFieldDelegate {
  var onEvent: ((RadiusNativeAddProjectDialogEvent) -> Void)?
  private(set) var request: RadiusNativeAddProjectDialogRequest
  private(set) var place: RadiusNativeAddProjectPlace = .thisMac
  private(set) var face: RadiusNativeAddProjectFace = .project

  private let card = RadiusNativeAddProjectFlippedView(frame: .zero)
  private let titleLabel = RadiusNativeTextField(labelWithString: "")
  private let closeButton = RadiusNativeAddProjectDialogButton(frame: .zero)
  // The project: its name, and the folder or the question that asks for one.
  private let nameField = RadiusNativeAddProjectField(frame: .zero)
  private let sourceHeader = RadiusNativeTextField(labelWithString: "")
  private let chosenPlaceIcon = NSImageView(frame: .zero)
  private let chosenPlaceLabel = RadiusNativeTextField(labelWithString: "")
  private let placeBox = RadiusNativeAddProjectFlippedView(frame: .zero)
  private let leadLabel = RadiusNativeTextField(labelWithString: "")
  private let placeButton = RadiusNativeAddProjectDialogButton(frame: .zero)
  private let chooseButton = RadiusNativeAddProjectDialogButton(frame: .zero)
  private let chosenIcon = NSImageView(frame: .zero)
  private let chosenLabel = RadiusNativeTextField(labelWithString: "")
  private let clearButton = RadiusNativeAddProjectDialogButton(frame: .zero)
  private let createButton = RadiusNativeAddProjectDialogButton(frame: .zero)
  // Adding a Mac.
  private let machinesHeader = RadiusNativeTextField(labelWithString: "")
  private let listBox = RadiusNativeAddProjectFlippedView(frame: .zero)
  private let listScroll = NSScrollView(frame: .zero)
  private let listContent = RadiusNativeAddProjectFlippedView(frame: .zero)
  private let listNote = RadiusNativeTextField(wrappingLabelWithString: "")
  private let targetHeader = RadiusNativeTextField(labelWithString: "")
  private let targetField = RadiusNativeAddProjectField(frame: .zero)
  private let targetButton = RadiusNativeAddProjectDialogButton(frame: .zero)
  // The folders of a Mac.
  private let upButton = RadiusNativeAddProjectDialogButton(frame: .zero)
  private let pathField = RadiusNativeAddProjectField(frame: .zero)
  private let folderBox = RadiusNativeAddProjectFlippedView(frame: .zero)
  private let folderScroll = NSScrollView(frame: .zero)
  private let folderContent = RadiusNativeAddProjectFlippedView(frame: .zero)
  private let folderNote = RadiusNativeTextField(wrappingLabelWithString: "")
  private let noteLabel = RadiusNativeTextField(wrappingLabelWithString: "")
  private let cancelButton = RadiusNativeAddProjectDialogButton(frame: .zero)
  private let useButton = RadiusNativeAddProjectDialogButton(frame: .zero)
  private var rows: [RadiusNativeAddProjectMachineRow] = []
  private var folderRows: [RadiusNativeAddProjectFolderRow] = []
  private var placeMenu: RadiusNativeAddProjectMenuView?
  /// The folder whose rows are built, so an update that changes nothing about them leaves them be.
  private var builtFolders: RadiusNativeAddProjectFolders?
  /// The path last put in the field from an answer: what the person types over it is theirs until the next answer.
  private var shownPath: String?
  /// The row of the folder list picked with the keyboard.
  private var folderSelection: Int?
  /// What went wrong is about what was asked for: typing again clears it here.
  private var problemDismissed = false
  /// A reading or a check has gone on long enough to be worth showing. One that is over
  /// sooner changes nothing on the card: no dimming and no "checking" for a blink.
  private var waitShown = false
  private var waitTimer: DispatchWorkItem?
  /// The Macs whose home folder was read ahead while the card has been up: once each.
  private var readAheadMacs = Set<String>()
  /// How long a reading or a check goes on before the card shows that it is waiting.
  static let showsWaitAfter: TimeInterval = 0.3

  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }

  init(request: RadiusNativeAddProjectDialogRequest, frame: CGRect) {
    self.request = request
    super.init(frame: frame)
    if request.source == .connectHost {
      face = .addMac
    } else if let chosen = request.chosen, !chosen.machine.isEmpty {
      place = .machine(chosen.machine)
    } else if request.source == .otherMac {
      // One of the person's other Macs when there is one; else the way to get one.
      if let first = RadiusNativeAddProjectDialogPresentation.addedMachines(request.machines).first {
        place = .machine(first)
      } else {
        face = .addMac
      }
    }
    wantsLayer = true
    layer?.zPosition = RadiusNativeChromeLayer.overlay
    configure()
    refresh()
    setAccessibilityElement(true)
    setAccessibilityRole(.group)
    setAccessibilityLabel(titleLabel.stringValue)
    setAccessibilityIdentifier("radius.add-project-dialog")
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  /// The card is up: what the person is likeliest to ask for next is asked for now.
  func didAppear() {
    readAhead()
  }

  /// Reads the home folder of the Mac that is picked before it is asked for, so its folders are there when it is.
  private func readAhead() {
    guard case let .machine(machine) = place, request.chosen == nil, folders == nil,
      readAheadMacs.insert(machine).inserted
    else { return }
    emit(.listFolders(machine: machine, path: ""))
  }

  /// Something is being read or checked, and the card is waiting on it.
  private var waiting: Bool {
    request.busy || (face == .folders && (folders?.loading ?? true))
  }

  /// Starts and stops the clock on a wait. Only one that outlasts it is shown.
  private func trackWait() {
    guard waiting else {
      waitTimer?.cancel()
      waitTimer = nil
      waitShown = false
      return
    }
    guard waitTimer == nil, !waitShown else { return }
    let timer = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.waitTimer = nil
      guard self.waiting else { return }
      self.waitShown = true
      self.refresh()
    }
    waitTimer = timer
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.showsWaitAfter, execute: timer)
  }

  /// What is known of the folders on the Mac that is picked.
  private var folders: RadiusNativeAddProjectFolders? {
    guard case let .machine(machine) = place, let folders = request.folders, folders.machine == machine
    else { return nil }
    return folders
  }

  /// A folder is being chosen or checked: nothing else is started until that is over.
  private var occupied: Bool { request.busy || request.picking }

  private var typedName: String {
    nameField.field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  // MARK: Updates

  func update(_ next: RadiusNativeAddProjectDialogRequest) {
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    let previous = request
    // A new answer is shown again, even after an earlier one was typed past.
    if next.folderError != previous.folderError || next.folders?.error != previous.folders?.error || next.busy {
      problemDismissed = false
    }
    // Each answer about a Mac's folders is put in the path field, also one that names the folder already shown.
    if next.folders?.loading == true { shownPath = nil }
    request = next
    if face == .addMac, request.source != .connectHost,
      let fresh = Presentation.newlyAdded(previous: previous.machines, next: next.machines)
    {
      // The Mac that was just added is the one the person means: back to the question, with it picked.
      place = .machine(fresh)
      face = .project
    }
    if let chosen = next.chosen, chosen != previous.chosen {
      // A folder was chosen: it stands on the card, to be named and made a project.
      place = chosen.machine.isEmpty ? .thisMac : .machine(chosen.machine)
      face = .project
    }
    let kept = Presentation.place(place, among: next.machines)
    if kept != place, next.chosen == nil {
      place = kept
      if face == .folders { face = .project }
    }
    refresh()
    if placeMenu != nil { showMenu() }
  }

  private func refresh() {
    typealias Style = RadiusNativeAddProjectDialogStyle
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    let dark = request.dark
    trackWait()
    // A check that has only just begun is not shown: what it would grey out stays as it is.
    let checking = request.busy && waitShown
    layer?.backgroundColor = Style.scrim(dark).cgColor
    card.layer?.backgroundColor = Style.background(dark).cgColor
    card.layer?.borderColor = Style.border(dark).cgColor
    card.layer?.shadowOpacity = dark ? 0.36 : 0.18

    let title = request.source == .connectHost ? "Connect Remote Host" : Presentation.title(face, place: place)
    titleLabel.stringValue = title
    titleLabel.textColor = Style.title(dark)
    card.setAccessibilityLabel(title)
    closeButton.dark = dark

    for box in [placeBox, listBox, folderBox] {
      box.layer?.backgroundColor = Style.box(dark).cgColor
      box.layer?.borderColor = Style.border(dark).cgColor
    }
    let chosen = request.chosen
    nameField.dark = dark
    // What the project is called when nothing is typed: the folder's own name.
    nameField.placeholder = chosen.map(\.name) ?? Presentation.namePlaceholder
    nameField.field.isEnabled = !checking
    sourceHeader.stringValue = Presentation.sourceHeader
    sourceHeader.textColor = Style.title(dark)
    chosenPlaceLabel.stringValue = chosen?.machine ?? ""
    chosenPlaceLabel.textColor = Style.faint(dark)
    chosenPlaceIcon.image = chosen.flatMap { folder in
      request.machines.first { $0.state == .added && $0.machine == folder.machine }?.kind.image
    } ?? RadiusNativeAddProjectComputerKind.desktop.image
    chosenPlaceIcon.contentTintColor = Style.faint(dark)
    leadLabel.stringValue = Presentation.sourceLead
    leadLabel.textColor = Style.lead(dark)
    placeButton.dark = dark
    placeButton.title = Presentation.placeTitle(place)
    placeButton.isEnabled = !occupied
    placeButton.setAccessibilityLabel("\(Presentation.sourceLead) \(Presentation.placeTitle(place))")
    chooseButton.dark = dark
    chooseButton.title = request.picking ? Presentation.openingPicker : Presentation.chooseFolder
    chooseButton.isEnabled = !occupied
    chosenIcon.contentTintColor = Style.detail(dark)
    chosenLabel.stringValue = chosen?.name ?? ""
    chosenLabel.textColor = Style.title(dark)
    chosenLabel.toolTip = chosen?.path
    clearButton.dark = dark
    clearButton.isEnabled = !occupied
    createButton.dark = dark
    refreshCreate()

    machinesHeader.stringValue = Presentation.machinesHeader
    machinesHeader.textColor = Style.faint(dark)
    listNote.stringValue = request.machinesNote
    listNote.textColor = Style.detail(dark)
    targetHeader.stringValue = Presentation.targetHeader
    targetHeader.textColor = Style.faint(dark)
    targetField.dark = dark
    targetField.placeholder = Presentation.targetPlaceholder
    targetButton.dark = dark
    targetButton.isEnabled = !checking

    upButton.dark = dark
    pathField.dark = dark
    cancelButton.dark = dark
    cancelButton.title = request.source == .connectHost ? "Done" : face == .project ? Presentation.cancel : Presentation.back
    // Going back in the middle of a check would leave it to finish behind the person's back.
    cancelButton.isEnabled = face == .project || !checking
    useButton.dark = dark

    refreshFolders()
    if face == .addMac { rebuildRows() }
    needsLayout = true
    layoutSubtreeIfNeeded()
  }

  /// A project can be made of a folder, or of a name alone.
  private func refreshCreate() {
    createButton.isEnabled = !occupied && (request.chosen != nil || !typedName.isEmpty)
  }

  /// The folders face: the path, the rows, what is said in place of them, and what went wrong.
  private func refreshFolders() {
    typealias Style = RadiusNativeAddProjectDialogStyle
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    let dark = request.dark
    guard face == .folders, case let .machine(machine) = place else {
      noteLabel.stringValue = ""
      return
    }
    let folders = folders
    pathField.placeholder = Presentation.pathPlaceholder(machine: machine)
    // Each answer puts its folder in the field; between answers the field is the person's.
    if let folders, !folders.loading, folders.error.isEmpty, shownPath != folders.path {
      shownPath = folders.path
      pathField.field.stringValue = folders.path
    }
    // A reading or a check is shown once it has gone on a while; until then the card is as it was.
    let reading = (folders?.loading ?? true) && waitShown
    let checking = request.busy && waitShown
    let path = folders?.path ?? ""
    pathField.field.isEnabled = !checking
    upButton.isEnabled = !checking && Presentation.parent(of: path) != nil
    useButton.isEnabled = !checking
      && (!path.isEmpty || !pathField.field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

    if builtFolders?.path != folders?.path || builtFolders?.names != folders?.names {
      builtFolders = folders
      folderSelection = nil
      folderRows.forEach { $0.removeFromSuperview() }
      folderRows = (folders?.names ?? []).enumerated().map { index, name in
        let row = RadiusNativeAddProjectFolderRow(name: name, dark: dark, index: index)
        row.onOpen = { [weak self] name in self?.open(folder: name) }
        folderContent.addSubview(row)
        return row
      }
      folderScroll.contentView.scroll(to: .zero)
    }
    for (index, row) in folderRows.enumerated() { row.selected = index == folderSelection }
    // While another folder is read, the last one's stay put: nothing jumps. They dim only if it takes a while.
    folderContent.alphaValue = reading || checking ? 0.45 : 1
    if !folderRows.isEmpty {
      folderNote.stringValue = ""
    } else if folders?.loading ?? true {
      folderNote.stringValue = reading ? Presentation.readingFolders(machine: machine) : ""
    } else {
      folderNote.stringValue = Presentation.noFolders
    }
    folderNote.textColor = Style.faint(dark)

    let problem = [folders?.error ?? "", request.folderError].first { !$0.isEmpty } ?? ""
    if checking {
      noteLabel.stringValue = Presentation.checkingFolder
      noteLabel.textColor = Style.detail(dark)
    } else if !request.busy {
      noteLabel.stringValue = problemDismissed ? "" : problem
      noteLabel.textColor = Style.problem(dark)
    }
    // During a check that is not shown yet, what was said before stays said: nothing comes and goes for a blink.
  }

  private func rebuildRows() {
    rows.forEach { $0.removeFromSuperview() }
    rows = request.machines.enumerated().map { index, machine in
      let row = RadiusNativeAddProjectMachineRow(machine: machine, dark: request.dark, index: index)
      row.onAction = { [weak self] id in self?.onEvent?(.addMachine(id: id)) }
      if request.source != .connectHost {
        row.onSelect = { [weak self] machine in self?.choose(.machine(machine)) }
      }
      listContent.addSubview(row)
      return row
    }
  }

  // MARK: Layout

  private func configure() {
    typealias Style = RadiusNativeAddProjectDialogStyle
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    card.wantsLayer = true
    card.layer?.cornerRadius = Style.cornerRadius
    card.layer?.cornerCurve = .continuous
    card.layer?.borderWidth = 1
    card.layer?.shadowColor = NSColor.black.cgColor
    card.layer?.shadowRadius = 28
    card.layer?.shadowOffset = CGSize(width: 0, height: -12)
    card.setAccessibilityElement(true)
    card.setAccessibilityRole(.group)
    card.setAccessibilityIdentifier("radius.add-project-dialog.card")
    addSubview(card)

    titleLabel.font = Style.titleFont
    titleLabel.lineBreakMode = .byTruncatingMiddle
    titleLabel.setAccessibilityIdentifier("radius.add-project-dialog.title")
    closeButton.kind = .icon
    closeButton.symbol = "xmark"
    closeButton.target = self
    closeButton.action = #selector(closePressed)
    closeButton.setAccessibilityLabel("Close")
    closeButton.setAccessibilityIdentifier("radius.add-project-dialog.close")

    nameField.symbol = "folder"
    nameField.field.delegate = self
    nameField.field.setAccessibilityLabel(Presentation.namePlaceholder)
    nameField.field.setAccessibilityIdentifier("radius.add-project-dialog.name")
    sourceHeader.font = Style.nameFont
    chosenPlaceLabel.font = Style.bodyFont
    chosenPlaceLabel.lineBreakMode = .byTruncatingMiddle
    chosenPlaceIcon.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 12, weight: .regular)

    for box in [placeBox, listBox, folderBox] {
      box.wantsLayer = true
      box.layer?.cornerRadius = Style.boxRadius
      box.layer?.cornerCurve = .continuous
      box.layer?.borderWidth = 1
      box.layer?.masksToBounds = true
    }
    leadLabel.font = Style.bodyFont
    placeButton.kind = .inline
    placeButton.symbol = "chevron.down"
    placeButton.target = self
    placeButton.action = #selector(placePressed)
    placeButton.setAccessibilityIdentifier("radius.add-project-dialog.source")
    chooseButton.kind = .pill
    chooseButton.symbol = "folder.badge.plus"
    chooseButton.target = self
    chooseButton.action = #selector(choosePressed)
    chooseButton.setAccessibilityIdentifier("radius.add-project-dialog.choose")
    chosenIcon.image = NSImage(systemSymbolName: "folder", accessibilityDescription: nil)
    chosenIcon.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular)
    chosenLabel.font = Style.bodyFont
    chosenLabel.lineBreakMode = .byTruncatingMiddle
    chosenLabel.usesSingleLineMode = true
    chosenLabel.setAccessibilityIdentifier("radius.add-project-dialog.chosen")
    clearButton.kind = .icon
    clearButton.symbol = "xmark"
    clearButton.target = self
    clearButton.action = #selector(clearPressed)
    clearButton.setAccessibilityLabel(Presentation.removeFolder)
    clearButton.setAccessibilityIdentifier("radius.add-project-dialog.clear")
    for view in [leadLabel, placeButton, chooseButton, chosenIcon, chosenLabel, clearButton] as [NSView] {
      placeBox.addSubview(view)
    }
    createButton.kind = .primary
    createButton.title = Presentation.createProject
    createButton.target = self
    createButton.action = #selector(createPressed)
    createButton.setAccessibilityIdentifier("radius.add-project-dialog.create")

    machinesHeader.font = Style.smallFont
    targetHeader.font = Style.smallFont
    noteLabel.font = Style.smallFont
    noteLabel.isSelectable = true
    noteLabel.setAccessibilityIdentifier("radius.add-project-dialog.note")
    for (scroll, content, note) in [(listScroll, listContent, listNote), (folderScroll, folderContent, folderNote)] {
      scroll.drawsBackground = false
      scroll.borderType = .noBorder
      scroll.hasVerticalScroller = true
      scroll.autohidesScrollers = true
      // An overlay scroller takes no width from the rows, whatever the system setting.
      scroll.scrollerStyle = .overlay
      scroll.documentView = content
      note.font = Style.bodyFont
      note.alignment = .center
      // Rows move under a pointer that stays put: what is lit is worked out again as they do.
      scroll.contentView.postsBoundsChangedNotifications = true
      NotificationCenter.default.addObserver(
        self, selector: #selector(listScrolled), name: NSView.boundsDidChangeNotification, object: scroll.contentView
      )
    }
    listScroll.setAccessibilityIdentifier("radius.add-project-dialog.machines")
    listBox.addSubview(listScroll)
    listBox.addSubview(listNote)
    folderScroll.setAccessibilityIdentifier("radius.add-project-dialog.folders")
    folderBox.addSubview(folderScroll)
    folderBox.addSubview(folderNote)

    targetField.field.delegate = self
    targetField.field.setAccessibilityIdentifier("radius.add-project-dialog.target")
    targetField.field.setAccessibilityLabel(Presentation.targetHeader)
    targetButton.kind = .compact
    targetButton.title = "Add"
    targetButton.target = self
    targetButton.action = #selector(targetPressed)
    targetButton.setAccessibilityIdentifier("radius.add-project-dialog.target-add")

    upButton.kind = .icon
    upButton.symbol = "arrow.up"
    upButton.target = self
    upButton.action = #selector(upPressed)
    upButton.setAccessibilityLabel("The folder above")
    upButton.setAccessibilityIdentifier("radius.add-project-dialog.up")
    pathField.field.delegate = self
    pathField.field.setAccessibilityIdentifier("radius.add-project-dialog.folder")

    cancelButton.kind = .plain
    cancelButton.target = self
    cancelButton.action = #selector(cancelPressed)
    cancelButton.setAccessibilityIdentifier("radius.add-project-dialog.cancel")
    useButton.kind = .primary
    useButton.title = Presentation.useFolder
    useButton.target = self
    useButton.action = #selector(usePressed)
    useButton.setAccessibilityIdentifier("radius.add-project-dialog.primary")

    for view in [
      titleLabel, closeButton, nameField, sourceHeader, chosenPlaceIcon, chosenPlaceLabel, placeBox,
      machinesHeader, listBox, targetHeader, targetField, targetButton,
      upButton, pathField, folderBox, noteLabel, cancelButton, useButton, createButton,
    ] as [NSView] {
      card.addSubview(view)
    }
    setAccessibilityChildren([card])
  }

  private var contentWidth: CGFloat {
    RadiusNativeAddProjectDialogStyle.width - RadiusNativeAddProjectDialogStyle.padding * 2
  }

  /// Lays the face that is up out top to bottom and returns the card's height.
  /// A list is the part that gives way: it scrolls, so it can be any height.
  @discardableResult
  private func layoutCard(listLimit: CGFloat) -> CGFloat {
    typealias Style = RadiusNativeAddProjectDialogStyle
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    let x = Style.padding
    let width = contentWidth
    var y = Style.topPadding

    let closeSize: CGFloat = 26
    titleLabel.frame = CGRect(x: x, y: y, width: width - closeSize - 8, height: Style.titleHeight)
    closeButton.frame = CGRect(x: x + width - closeSize + 4, y: y - 1, width: closeSize, height: closeSize)
    y += Style.titleHeight + Style.titleGap

    let chosen = request.chosen
    for view in [nameField, sourceHeader, placeBox, createButton] as [NSView] { view.isHidden = face != .project }
    for view in [chosenPlaceIcon, chosenPlaceLabel] as [NSView] {
      view.isHidden = face != .project || (chosen?.machine.isEmpty ?? true)
    }
    for view in [machinesHeader, listBox, targetHeader, targetField, targetButton] as [NSView] {
      view.isHidden = face != .addMac
    }
    for view in [upButton, pathField, folderBox, useButton] as [NSView] {
      view.isHidden = face != .folders
    }

    switch face {
    case .project:
      nameField.frame = CGRect(x: x, y: y, width: width, height: Style.nameFieldHeight)
      y += Style.nameFieldHeight + 16
      sourceHeader.frame = CGRect(x: x, y: y, width: 140, height: 18)
      // The Mac the folder is on, said at the far end of the same line.
      let placeWidth = min(ceil(chosenPlaceLabel.attributedStringValue.size().width) + 4, width - 180)
      chosenPlaceLabel.frame = CGRect(x: x + width - placeWidth, y: y, width: placeWidth, height: 18)
      chosenPlaceIcon.frame = CGRect(x: chosenPlaceLabel.frame.minX - 24, y: y + 1, width: 20, height: 16)
      y += 18 + 8

      for view in [leadLabel, placeButton, chooseButton] as [NSView] { view.isHidden = chosen != nil }
      for view in [chosenIcon, chosenLabel, clearButton] as [NSView] { view.isHidden = chosen == nil }
      if chosen != nil {
        let height = Style.chosenBoxHeight
        placeBox.frame = CGRect(x: x, y: y, width: width, height: height)
        chosenIcon.frame = CGRect(x: 14, y: floor((height - 16) / 2), width: 18, height: 16)
        clearButton.frame = CGRect(x: width - 12 - 26, y: floor((height - 26) / 2), width: 26, height: 26)
        chosenLabel.frame = CGRect(x: 40, y: floor((height - 17) / 2), width: clearButton.frame.minX - 48, height: 17)
        y += height
      } else {
        placeBox.frame = CGRect(x: x, y: y, width: width, height: Style.placeBoxHeight)
        // The sentence, as one line in the middle: its words, then the place it is about.
        let leadWidth = ceil(leadLabel.attributedStringValue.size().width) + 2
        let placeWidth = min(placeButton.preferredWidth, width - leadWidth - 32)
        let lineX = floor((width - leadWidth - placeWidth) / 2)
        leadLabel.frame = CGRect(x: lineX, y: 26, width: leadWidth, height: 18)
        // The button starts clear of the words before it, so what lights up under the pointer does not
        // touch them; that gap and the button's own side margin are the space between the words.
        placeButton.frame = CGRect(x: lineX + leadWidth + Style.placeGap, y: 23, width: placeWidth, height: 24)
        let chooseWidth = chooseButton.preferredWidth
        chooseButton.frame = CGRect(x: floor((width - chooseWidth) / 2), y: 58, width: chooseWidth, height: 28)
        y += Style.placeBoxHeight
      }

    case .addMac:
      machinesHeader.frame = CGRect(x: x, y: y, width: width, height: 16)
      y += 16 + 7
      var contentHeight: CGFloat = 0
      for row in rows {
        let height = RadiusNativeAddProjectMachineRow.height(for: row.machine, width: width)
        row.frame = CGRect(x: 0, y: contentHeight, width: width, height: height)
        contentHeight += height
      }
      let noteTextHeight = Presentation.textHeight(request.machinesNote, font: Style.bodyFont, width: width - 32)
      let listHeight = rows.isEmpty ? max(Style.rowMinHeight, noteTextHeight + 28) : min(contentHeight, listLimit)
      listBox.frame = CGRect(x: x, y: y, width: width, height: listHeight)
      listScroll.frame = listBox.bounds
      listScroll.isHidden = rows.isEmpty
      listContent.frame = CGRect(x: 0, y: 0, width: width, height: max(contentHeight, listHeight))
      listNote.isHidden = !rows.isEmpty
      listNote.frame = CGRect(x: 16, y: floor((listHeight - noteTextHeight) / 2), width: width - 32, height: noteTextHeight)
      y += listHeight + 14

      targetHeader.frame = CGRect(x: x, y: y, width: width, height: 16)
      y += 16 + 6
      let addWidth = max(64, targetButton.preferredWidth)
      targetField.frame = CGRect(x: x, y: y, width: width - addWidth - 8, height: Style.fieldHeight)
      targetButton.frame = CGRect(x: x + width - addWidth, y: y, width: addWidth, height: Style.fieldHeight)
      y += Style.fieldHeight

    case .folders:
      upButton.frame = CGRect(x: x - 4, y: y, width: Style.fieldHeight, height: Style.fieldHeight)
      let pathX = upButton.frame.maxX + 6
      pathField.frame = CGRect(x: pathX, y: y, width: x + width - pathX, height: Style.fieldHeight)
      y += Style.fieldHeight + 10

      // As tall as it may be, whatever is in it: walking folders does not resize the card.
      let listHeight = listLimit
      let contentHeight = CGFloat(folderRows.count) * Style.folderRowHeight
      for (index, row) in folderRows.enumerated() {
        row.frame = CGRect(x: 0, y: CGFloat(index) * Style.folderRowHeight, width: width, height: Style.folderRowHeight)
      }
      folderBox.frame = CGRect(x: x, y: y, width: width, height: listHeight)
      folderScroll.frame = folderBox.bounds
      folderContent.frame = CGRect(x: 0, y: 0, width: width, height: max(contentHeight, listHeight))
      folderNote.isHidden = folderNote.stringValue.isEmpty
      let noteTextHeight = Presentation.textHeight(folderNote.stringValue, font: Style.bodyFont, width: width - 32)
      folderNote.frame = CGRect(x: 16, y: floor((listHeight - noteTextHeight) / 2), width: width - 32, height: noteTextHeight)
      y += listHeight
    }

    let note = face == .folders ? noteLabel.stringValue : ""
    noteLabel.isHidden = note.isEmpty
    if !note.isEmpty {
      let height = min(Style.noteMaxHeight, Presentation.textHeight(note, font: Style.smallFont, width: width))
      noteLabel.frame = CGRect(x: x, y: y + 8, width: width, height: height)
      y += 8 + height
    }
    y += Style.footerGap

    var trailing = x + width
    if let primary = face == .project ? createButton : face == .folders ? useButton : nil {
      let primaryWidth = max(96, primary.preferredWidth)
      primary.frame = CGRect(x: trailing - primaryWidth, y: y, width: primaryWidth, height: Style.buttonHeight)
      trailing = primary.frame.minX - 6
    } else {
      // Words alone have no edge to line up: their last letter sits on the margin.
      trailing += 10
    }
    let cancelWidth = cancelButton.preferredWidth
    cancelButton.frame = CGRect(x: trailing - cancelWidth, y: y, width: cancelWidth, height: Style.buttonHeight)
    y += Style.buttonHeight + Style.bottomPadding
    return y
  }

  override func layout() {
    super.layout()
    typealias Style = RadiusNativeAddProjectDialogStyle
    // The card is never taller than the window: what it has too much of comes out of its list,
    // which scrolls. `fits(in:)` is what makes a list's least height enough.
    let available = bounds.height - Style.outerInset * 2
    var height = layoutCard(listLimit: Style.listMaxHeight)
    if height > available {
      height = layoutCard(listLimit: max(Style.listMinHeight, Style.listMaxHeight - (height - available)))
    }
    let size = CGSize(width: Style.width, height: height)
    // Shown wherever it lands rather than hidden: a card that is up always has its way out.
    let origin = RadiusNativeAddProjectDialogPresentation.cardOrigin(size: size, in: bounds)
      ?? CGPoint(x: floor((bounds.width - size.width) / 2), y: Style.outerInset)
    card.frame = CGRect(origin: origin, size: size)
    layoutMenu()
  }

  /// Whether a window this size has room for the whole card, whichever face it comes to show.
  static func fits(in bounds: CGRect) -> Bool {
    typealias Style = RadiusNativeAddProjectDialogStyle
    return bounds.width >= Style.width + Style.outerInset * 2 && bounds.height >= Style.minimumWindowHeight
  }

  // MARK: The menu on the place

  /// What the menu offers: this Mac, Cloud Macs, Other Macs by name, and the way to add one.
  func menuItems() -> [RadiusNativeAddProjectMenuView.Item] {
    typealias Presentation = RadiusNativeAddProjectDialogPresentation
    typealias Item = RadiusNativeAddProjectMenuView.Item
    var items = [Item(
      id: "this-mac", role: .choice, title: Presentation.thisMacMenu,
      symbol: request.thisMacKind.pictureName, checked: place == .thisMac
    )]
    let machines = Presentation.addedMachines(request.machines)
    let resolved = machines.map { name -> (name: String, kind: RadiusNativeAddProjectComputerKind) in
      let kind = request.machines.first { $0.state == .added && $0.machine == name }?.kind ?? .desktop
      return (name, kind)
    }
    let cloudMachines = resolved.filter { $0.kind == .cloud }
    let otherMachines = resolved.filter { $0.kind != .cloud }

    if !cloudMachines.isEmpty {
      items.append(Item(id: "", role: .header, title: Presentation.cloudMacsMenu, symbol: nil, checked: false))
      for entry in cloudMachines {
        items.append(Item(
          id: "machine:\(entry.name)", role: .choice, title: entry.name,
          symbol: entry.kind.pictureName, checked: place == .machine(entry.name)
        ))
      }
    }
    if !otherMachines.isEmpty {
      items.append(Item(id: "", role: .header, title: Presentation.otherMacsMenu, symbol: nil, checked: false))
      for entry in otherMachines {
        items.append(Item(
          id: "machine:\(entry.name)", role: .choice, title: entry.name,
          symbol: entry.kind.pictureName, checked: place == .machine(entry.name)
        ))
      }
    }
    items.append(Item(id: "add-mac", role: .choice, title: Presentation.addMacMenu, symbol: "plus", checked: false))
    return items
  }

  private func showMenu() {
    let highlighted = placeMenu.flatMap { placeMenu in placeMenu.highlighted.map { placeMenu.items[$0].id } }
    placeMenu?.removeFromSuperview()
    let view = RadiusNativeAddProjectMenuView(items: menuItems(), dark: request.dark)
    view.onChoose = { [weak self] id in self?.menuChose(id) }
    addSubview(view)
    placeMenu = view
    if let highlighted { view.highlight(id: highlighted) }
    layoutMenu()
    if window?.firstResponder !== self { window?.makeFirstResponder(self) }
    NSAccessibility.post(element: view, notification: .created)
  }

  private func closeMenu() {
    placeMenu?.removeFromSuperview()
    placeMenu = nil
  }

  /// Under the place it belongs to, and inside the window.
  private func layoutMenu() {
    guard let placeMenu else { return }
    let wanted = placeMenu.preferredSize
    let anchor = convert(placeButton.bounds, from: placeButton)
    // Never taller than the window: with more Macs than there is room for, the menu scrolls.
    let height = min(wanted.height, max(0, bounds.height - 16))
    let x = min(max(8, anchor.minX - 4), bounds.width - wanted.width - 8)
    let y = max(8, min(anchor.maxY + 6, bounds.height - height - 8))
    placeMenu.frame = CGRect(x: x, y: y, width: wanted.width, height: height)
  }

  private func menuChose(_ id: String) {
    closeMenu()
    switch id {
    case "this-mac": choose(.thisMac)
    case "add-mac": showAddMac()
    default:
      guard id.hasPrefix("machine:") else { return }
      choose(.machine(String(id.dropFirst("machine:".count))))
    }
  }

  // MARK: Input

  override func hitTest(_ point: NSPoint) -> NSView? {
    // With the menu open, a press anywhere but on it only closes it.
    if let placeMenu, let superview, !placeMenu.frame.contains(convert(point, from: superview)), frame.contains(point) {
      return self
    }
    return super.hitTest(point)
  }

  override func mouseDown(with event: NSEvent) {
    if placeMenu != nil {
      closeMenu()
      return
    }
    // A click beside the card is not a decision: the card stays. Clicks never reach the page behind.
    let point = convert(event.locationInWindow, from: nil)
    if card.frame.contains(point) { window?.makeFirstResponder(self) }
  }

  override func scrollWheel(with event: NSEvent) {}

  override func keyDown(with event: NSEvent) {
    if handleKey(event.keyCode) { return }
    super.keyDown(with: event)
  }

  /// Escape, Return and the arrows, as far as the card has a use for them. False for a key it has none for.
  private func handleKey(_ code: UInt16) -> Bool {
    let escape: UInt16 = 53, space: UInt16 = 49, left: UInt16 = 123, right: UInt16 = 124, down: UInt16 = 125, up: UInt16 = 126
    let isReturn = code == 36 || code == 76
    if let placeMenu {
      switch code {
      case escape: closeMenu()
      case down: placeMenu.move(by: 1)
      case up: placeMenu.move(by: -1)
      case space: placeMenu.chooseHighlighted()
      default:
        guard isReturn else { return false }
        placeMenu.chooseHighlighted()
      }
      return true
    }
    if code == escape {
      cancelPressed()
      return true
    }
    switch face {
    case .project:
      guard isReturn else { return false }
      // Return makes the project when it can be made; before that it is the way to a folder.
      if createButton.isEnabled { createPressed() } else if request.chosen == nil { choosePressed() }
      return true
    case .addMac:
      return isReturn
    case .folders:
      switch code {
      case down: selectFolder(folderSelection.map { $0 + 1 } ?? 0)
      case up: selectFolder(folderSelection.map { $0 - 1 } ?? folderRows.count - 1)
      case left: upPressed()
      case right, space: openSelectedFolder()
      default:
        guard isReturn else { return false }
        // On a folder, Return goes into it; with none picked it uses the folder that is open.
        if folderSelection != nil { openSelectedFolder() } else { usePressed() }
      }
      return true
    }
  }

  private func selectFolder(_ index: Int) {
    guard !folderRows.isEmpty, !request.busy else { return }
    let next = min(max(index, 0), folderRows.count - 1)
    folderSelection = next
    for (index, row) in folderRows.enumerated() { row.selected = index == next }
    folderRows[next].scrollToVisible(folderRows[next].bounds)
    NSAccessibility.post(element: folderRows[next], notification: .focusedUIElementChanged)
  }

  private func openSelectedFolder() {
    guard let folderSelection, folderRows.indices.contains(folderSelection) else { return }
    open(folder: folderRows[folderSelection].name)
  }

  @objc private func listScrolled() { syncHover() }

  /// Lights what the pointer is over in the two lists, and nothing else in them.
  private func syncHover(pointer: CGPoint? = nil) {
    rows.forEach { $0.syncHover(pointer: pointer) }
    folderRows.forEach { $0.syncHover(pointer: pointer) }
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
    if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
      if placeMenu != nil { closeMenu() } else { cancelPressed() }
      return true
    }
    if commandSelector == #selector(NSResponder.insertNewline(_:)) {
      if control === targetField.field {
        targetPressed()
      } else if control === nameField.field {
        _ = handleKey(36)
      } else {
        goToTypedPath()
      }
      return true
    }
    // Down from the path is into the list of folders under it.
    if commandSelector == #selector(NSResponder.moveDown(_:)), control === pathField.field, !folderRows.isEmpty {
      window?.makeFirstResponder(self)
      selectFolder(0)
      return true
    }
    return false
  }

  func controlTextDidChange(_ notification: Notification) {
    guard let field = notification.object as? NSTextField else { return }
    if field === nameField.field {
      refreshCreate()
      return
    }
    guard field === pathField.field else { return }
    if !problemDismissed, !noteLabel.stringValue.isEmpty, !request.busy { problemDismissed = true }
    refresh()
  }

  private func emit(_ event: RadiusNativeAddProjectDialogEvent) {
    onEvent?(event)
  }

  /// Picks where the folder is. The question is what is shown after.
  func choose(_ next: RadiusNativeAddProjectPlace) {
    closeMenu()
    place = RadiusNativeAddProjectDialogPresentation.place(next, among: request.machines)
    face = .project
    refresh()
    if window?.firstResponder !== self { window?.makeFirstResponder(self) }
    readAhead()
  }

  func showAddMac() {
    guard !occupied else { return }
    closeMenu()
    face = .addMac
    refresh()
  }

  private func showFolders(of machine: String) {
    face = .folders
    problemDismissed = false
    // What was read of it before is shown at once, and read again: folders change.
    shownPath = nil
    pathField.field.stringValue = ""
    refresh()
    // Read again, also when it was read ahead: folders change, and what is known is shown meanwhile.
    emit(.listFolders(machine: machine, path: folders?.path ?? ""))
  }

  private func open(folder name: String) {
    guard case let .machine(machine) = place, let folders, !folders.path.isEmpty, !request.busy else { return }
    emit(.listFolders(
      machine: machine,
      path: RadiusNativeAddProjectDialogPresentation.child(of: folders.path, named: name)
    ))
  }

  private func goToTypedPath() {
    guard case let .machine(machine) = place, !request.busy else { return }
    emit(.listFolders(
      machine: machine,
      path: pathField.field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    ))
  }

  @objc private func closePressed() {
    emit(.cancel)
  }

  /// Backs out one step: from the question that is the card itself, from the other two it is the question.
  @objc private func cancelPressed() {
    if placeMenu != nil {
      closeMenu()
    } else if face == .project || request.source == .connectHost {
      emit(.cancel)
    } else if !request.busy {
      choose(place)
    }
  }

  @objc private func choosePressed() {
    guard face == .project, request.chosen == nil, !occupied else { return }
    closeMenu()
    switch place {
    case .thisMac: emit(.chooseLocalFolder)
    case let .machine(machine): showFolders(of: machine)
    }
  }

  @objc private func clearPressed() {
    guard request.chosen != nil, !occupied else { return }
    emit(.clearFolder)
  }

  @objc private func createPressed() {
    guard face == .project, createButton.isEnabled else { return }
    emit(.createProject(name: typedName))
  }

  @objc private func upPressed() {
    guard case let .machine(machine) = place, let folders, !request.busy,
      let above = RadiusNativeAddProjectDialogPresentation.parent(of: folders.path)
    else { return }
    emit(.listFolders(machine: machine, path: above))
  }

  @objc private func usePressed() {
    guard face == .folders, useButton.isEnabled, !request.busy, case let .machine(machine) = place else { return }
    // What is in the field is what is meant, read or only typed; the main process checks it either way.
    let typed = pathField.field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    emit(.chooseRemoteFolder(machine: machine, folder: typed.isEmpty ? (folders?.path ?? "") : typed))
  }

  @objc private func targetPressed() {
    guard !request.busy,
      let target = RadiusNativeAddProjectDialogPresentation.usableTarget(targetField.field.stringValue)
    else { return }
    targetField.field.stringValue = ""
    emit(.addTarget(target: target))
  }

  @objc private func placePressed() {
    guard !occupied else { return }
    if placeMenu != nil { closeMenu() } else { showMenu() }
  }

  // MARK: Tests

  var debugCardFrame: CGRect { card.frame }
  var debugTitle: String { titleLabel.stringValue }
  var debugPlaceButton: RadiusNativeAddProjectDialogButton { placeButton }
  /// Where the words before the place end, and where the place's button (and what lights up of it) begins, in the card.
  var debugLeadTextMaxX: CGFloat {
    leadLabel.frame.minX + ceil(leadLabel.attributedStringValue.size().width)
  }
  var debugPlaceMinX: CGFloat { placeButton.frame.minX }
  var debugChooseButton: RadiusNativeAddProjectDialogButton { chooseButton }
  var debugQuestionShown: Bool { !placeBox.isHidden && !chooseButton.isHidden }
  var debugChosenShown: Bool { !placeBox.isHidden && !chosenLabel.isHidden }
  var debugChosenName: String { chosenLabel.stringValue }
  var debugChosenPlace: String { chosenPlaceLabel.isHidden ? "" : chosenPlaceLabel.stringValue }
  var debugNamePlaceholder: String { nameField.placeholder }
  var debugCancelTitle: String { cancelButton.title }
  var debugCancelEnabled: Bool { cancelButton.isEnabled }
  var debugCreateShown: Bool { !createButton.isHidden }
  var debugCreateEnabled: Bool { createButton.isEnabled }
  var debugUseShown: Bool { !useButton.isHidden }
  var debugUseEnabled: Bool { useButton.isEnabled }
  var debugUpEnabled: Bool { upButton.isEnabled }
  var debugTargetEnabled: Bool { targetButton.isEnabled }
  var debugNote: String { noteLabel.isHidden ? "" : noteLabel.stringValue }
  var debugRowCount: Int { rows.count }
  var debugListFrame: CGRect { face == .folders ? folderBox.frame : listBox.frame }
  var debugFolderNames: [String] { folderRows.map(\.name) }
  var debugFolderNote: String { folderNote.stringValue }
  var debugFolderSelection: Int? { folderSelection }
  var debugLitFolders: [Int] { folderRows.indices.filter { folderRows[$0].debugLit } }
  var debugPath: String { pathField.field.stringValue }
  var debugMenu: RadiusNativeAddProjectMenuView? { placeMenu }
  /// The menu as it reads, top to bottom: each line its picture and words, a checked one marked, a header in brackets.
  var debugMenuTitles: [String] {
    menuItems().map { item in
      if item.role == .header { return "[\(item.title)]" }
      return "\(item.checked ? "✓ " : "")\(item.title) <\(item.symbol ?? "")>"
    }
  }
  func debugRowFrame(_ index: Int) -> CGRect { rows[index].frame }
  func debugPressRowAction(_ index: Int) { rows[index].debugPressAction() }
  func debugSelectRow(_ index: Int) { _ = rows[index].accessibilityPerformPress() }
  func debugTypeTarget(_ text: String) { targetField.field.stringValue = text }
  func debugTypeName(_ text: String) {
    nameField.field.stringValue = text
    controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: nameField.field))
  }
  func debugPressTargetAdd() { targetPressed() }
  func debugPressPlace() { placePressed() }
  func debugPressChoose() { choosePressed() }
  func debugPressClear() { clearPressed() }
  func debugPressCreate() { createPressed() }
  func debugPressUse() { usePressed() }
  func debugPressCancel() { cancelPressed() }
  func debugPressClose() { closePressed() }
  func debugPressUp() { upPressed() }
  func debugKey(_ code: UInt16) -> Bool { handleKey(code) }
  /// As if a reading or a check had gone on long enough to be shown.
  func debugLetWaitShow() {
    guard waiting else { return }
    waitTimer?.cancel()
    waitTimer = nil
    waitShown = true
    refresh()
  }
  var debugWaitShown: Bool { waitShown }
  var debugFoldersDimmed: Bool { folderContent.alphaValue < 1 }
  func debugOpenFolder(_ index: Int) { _ = folderRows[index].accessibilityPerformPress() }
  func debugTypePath(_ text: String, go: Bool = false) {
    pathField.field.stringValue = text
    controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: pathField.field))
    if go { goToTypedPath() }
  }
  /// Scrolls the folders with the pointer held at a place in the window.
  func debugScrollFolders(to y: CGFloat, pointer: CGPoint) {
    folderScroll.contentView.scroll(to: CGPoint(x: 0, y: y))
    folderScroll.reflectScrolledClipView(folderScroll.contentView)
    syncHover(pointer: pointer)
  }
  /// Where a folder's row is in the window, at its middle.
  func debugFolderCentre(_ index: Int) -> CGPoint {
    let row = folderRows[index]
    return row.convert(CGPoint(x: row.bounds.midX, y: row.bounds.midY), to: nil)
  }
}

@MainActor
final class RadiusNativeAddProjectDialogSession {
  let promptId: String
  private weak var rootView: NSView?
  private weak var previousFirstResponder: NSResponder?
  private let onEvent: (RadiusNativeAddProjectDialogEvent) -> Void
  private(set) var overlay: RadiusNativeAddProjectOverlayView?
  private var closed = false

  init(
    promptId: String,
    request: RadiusNativeAddProjectDialogRequest,
    rootView: NSView,
    overlayFrame: CGRect,
    onEvent: @escaping (RadiusNativeAddProjectDialogEvent) -> Void
  ) {
    self.promptId = promptId
    self.rootView = rootView
    self.onEvent = onEvent
    let overlay = RadiusNativeAddProjectOverlayView(request: request, frame: overlayFrame)
    overlay.onEvent = { [weak self] event in self?.handle(event) }
    self.overlay = overlay
  }

  var isVisible: Bool { overlay?.superview != nil }

  func present(beforePresent: () -> Void = {}) -> Bool {
    guard let rootView, let overlay,
      RadiusNativeAddProjectOverlayView.fits(in: overlay.bounds)
    else { return false }
    beforePresent()
    previousFirstResponder = rootView.window?.firstResponder
    rootView.addSubview(overlay, positioned: .above, relativeTo: nil)
    overlay.needsLayout = true
    overlay.layoutSubtreeIfNeeded()
    rootView.window?.makeFirstResponder(overlay)
    NSAccessibility.post(element: overlay, notification: .created)
    RadiusNativeAddProjectPickerWarmup.begin()
    overlay.didAppear()
    return true
  }

  func update(_ request: RadiusNativeAddProjectDialogRequest) -> Bool {
    guard let overlay, !closed else { return false }
    overlay.update(request)
    return true
  }

  /// Follows the window. One too small to hold the card closes it, as a cancel.
  @discardableResult
  func updateOverlayFrame(_ frame: CGRect) -> Bool {
    guard let overlay else { return false }
    guard RadiusNativeAddProjectOverlayView.fits(in: CGRect(origin: .zero, size: frame.size)) else {
      _ = dismiss(notify: .cancel)
      return false
    }
    overlay.frame = frame
    overlay.needsLayout = true
    return true
  }

  /// Takes the card away. `notify` is said once, and only if nothing closed it before.
  @discardableResult
  func dismiss(notify event: RadiusNativeAddProjectDialogEvent? = nil) -> Bool {
    guard let overlay else { return false }
    self.overlay = nil
    overlay.removeFromSuperview()
    RadiusNativeAddProjectPickerWarmup.end()
    if let previousFirstResponder, previousFirstResponder !== overlay {
      rootView?.window?.makeFirstResponder(previousFirstResponder)
    }
    if let event, !closed {
      closed = true
      onEvent(event)
    }
    return true
  }

  private func handle(_ event: RadiusNativeAddProjectDialogEvent) {
    guard !closed else { return }
    if event.closesDialog {
      closed = true
      _ = dismiss()
    }
    onEvent(event)
  }
}
