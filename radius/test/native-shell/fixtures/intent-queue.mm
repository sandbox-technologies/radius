#import <AppKit/AppKit.h>
#include <node_api.h>
#include <cassert>
#include <deque>
#include <string>
#include <vector>

// Drive the production delivery functions with explicit main/Node turns.
// No app, windows, timers, Swift layout or live V8 context in this test.
static std::deque<void*> fifo;
static std::vector<std::string> calls;
static dispatch_block_t early;
static std::string argument;
static napi_status submit = napi_ok;
static napi_status invoke = napi_ok;
static auto env = reinterpret_cast<napi_env>(1);
static auto value = reinterpret_cast<napi_value>(1);

#define dispatch_async(queue, block) (early = [block copy])
#define napi_acquire_threadsafe_function(fn) napi_ok
#define napi_release_threadsafe_function(fn, mode) ((void)0)
#define napi_call_threadsafe_function(fn, data, mode) \
  (submit != napi_ok ? submit : (fifo.push_back(data), napi_ok))
#define napi_open_handle_scope(env, out) (*(out) = nullptr, napi_ok)
#define napi_close_handle_scope(env, scope) ((void)0)
#define napi_get_reference_value(env, ref, out) (*(out) = value, napi_ok)
#define napi_get_global(env, out) (*(out) = value, napi_ok)
#define napi_get_undefined(env, out) (*(out) = value, napi_ok)
#define napi_create_string_utf8(env, text, len, out) \
  (argument.assign(text, len), *(out) = reinterpret_cast<napi_value>(1), napi_ok)
#define napi_call_function(...) (calls.push_back(argument), (void)0)
#define napi_make_callback(...) (invoke == napi_ok ? (calls.push_back(argument), napi_ok) : invoke)
#include "../../../native/macos-native-browser-shell/src/native_browser_shell_bridge.mm"

static void Drain() {
  while (!fifo.empty()) {
    void* item = fifo.front();
    fifo.pop_front();
    InvokeIntent(env, value, nullptr, item);
  }
}
int main() {
  @autoreleasepool {
    ShellHandle shell;
    shell.intent_tsfn = reinterpret_cast<napi_threadsafe_function>(1);
    shell.intents->env = env;
    shell.intents->callback = reinterpret_cast<napi_ref>(1);
    const char* select = R"({"action":"activate-tab","tabId":42})";
    const char* other = R"({"action":"close-tab","title":"activate-tab"})";
    auto send = [&](const char* json) { EmitSwiftIntent(json, &shell); };
    auto reset = [&] {
      assert(fifo.empty() && shell.intents->outstanding == 0);
      early = nil;
      calls.clear();
    };

    send(select);
    assert(early && calls.empty());
    early();
    assert(calls.size() == 1 && calls[0] == select);
    Drain();
    assert(calls.size() == 1);
    reset();

    send(select);
    Drain();
    early();
    assert(calls.size() == 1 && calls[0] == select);
    reset();

    send(other);
    send(select);
    assert(!early);
    Drain();
    assert((calls == std::vector<std::string>{other, select}));
    reset();

    submit = napi_queue_full;
    send(select);
    assert(!early);
    submit = napi_ok;
    reset();

    send(select);
    invoke = napi_cannot_run_js;
    early();
    assert(calls.empty());
    invoke = napi_ok;
    Drain();
    assert(calls.size() == 1);
    reset();

    send(select);
    CloseIntentQueue(shell.intents.get());
    early();
    Drain();
    assert(calls.empty());

    early = nil;
    shell.intents = std::make_shared<IntentQueue>();
    shell.intents->env = env;
    shell.intents->callback = reinterpret_cast<napi_ref>(1);
    send(select);
    assert(early);
    shell.intents.reset();
    early();
    Drain();
    assert(calls.empty());
  }
}
