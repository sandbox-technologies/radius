// Compile the real native implementation with a test-only AppKit driver. The
// driver never runs the profile importer and only grants access to a temp folder.
#include <node_api.h>
#pragma push_macro("NAPI_MODULE")
#undef NAPI_MODULE
#define NAPI_MODULE(...)
#include "../../../native/macos-settings/src/macos_settings_bridge.mm"
#pragma pop_macro("NAPI_MODULE")

static NSUserDefaults* smokeDefaults;
static id SmokeStandardDefaults(id, SEL) { return smokeDefaults; }

static NSMutableArray<NSString*>* failures;
static NSPanel* originalPanel;
static NSURL* fixtureURL;
static NSString* evidenceDirectory;

static void Check(BOOL passed, NSString* message) {
  if (!passed) [failures addObject:message];
}

static void Later(dispatch_block_t block) {
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), dispatch_get_main_queue(), block);
}

static BrowserImportDialogHelper* Helper() {
  return [PreferencesWindowController sharedController].browserImportDialogHelper;
}

static void Capture(NSString* name) {
  NSView* view = Helper().currentImportStepContent;
  NSBitmapImageRep* bitmap = [view bitmapImageRepForCachingDisplayInRect:view.bounds];
  [view cacheDisplayInRect:view.bounds toBitmapImageRep:bitmap];
  NSData* png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
  [png writeToFile:[evidenceDirectory stringByAppendingPathComponent:[name stringByAppendingString:@".png"]] atomically:YES];
}

static NSDictionary* DialogData(BOOL denied, BOOL resume, NSString* mode, NSString* browser) {
  return @{
    @"presentationMode" : mode,
    @"targetAppName" : @"Radius",
    @"chromeAccessRequired" : @(denied),
    @"resumeChromeImport" : @(resume),
    @"browserCards" : @[ @{
      @"browser" : browser,
      @"browserName" : browser,
      @"profileCount" : denied ? @0 : @1,
      @"profiles" : denied ? @[] : @[ @{@"id" : @"fixture-profile", @"name" : @"Test Profile"} ],
      @"importItems" : denied ? @[] : @[ @{@"id" : @"bookmarks", @"label" : @"Bookmarks", @"symbolName" : @"bookmark"} ]
    } ]
  };
}

static void ChooseSource(NSString* browser) {
  BrowserImportDialogHelper* helper = Helper();
  originalPanel = [PreferencesWindowController sharedController].browserImportPanel;
  [helper setBrowserId:browser selected:YES];
  Check(helper.nextButton.enabled, @"Source selection must enable Next");
  [helper.nextButton performClick:nil];
}

static void CheckAccessScreen() {
  BrowserImportDialogHelper* helper = Helper();
  Check(helper.currentImportStepContent == helper.chromeAccessContent, @"Denied Chrome shows access step");
  Check(helper.chromeAccessContinueButton.enabled, @"Continue is available on the access step");
  Check(helper.chromeAccessContent.window == originalPanel, @"Access step retains the source window");
}

static void StopOnPasswordScreen() {
  BrowserImportDialogHelper* helper = Helper();
  Check(helper.currentImportStepContent == helper.passwordContent, @"Readable source resumes the existing password consent step");
  Check(helper.passwordContent.window == originalPanel, @"Rediscovery retains the same window");
  [helper skipPasswordImport:helper.passwordContent];
}

// A fast native transition test: deliver the same grant result as the picker,
// without opening any OS permission UI or reading personal browser data.
static napi_value RunGrantedProgressSmoke(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  evidenceDirectory = GetStringArgument(env, argv[0]);
  failures = [NSMutableArray array];
  PreferencesWindowController* controller = [PreferencesWindowController sharedController];
  for (NSString* mode in @[ @"standalone" ]) {
    Later(^{
      ChooseSource(@"chrome");
      Later(^{
        CheckAccessScreen();
        [Helper() finishWithResponse:kBrowserImportChromeAccessGrantedResponse
                               panel:originalPanel closePanel:NO importPasswords:NO];
      });
    });
    NSDictionary* result = [controller showBrowserImportDialogWithData:DialogData(YES, NO, mode, @"chrome")];
    Check([result[@"confirmed"] boolValue] && [result[@"chromeAccessGranted"] boolValue], @"Grant returns for discovery");
    Check([result[@"selectedProfileIds"] count] == 0, @"Grant selects no profiles");
    [controller showBrowserImportProgressWithData:@{@"includeSecrets" : @NO}];
    Check(Helper().currentImportStepContent == Helper().importContent, @"Loading is visible while discovery is pending");
    Check(controller.browserImportPanel == originalPanel, @"Grant and loading use the same window");
    Capture([mode stringByAppendingString:@"-progress"]);
    Later(^{
      Check(Helper().currentImportStepContent == Helper().sourceContent, @"Grant returns to profile selection");
      Check(controller.browserImportPanel == originalPanel, @"Profile selection retains the panel");
      ChooseSource(@"chrome");
      Later(^{
        Capture([mode stringByAppendingString:@"-consent"]);
        StopOnPasswordScreen();
      });
    });
    NSDictionary* selected = [controller showBrowserImportDialogWithData:DialogData(NO, YES, mode, @"chrome")];
    Check([selected[@"selectedProfileIds"] count] == 1, @"Consent uses the reviewed selection");
    [controller closeBrowserImportDialog];
  }
  NSString* report = JsonString(@{@"failures" : failures, @"pass" : @(failures.count == 0)});
  napi_value result;
  napi_create_string_utf8(env, report.UTF8String, NAPI_AUTO_LENGTH, &result);
  return result;
}

