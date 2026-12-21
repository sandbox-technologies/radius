#import "../src/macos_settings_bridge.mm"
#import "browser-import-standalone-close.inc.mm"

static NSUInteger checks, failures;
static void Check(BOOL ok, NSString* message) {
  checks++;
  if (!ok) {
    failures++;
    fprintf(stderr, "FAIL: %s\n", message.UTF8String);
  }
}

// Pure native lifecycle checks; full nested AppKit waits are additionally
// exercised by the isolated Electron runtime matrix.
int main() {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    // Reject even a valid online main display before constructing any panel.
    BOOL rejectedMainDisplay = NO;
    @try {
      StandaloneImportTestLeaseBounds(CGMainDisplayID());
    }
    @catch (NSException* exception) {
      rejectedMainDisplay = [exception.name isEqual:@"ImportTestIsolation"] && [exception.reason containsString:@"main display"];
    }
    Check(rejectedMainDisplay, @"The fixture rejects the main display before creating a panel");
    PreferencesWindowController* controller = [PreferencesWindowController new];
    BrowserImportDialogHelper* first = [BrowserImportDialogHelper new];
    first.importOwnerId = @"first";
    controller.browserImportDialogHelper = first;
    __block NSUInteger completions = 0;
    [controller cancelBrowserImportDialogForOwner:@"second"
                                       completion:^(BOOL cancelled) {
                                         Check(!cancelled, @"Mismatched owner is rejected");
                                         completions++;
                                       }];
    Check(!first.cancellationRequested, @"A foreign cancellation cannot affect the active helper");
    Check(controller.browserImportDialogHelper == first, @"Foreign cancellation retains the active helper");
    [controller cancelBrowserImportDialogForOwner:@"first"
                                       completion:^(BOOL cancelled) {
                                         Check(cancelled, @"Matching owner cancels idle/progress state");
                                         completions++;
                                       }];
    Check(first.cancellationRequested, @"Cancellation stays latched");
    Check([first importCancellationDrained], @"No owned waits remain");
    Check(controller.browserImportDialogHelper == nil, @"Drained helper is released");
    Check([first runModalForImportWindow:nil] == NSModalResponseCancel, @"Cancelled helper cannot open another wait");
    NSUInteger generation = first.importStepTransitionGeneration;
    [first requestImportCancellation];
    Check(first.importStepTransitionGeneration == generation, @"Repeated cancellation is idempotent");
    Check(completions == 2, @"Each cancellation completes exactly once");

    BrowserImportDialogHelper* second = [BrowserImportDialogHelper new];
    second.importOwnerId = @"second";
    controller.browserImportDialogHelper = second;
    [controller drainCancelledBrowserImport:first
                                 completion:^(BOOL cancelled) {
                                   Check(cancelled, @"Old drain can finish");
                                   completions++;
                                 }];
    Check(controller.browserImportDialogHelper == second, @"Old drain cannot clear a new helper");
    Check(!second.cancellationRequested, @"Old drain cannot cancel a new helper");
    second.chromeAccessPanel = [NSOpenPanel openPanel];
    Check(![second importCancellationDrained], @"Owned Chrome sheet must complete before drain");
    second.chromeAccessPanel = nil;
    second.safariArchivePanel = [NSOpenPanel openPanel];
    Check(![second importCancellationDrained], @"Owned Safari picker must complete before drain");
    second.safariArchivePanel = nil;
    second.importPromptPanel = [NSWindow new];
    Check(![second importCancellationDrained], @"Owned import question must complete before drain");
    second.importPromptPanel = nil;
    Check([second importCancellationDrained], @"All child completion fences clear");
    if (getenv("RADIUS_TEST_STANDALONE_IMPORT_CLOSE")) {
      TestStandaloneImportClose(^(BOOL ok, NSString* message) { Check(ok, message); });
    }
    BrowserImportRegisterDisplayFont();
    {
      BrowserImportDialogHelper* helper = [BrowserImportDialogHelper new];
      NSView* steps = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 360, 160)];
      [helper addSafariStepToView:steps index:1 text:@"Open Safari" y:0.0];
      NSTextField* label = nil;
      for (NSView* view in steps.subviews) {
        if ([view isKindOfClass:NSTextField.class] && [((NSTextField*)view).stringValue isEqual:@"Open Safari"]) label = (NSTextField*)view;
      }
      NSString* where = @"standalone import";
      Check(label != nil, [NSString stringWithFormat:@"Safari step label exists (%@)", where]);
      NSFont* radiusSans = BrowserImportSansFont(label.font.pointSize, NSFontWeightRegular);
      Check([label.font.familyName isEqual:radiusSans.familyName],
        [NSString stringWithFormat:@"Safari step uses Radius's sans font in %@ (got %@)", where, label.font.familyName]);
      Check(![label.font.familyName isEqual:[NSFont systemFontOfSize:13].familyName],
        [NSString stringWithFormat:@"Safari step does not fall back to the system font in %@", where]);
      Check([label.textColor isEqual:BrowserImportLightSecondaryTextColor()],
        [NSString stringWithFormat:@"Safari step uses Radius's secondary gray in %@", where]);
    }
    printf("Native import cancellation: %lu checks, %lu failures\n", (unsigned long)checks, (unsigned long)failures);
    return failures ? 1 : 0;
  }
}
