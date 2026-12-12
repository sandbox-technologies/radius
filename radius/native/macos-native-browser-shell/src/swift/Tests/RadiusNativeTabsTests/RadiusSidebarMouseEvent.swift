import AppKit

/// Offscreen fixture windows can have window number zero. Bind the event to
/// the fixture directly so the controller can check window identity.
final class RadiusSidebarMouseEvent: NSEvent {
  private weak var target: NSWindow?
  private let eventType: NSEvent.EventType
  private let point: CGPoint
  private let flags: NSEvent.ModifierFlags

  init(_ type: NSEvent.EventType, in window: NSWindow, at point: CGPoint,
       modifiers: NSEvent.ModifierFlags = []) {
    target = window
    eventType = type
    self.point = point
    flags = modifiers
    super.init()
  }

  required init?(coder: NSCoder) { fatalError("Test events cannot be decoded") }
  override var window: NSWindow? { target }
  override var type: NSEvent.EventType { eventType }
  override var locationInWindow: NSPoint { point }
  override var modifierFlags: NSEvent.ModifierFlags { flags }
  override var timestamp: TimeInterval { 1 }
  override var clickCount: Int { eventType == .mouseMoved ? 0 : 1 }
  override var pressure: Float { eventType == .leftMouseDown ? 1 : 0 }
}