static napi_value RunSmoke(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  evidenceDirectory = GetStringArgument(env, argv[0]);
  failures = [NSMutableArray array];
  PreferencesWindowController* controller = [PreferencesWindowController sharedController];
  fixtureURL = [NSURL fileURLWithPath:[evidenceDirectory stringByAppendingPathComponent:@"Chrome"] isDirectory:YES];
  [[NSFileManager defaultManager] createDirectoryAtURL:fixtureURL withIntermediateDirectories:YES attributes:nil error:nil];
  [@"{}" writeToURL:[fixtureURL URLByAppendingPathComponent:@"Local State"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
  // Scope bookmark persistence to this test, without touching the host app's defaults.
  smokeDefaults = [[NSUserDefaults alloc] initWithSuiteName:@"com.radius.import-access-smoke"];
  Method defaultsMethod = class_getClassMethod(NSUserDefaults.class, @selector(standardUserDefaults));
  IMP originalDefaults = method_setImplementation(defaultsMethod, (IMP)SmokeStandardDefaults);

  for (NSString* mode in @[ @"standalone" ]) {
    // Actual native sheet, user cancellation, same access screen, then skip.
    Later(^{
      ChooseSource(@"chrome");
      Later(^{
        CheckAccessScreen();
        Capture([mode stringByAppendingString:@"-access"]);
        [Helper().chromeAccessContinueButton performClick:nil];
        Later(^{
          Check(originalPanel.attachedSheet == Helper().chromeAccessPanel, @"Picker must be attached to the import window");
          Check([Helper().chromeAccessPanel.prompt isEqualToString:@"Allow Access"], @"Picker uses Allow Access");
          Check([Helper().chromeAccessPanel.directoryURL.path isEqualToString:ChromeImportDirectoryURL().path], @"Picker opens in Chrome data folder");
          [Helper().chromeAccessPanel cancel:nil];
          Later(^{
            CheckAccessScreen();
            Check(Helper().chromeAccessPanel == nil, @"Cancel clears sheet state");
            [Helper() skipChromeImport:nil];
          });
        });
      });
    });
    NSDictionary* skipped = [controller showBrowserImportDialogWithData:DialogData(YES, NO, mode, @"chrome")];
    Check([skipped[@"confirmed"] boolValue] && [skipped[@"selectedBrowsers"] count] == 0, @"Skip completes with no selected profiles");
    [controller closeBrowserImportDialog];

    // Actual successful picker and saved bookmark, using only the temp fixture.
    Later(^{
      ChooseSource(@"chrome");
      Later(^{
        CheckAccessScreen();
        [Helper() requestChromeAccessAtURL:fixtureURL];
        fprintf(stderr, "FIXTURE_PICKER_READY\n");
      });
    });
    NSDictionary* granted = [controller showBrowserImportDialogWithData:DialogData(YES, NO, mode, @"chrome")];
    Check([granted[@"chromeAccessGranted"] boolValue], @"Picker returns an access grant");
    Check([granted[@"confirmed"] boolValue], @"Grant returns for profile discovery");
    Check(Helper().chromeAccessErrorLabel.stringValue.length == 0, @"Grant has no separate discovery status");
    Check(controller.browserImportPanel == originalPanel, @"Grant retains host for rediscovery");
    Check(StartChromeImportAccessWithBookmark([[NSUserDefaults standardUserDefaults] dataForKey:kChromeImportBookmarkDefaultsKey]), @"Saved fixture access can be restored");
    [controller showBrowserImportProgressWithData:@{@"includeSecrets" : @NO}];
    // A grant can still leave data unreadable. Rediscovery must show a retry
    // message in the same host without reopening the picker automatically.
    Later(^{
      CheckAccessScreen();
      Check(Helper().chromeAccessErrorLabel.stringValue.length > 0, @"Failed rescan explains retry");
      Check(Helper().chromeAccessPanel == nil, @"Failed rescan waits for Continue");
      [Helper() requestChromeAccessAtURL:fixtureURL];
      fprintf(stderr, "FIXTURE_PICKER_READY\n");
    });
    NSDictionary* retried = [controller showBrowserImportDialogWithData:DialogData(YES, YES, mode, @"chrome")];
    Check([retried[@"chromeAccessGranted"] boolValue], @"Retry can grant access without leaving the wizard");
    Check([retried[@"confirmed"] boolValue], @"Retry preserves the consent flow");
    [controller showBrowserImportProgressWithData:@{@"includeSecrets" : @NO,
      @"importItemIds" : @[ @"bookmarks" ],
      @"importItems" : @[ @{@"id" : @"bookmarks", @"label" : @"Bookmarks", @"symbolName" : @"bookmark"} ]}];
    Check(Helper().currentImportStepContent == Helper().importContent, @"Import proceeds to the existing progress screen");
    Capture([mode stringByAppendingString:@"-progress"]);
    [controller closeBrowserImportDialog];

    // Directly readable Chrome, and a different browser while Chrome is denied,
    // both bypass the extra screen.
    for (NSString* browser in @[ @"chrome", @"firefox" ]) {
      Later(^{ ChooseSource(browser); Later(^{ StopOnPasswordScreen(); }); });
      NSMutableDictionary* data = [DialogData(NO, NO, mode, browser) mutableCopy];
      data[@"chromeAccessRequired"] = @([browser isEqualToString:@"firefox"]);
      NSDictionary* result = [controller showBrowserImportDialogWithData:data];
      Check([result[@"confirmed"] boolValue], @"Readable sources import without Chrome permission screen");
      [controller closeBrowserImportDialog];
    }
  }
  // Selecting an unrelated directory cannot replace the saved Chrome grant.
  Check(SaveChromeImportAccess(fixtureURL.URLByDeletingLastPathComponent, fixtureURL) != nil, @"Wrong folder is rejected");
  Check(SaveChromeImportAccess([fixtureURL URLByAppendingPathComponent:@"Missing"], [fixtureURL URLByAppendingPathComponent:@"Missing"]) != nil, @"Unreadable selection fails instead of importing");
  [[NSUserDefaults standardUserDefaults] removeObjectForKey:kChromeImportBookmarkDefaultsKey];
  method_setImplementation(defaultsMethod, originalDefaults);
  NSString* report = JsonString(@{@"failures" : failures,
    @"pass" : @(failures.count == 0)});
  napi_value result;
  napi_create_string_utf8(env, report.UTF8String, NAPI_AUTO_LENGTH, &result);
  return result;
}

// Exercise the production N-API callback while inside the native modal loop.
// Failure outcomes are synthetic; this test never opens the macOS picker.
static napi_value RunTelemetrySmoke(napi_env env, napi_callback_info info) {
  Later(^{
    ChooseSource(@"chrome");
    Later(^{
      EmitChromeImportAccessEvent(@"requested", 0);
      EmitChromeImportAccessEvent(@"cancelled", 25);
      EmitChromeImportAccessEvent(@"bookmark-failed", 30);
      [Helper() skipChromeImport:nil];
    });
  });
  napi_value result = ShowBrowserImportDialog(env, info);
  // The callback must be released once the native dialog returns.
  EmitChromeImportAccessEvent(@"unreadable", 40);
  [[PreferencesWindowController sharedController] closeBrowserImportDialog];
  return result;
}

static napi_value TestInit(napi_env env, napi_value exports) {
  napi_property_descriptor property = {"runSmoke", nullptr, RunSmoke, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &property);
  napi_property_descriptor grantedProperty = {"runGrantedProgressSmoke", nullptr, RunGrantedProgressSmoke, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &grantedProperty);
  napi_property_descriptor telemetryProperty = {"runTelemetrySmoke", nullptr, RunTelemetrySmoke, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &telemetryProperty);
  return exports;
}
NAPI_MODULE(browser_import_access_smoke, TestInit)
