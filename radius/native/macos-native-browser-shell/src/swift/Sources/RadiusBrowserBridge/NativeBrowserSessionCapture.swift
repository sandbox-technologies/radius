import CElectronNativeBrowser
import Foundation

public struct NativeBrowserSessionCaptureWarnings: OptionSet, Sendable {
  public let rawValue: UInt32
  public init(rawValue: UInt32) { self.rawValue = rawValue }
  /// The existing saved URL/title schema cannot retain Chromium POST bodies.
  public static let postHistory = Self(rawValue: UInt32(ELECTRON_NATIVE_SESSION_HAS_POST_HISTORY))
  /// The capture exceeded the native favicon limit.
  public static let faviconsTruncated = Self(rawValue: UInt32(ELECTRON_NATIVE_SESSION_FAVICONS_TRUNCATED))
  /// An opener outside this captured window cannot become an internal reference.
  public static let externalOpener = Self(rawValue: UInt32(ELECTRON_NATIVE_SESSION_EXTERNAL_OPENER))
}

/// Immutable engine capture, not a live tab model or permission to persist it.
/// Product services must supply agent-tab exclusions, chat/internal-page data,
/// window/profile ownership and explicit warning policy before durable storage.
public struct NativeBrowserSessionCapture: Sendable {
  public let snapshot: NativeBrowserSnapshot
  public let webContentsIDs: [Int32]
  public let session: NativeBrowserRestorationSession
  public let isOffTheRecord: Bool
  public let warnings: NativeBrowserSessionCaptureWarnings
  /// Source-native bytes; no Swift dictionary round-trip of opaque metadata.
  public let savedData: Data
}

// Bound recursive Foundation decoding even if a future producer violates the
// native parser's depth contract. String content and escapes are not structure.
func validateSessionCaptureJSONDepth(_ data: Data) throws {
  var depth = 0, quoted = false, escaped = false
  for byte in data {
    if quoted {
      if escaped { escaped = false }
      else if byte == 92 { escaped = true }
      else if byte == 34 { quoted = false }
    } else if byte == 34 { quoted = true }
    else if byte == 123 || byte == 91 {
      depth += 1
      guard depth <= 128 else { throw NativeBrowserClientError.invalidABI }
    } else if byte == 125 || byte == 93 {
      depth -= 1
      guard depth >= 0 else { throw NativeBrowserClientError.invalidABI }
    }
  }
  guard depth == 0, !quoted else { throw NativeBrowserClientError.invalidABI }
}

extension NativeBrowserRestoreValue {
  typealias SessionView = @convention(c) (OpaquePointer?) -> UnsafePointer<ElectronNativeBrowserSessionViewV1>?

  func decodeSession(using view: SessionView, owner: UUID) throws -> NativeBrowserSessionCapture {
    try Task.checkCancellation()
    return try borrow { pointer in
      guard let borrowed = view(pointer) else { throw NativeBrowserClientError.invalidABI }
      let value = borrowed.pointee
      guard value.struct_size >= MemoryLayout<ElectronNativeBrowserSessionViewV1>.size,
            value.abi_version == UInt32(ELECTRON_NATIVE_BROWSER_ABI_V1),
            value.state.reserved == 0, value.reserved == 0,
            value.flags & ~UInt32(ELECTRON_NATIVE_SESSION_OFF_THE_RECORD) == 0,
            value.warnings & ~UInt32(ELECTRON_NATIVE_SESSION_HAS_POST_HISTORY | ELECTRON_NATIVE_SESSION_FAVICONS_TRUNCATED | ELECTRON_NATIVE_SESSION_EXTERNAL_OPENER) == 0,
            value.presentation_revision > 0,
            value.tab_count <= UInt64(ELECTRON_NATIVE_BROWSER_MAX_RESTORE_TABS),
            value.tab_count == value.state.tab_count,
            value.tab_count == 0 || value.web_contents_ids != nil,
            value.session_length <= UInt64(ELECTRON_NATIVE_BROWSER_MAX_RESTORE_BYTES) else {
        throw NativeBrowserClientError.invalidABI
      }
      guard value.encoding_status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else {
        throw NativeBrowserFailure(value.encoding_status)
      }
      guard let bytes = value.session_json, value.session_length > 0 else {
        throw NativeBrowserClientError.invalidABI
      }
      let ids = Array(UnsafeBufferPointer(start: value.web_contents_ids, count: Int(value.tab_count)))
      guard ids.allSatisfy({ $0 > 0 }), Set(ids).count == ids.count,
            ids.isEmpty ? value.state.active_web_contents_id <= 0 : ids.contains(value.state.active_web_contents_id) else {
        throw NativeBrowserClientError.invalidABI
      }
      let data = Data(bytes: bytes, count: Int(value.session_length))
      try Task.checkCancellation()
      try validateSessionCaptureJSONDepth(data)
      struct Envelope: Decodable { let schemaVersion: Int; let window: NativeBrowserRestorationSession }
      let envelope: Envelope
      do { envelope = try JSONDecoder().decode(Envelope.self, from: data) }
      catch { throw NativeBrowserClientError.invalidABI }
      let session = envelope.window
      guard envelope.schemaVersion == 1, session.tabs.count == ids.count,
            session.tabs.enumerated().allSatisfy({ $0.element.id == NativeBrowserSessionKey("tab-\($0.offset)") }),
            session.activeTabId == ids.firstIndex(of: value.state.active_web_contents_id).map({ NativeBrowserSessionKey("tab-\($0)") }) else {
        throw NativeBrowserClientError.invalidABI
      }
      // Independent Swift shape/resource guard; engine preparation remains
      // authority for native group/layout/history relationships.
      _ = try session.encodeForPreparation()
      try Task.checkCancellation()
      return .init(snapshot: .init(value.state, owner: owner, presentationRevision: value.presentation_revision),
        webContentsIDs: ids, session: session,
        isOffTheRecord: value.flags & UInt32(ELECTRON_NATIVE_SESSION_OFF_THE_RECORD) != 0,
        warnings: .init(rawValue: value.warnings), savedData: data)
    }
  }
}
