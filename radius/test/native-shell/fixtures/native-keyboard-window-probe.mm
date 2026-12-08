#import <AppKit/AppKit.h>
#include <node_api.h>
#include <cstring>
#include <initializer_list>

static bool IsOwnedInputWindow(NSWindow* window) {
  if (!window) return false;
  if (!window.isVisible) return true;
  NSString* lease = NSProcessInfo.processInfo.environment[@"CODEX_VIRTUAL_DISPLAY_ID"];
  if (!lease.length) return false;
  NSNumber* display = window.screen.deviceDescription[@"NSScreenNumber"];
  return display && display.unsignedIntValue == lease.longLongValue &&
      NSContainsRect(window.screen.frame, window.frame);
}

// Test-only, process-local input. Never posts to WindowServer or changes focus.
static napi_value TypeKey(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2], result;
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  void* data = nullptr;
  size_t length = 0;
  bool command = false;
  if (argc != 2 || napi_get_buffer_info(env, args[0], &data, &length) != napi_ok ||
      length != sizeof(void*) || napi_get_value_bool(env, args[1], &command) != napi_ok) {
    napi_throw_error(env, nullptr, "Expected native window handle and command modifier");
    return nullptr;
  }
  void* pointer = nullptr;
  std::memcpy(&pointer, data, sizeof(pointer));
  NSView* view = (__bridge NSView*)pointer;
  NSWindow* window = view.window;
  if (!IsOwnedInputWindow(window)) {
    napi_throw_error(env, nullptr, "Probe requires a hidden window or containment on the exact owned display");
    return nullptr;
  }
  for (NSEventType type : {NSEventTypeKeyDown, NSEventTypeKeyUp}) {
    NSEvent* event = [NSEvent keyEventWithType:type location:NSZeroPoint
        modifierFlags:command ? NSEventModifierFlagCommand : 0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
        context:nil characters:@"k" charactersIgnoringModifiers:@"k" isARepeat:NO keyCode:40];
    [window sendEvent:event];
  }
  napi_create_string_utf8(env, NSStringFromClass(window.firstResponder.class).UTF8String,
      NAPI_AUTO_LENGTH, &result);
  return result;
}

// An owned AppKit field models a newer native omnibox focus choice. Hidden
// Chromium windows cannot use WebContents.isFocused() as an AppKit focus oracle.
static napi_value FocusChrome(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg, result;
  napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr);
  void* data = nullptr;
  size_t length = 0;
  if (argc != 1 || napi_get_buffer_info(env, arg, &data, &length) != napi_ok ||
      length != sizeof(void*)) {
    napi_throw_error(env, nullptr, "Expected native window handle");
    return nullptr;
  }
  void* pointer = nullptr;
  std::memcpy(&pointer, data, sizeof(pointer));
  NSWindow* window = [(__bridge NSView*)pointer window];
  if (!IsOwnedInputWindow(window)) {
    napi_throw_error(env, nullptr, "Probe requires a hidden window or containment on the exact owned display");
    return nullptr;
  }
  NSTextField* field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 200, 24)];
  field.identifier = @"radius-test-native-chrome";
  [window.contentView addSubview:field];
  const bool focused = [window makeFirstResponder:field];
  napi_get_boolean(env, focused && [window.firstResponder isKindOfClass:NSTextView.class], &result);
  return result;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value function;
  napi_create_function(env, "typeKey", NAPI_AUTO_LENGTH, TypeKey, nullptr, &function);
  napi_set_named_property(env, exports, "typeKey", function);
  napi_create_function(env, "focusChrome", NAPI_AUTO_LENGTH, FocusChrome, nullptr, &function);
  napi_set_named_property(env, exports, "focusChrome", function);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
