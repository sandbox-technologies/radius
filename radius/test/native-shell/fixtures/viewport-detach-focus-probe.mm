#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <node_api.h>
#include <cstring>

@interface DetachFocusSentinel : NSButton
@property(nonatomic) NSUInteger focusCount;
@end
@implementation DetachFocusSentinel
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)becomeFirstResponder {
  self.focusCount++;
  return [super becomeFirstResponder];
}
@end

static __weak NSWindow* ownedWindow;
static __weak NSView* original;
static __weak NSResponder* expectedResponder;
static DetachFocusSentinel* sentinel;
static NSUInteger replacementSearchCount;
static IMP originalNextValidKeyView;

static NSView* NextValidKeyView(NSView* view, SEL selector) {
  if (ownedWindow && view.window == ownedWindow)
    replacementSearchCount++;
  return ((NSView* (*)(id, SEL))originalNextValidKeyView)(view, selector);
}

static napi_value Arm(napi_env env, napi_callback_info info) {
  size_t argc = 1, size = 0;
  napi_value arg, result;
  void* data = nullptr;
  napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr);
  if (argc != 1 || napi_get_buffer_info(env, arg, &data, &size) != napi_ok || size != sizeof(void*)) {
    napi_throw_error(env, nullptr, "Expected native window handle"); return nullptr;
  }
  void* pointer = nullptr;
  std::memcpy(&pointer, data, sizeof(pointer));
  NSWindow* window = [(__bridge NSView*)pointer window];
  // Test owns an unshown window. Never focus/activate another app or window.
  if (!window || window.visible || ![window.firstResponder isKindOfClass:NSView.class]) {
    napi_throw_error(env, nullptr, "Expected focused page in a hidden owned window"); return nullptr;
  }
  ownedWindow = window;
  replacementSearchCount = 0;
  original = (NSView*)window.firstResponder;
  [sentinel removeFromSuperview];
  sentinel = [[DetachFocusSentinel alloc] initWithFrame:NSMakeRect(5, 5, 100, 24)];
  sentinel.title = @"Unrelated chrome";
  [window.contentView addSubview:sentinel];
  napi_get_boolean(env, true, &result); return result;
}

static napi_value Read(napi_env env, napi_callback_info info) {
  napi_value result;
  NSDictionary* state = @{@"originalFocused": @(ownedWindow.firstResponder == original),
    @"expectedResponderFocused": @(ownedWindow.firstResponder == expectedResponder),
    @"keyWindow": @(ownedWindow.keyWindow),
    @"replacementFocused": @(ownedWindow.firstResponder == sentinel),
    @"replacementFocusCount": @(sentinel.focusCount),
    @"replacementSearchCount": @(replacementSearchCount),
    @"responder": NSStringFromClass(ownedWindow.firstResponder.class) ?: @"none"};
  NSData* json = [NSJSONSerialization dataWithJSONObject:state options:0 error:nil];
  napi_create_string_utf8(env, (const char*)json.bytes, json.length, &result); return result;
}

static napi_value FocusChrome(napi_env env, napi_callback_info info) {
  napi_value result;
  napi_get_boolean(env, [ownedWindow makeFirstResponder:sentinel], &result); return result;
}

static napi_value RememberFocus(napi_env env, napi_callback_info info) {
  expectedResponder = ownedWindow.firstResponder;
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

static napi_value Init(napi_env env, napi_value exports) {
  // Observe public AppKit traversal only inside this isolated test process.
  Method method = class_getInstanceMethod(NSView.class, @selector(nextValidKeyView));
  originalNextValidKeyView = method_setImplementation(method, (IMP)NextValidKeyView);
  const struct { const char* name; napi_callback callback; } methods[] = {
    {"arm", Arm}, {"read", Read}, {"focusChrome", FocusChrome},
    {"rememberFocus", RememberFocus}};
  for (const auto& item : methods) {
    napi_value function;
    napi_create_function(env, item.name, NAPI_AUTO_LENGTH, item.callback, nullptr, &function);
    napi_set_named_property(env, exports, item.name, function);
  }
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
