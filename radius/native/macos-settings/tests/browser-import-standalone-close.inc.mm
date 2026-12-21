// Shared by the native executable and the isolated Electron regression probe.
// These are real NSPanel instances and the production delegate/controller. No
// modal methods, close notifications, or cancellation callbacks are replaced.
static NSRect StandaloneImportTestLeaseBounds(CGDirectDisplayID displayID) {
  if (CGDisplayIsMain(displayID) != 0) {
    [NSException raise:@"ImportTestIsolation" format:@"The main display must never be used for modal tests"];
  }
  CGDisplayModeRef mode = CGDisplayCopyDisplayMode(displayID);
  double refreshHz = mode ? CGDisplayModeGetRefreshRate(mode) : 0;
  if (mode) CGDisplayModeRelease(mode);
  if (refreshHz < 100) {
    [NSException raise:@"ImportTestIsolation" format:@"The leased display must report at least 100 Hz (observed %.3f)", refreshHz];
  }
  for (NSScreen* screen in NSScreen.screens) {
    if ([screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue] != displayID) continue;
    NSRect frame = screen.frame;
    CGRect quartz = CGDisplayBounds(displayID);
    CGFloat primaryTop = NSMaxY(NSScreen.screens.firstObject.frame);
    CGRect converted = CGRectMake(frame.origin.x, primaryTop - NSMaxY(frame), frame.size.width, frame.size.height);
    if (CGDisplayIsOnline(displayID) && CGRectEqualToRect(quartz, converted)) return frame;
  }
  [NSException raise:@"ImportTestIsolation" format:@"Lease disappeared or AppKit/Quartz geometry disagrees"];
  return NSZeroRect;
}

static void TestStandaloneImportClose(void (^check)(BOOL, NSString*)) {
  NSString* displayValue = NSProcessInfo.processInfo.environment[@"CODEX_VIRTUAL_DISPLAY_ID"];
  if (!displayValue.length) {
    [NSException raise:@"ImportTestIsolation" format:@"Standalone modal tests require a leased virtual display"];
  }
  CGDirectDisplayID displayID = (CGDirectDisplayID)displayValue.intValue;
  NSRect (^leaseBounds)(void) = ^NSRect { return StandaloneImportTestLeaseBounds(displayID); };
  NSRect originalBounds = leaseBounds();
  void (^verify)(NSWindow*) = ^(NSWindow* window) {
    NSRect bounds = leaseBounds();
    if (!NSEqualRects(bounds, originalBounds) || !NSContainsRect(bounds, window.frame) || NSApp.active || window.keyWindow) {
      [NSException raise:@"ImportTestIsolation"
                  format:@"Isolation failed: original=%@ current=%@ window=%@ active=%d key=%d",
        NSStringFromRect(originalBounds), NSStringFromRect(bounds), NSStringFromRect(window.frame), NSApp.active, window.keyWindow];
    }
  };
  NSPanel* (^panel)(NSString*) = ^NSPanel*(NSString* title) {
    NSRect bounds = leaseBounds();
    NSPanel* result = [[NSPanel alloc] initWithContentRect:NSMakeRect(NSMinX(bounds) + 60, NSMinY(bounds) + 60, 420, 240)
                                                 styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskFullSizeContentView
                                                   backing:NSBackingStoreBuffered
                                                     defer:NO];
    result.releasedWhenClosed = NO;
    result.title = title;
    if (result.visible) [NSException raise:@"ImportTestIsolation" format:@"A panel was visible before placement"];
    [result setFrameOrigin:NSMakePoint(NSMinX(bounds) + 60, NSMinY(bounds) + 60)];
    verify(result); // beginModalSession may order it onscreen; placement must precede it.
    return result;
  };
  void (^later)(dispatch_block_t) = ^(dispatch_block_t action) {
    NSTimer* timer = [NSTimer timerWithTimeInterval:RadiusInteractionDuration repeats:NO block:^(NSTimer*) { action(); }];
    [NSRunLoop.mainRunLoop addTimer:timer forMode:NSRunLoopCommonModes];
    [NSRunLoop.mainRunLoop addTimer:timer forMode:NSModalPanelRunLoopMode];
  };
  NSModalResponse (^ownedWait)(BrowserImportDialogHelper*, NSPanel*, dispatch_block_t) =
    ^NSModalResponse(BrowserImportDialogHelper* helper, NSPanel* window, dispatch_block_t action) {
      verify(window);
      // Production presents the panel before entering runModalForWindow. A
      // never-shown panel is otherwise centered by AppKit on the main display.
      [window orderFront:nil];
      verify(window);
      if (!window.visible) [NSException raise:@"ImportTestIsolation" format:@"The pre-positioned modal was not shown"];
      __block BOOL timedOut = NO;
      NSTimer* watchdog = [NSTimer timerWithTimeInterval:2
                                                 repeats:NO
                                                   block:^(NSTimer*) {
                                                     timedOut = YES;
                                                     // Test cleanup never stops a different window's modal.
                                                     if (NSApp.modalWindow == window) [NSApp stopModalWithCode:NSModalResponseAbort];
                                                   }];
      [NSRunLoop.mainRunLoop addTimer:watchdog forMode:NSModalPanelRunLoopMode];
      later(^{
        verify(window);
        check(NSApp.modalWindow == window && helper.importModalWindows.lastObject == window,
          @"The production wrapper owns the actual standalone modal");
        action();
      });
      NSModalResponse response = [helper runModalForImportWindow:window];
      [watchdog invalidate];
      check(!timedOut, @"The owned modal exits without watchdog assistance");
      check(helper.importModalWindows.count == 0, @"The production wait stack unwinds");
      verify(window);
      return response;
    };
  PreferencesWindowController* controller = [PreferencesWindowController new];
  BrowserImportDialogHelper* helper = [BrowserImportDialogHelper new];
  helper.importOwnerId = @"standalone-progress";
  NSPanel* importPanel = panel(@"Synthetic standalone import");
  importPanel.delegate = helper;
  controller.browserImportPanel = importPanel;
  controller.browserImportDialogHelper = helper;
  __block NSUInteger closed = 0;
  id observer = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification
                                                                object:importPanel
                                                                 queue:nil
                                                            usingBlock:^(NSNotification*) { closed++; }];

  // Production source selection exits its wait but retains the standalone panel
  // for progress. Cancellation then drains immediately while a foreign modal runs.
  NSModalResponse selected = ownedWait(helper, importPanel, ^{
    [helper finishWithResponse:NSModalResponseOK panel:importPanel closePanel:NO importPasswords:NO];
  });
  check(selected == NSModalResponseOK && closed == 0, @"Selection retains the standalone panel after its owned wait");
  NSPanel* foreign = panel(@"Synthetic unrelated modal");
  [foreign orderFront:nil];
  verify(foreign);
  NSModalSession session = [NSApp beginModalSessionForWindow:foreign];
  verify(foreign);
  check(NSApp.modalWindow == foreign, @"An unrelated real modal is active before cancellation");
  __block NSUInteger completions = 0;
  [controller cancelBrowserImportDialogForOwner:helper.importOwnerId
                                     completion:^(BOOL cancelled) {
                                       check(cancelled, @"The first standalone cancellation completes");
                                       completions++;
                                     }];
  check(closed == 1 && !importPanel.visible, @"Final drain closes the actual standalone panel exactly once");
  check(controller.browserImportPanel == nil && controller.browserImportDialogHelper == nil,
    @"Final drain releases the standalone controller state");
  NSModalResponse foreignResponse = [NSApp runModalSession:session];
  fprintf(stderr, "standalone-final-close foreign response=%ld (continue=%ld)\n", (long)foreignResponse, (long)NSModalResponseContinue);
  check(foreignResponse == NSModalResponseContinue, @"Closing a drained standalone panel does not stop the foreign modal");
  [controller cancelBrowserImportDialogForOwner:helper.importOwnerId
                                     completion:^(BOOL cancelled) {
                                       check(!cancelled, @"Repeated cancellation cannot reclaim the released owner");
                                       completions++;
                                     }];
  [helper requestImportCancellation];
  check(completions == 2 && closed == 1, @"Repeated cancellation neither recloses nor duplicates completion");
  check([NSApp runModalSession:session] == NSModalResponseContinue, @"Repeated cancellation preserves the foreign modal");
  [NSApp endModalSession:session];
  [foreign close];
  [NSNotificationCenter.defaultCenter removeObserver:observer];

  // The ordinary titlebar close still stops this helper's own modal wait.
  BrowserImportDialogHelper* normal = [BrowserImportDialogHelper new];
  NSPanel* normalPanel = panel(@"Synthetic owned titlebar close");
  normalPanel.delegate = normal;
  check(ownedWait(normal, normalPanel, ^{ [normalPanel performClose:nil]; }) == NSModalResponseCancel,
    @"Normal standalone titlebar close cancels the owned wait");
  check(!normalPanel.visible, @"Normal standalone close removes its window");

  // A delayed old panel close must not terminate a new import owner's wait.
  BrowserImportDialogHelper* replacement = [BrowserImportDialogHelper new];
  replacement.importOwnerId = @"replacement";
  NSPanel* replacementPanel = panel(@"Synthetic replacement import");
  replacementPanel.delegate = replacement;
  controller.browserImportPanel = replacementPanel;
  controller.browserImportDialogHelper = replacement;
  NSPanel* oldPanel = panel(@"Synthetic delayed old close");
  oldPanel.delegate = helper;
  check(ownedWait(replacement, replacementPanel, ^{
    [controller drainCancelledBrowserImport:helper
                                 completion:^(BOOL cancelled) {
                                   check(cancelled, @"The stale owner's drain can finish");
                                 }];
    [oldPanel close];
    // If oldPanel's delegate stopped the new modal, the wrapper returns Cancel
    // before this timer can finish it with OK.
    later(^{
      if (NSApp.modalWindow == replacementPanel) {
        [replacement finishWithResponse:NSModalResponseOK panel:replacementPanel closePanel:NO importPasswords:NO];
      }
    });
  }) == NSModalResponseOK,
    @"A delayed old delegate close leaves the new owner's modal running");
  check(controller.browserImportDialogHelper == replacement && !replacement.cancellationRequested,
    @"Old drain and close preserve the replacement controller owner");
  [controller closeBrowserImportDialog];

  check(NSApp.modalWindow == nil, @"All test-owned modal sessions have ended");

  // Exercise the actual chooser's returning call stack, not just a retained
  // progress panel. Its local cleanup runs before the asynchronous drain.
  for (NSString* closeMode in @[ @"signal", @"signal-replacement", @"titlebar" ]) {
    BOOL titlebarClose = [closeMode isEqualToString:@"titlebar"];
    CGRect quartz = CGDisplayBounds(displayID);
    NSString* placement = [NSString stringWithFormat:@"%d,%d,%d,%d",
      (int)quartz.origin.x, (int)quartz.origin.y, (int)quartz.size.width, (int)quartz.size.height];
    setenv("BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION", "1", 1);
    setenv("BROWSER_SHELL_INITIAL_WINDOW_BOUNDS", placement.UTF8String, 1);
    __block NSPanel* chooser = nil;
    __block BrowserImportDialogHelper* chooserHelper = nil;
    __block NSUInteger chooserCloses = 0;
    __block NSUInteger cancelCompletions = 0;
    __block id closeObserver = nil;
    later(^{
      chooser = controller.browserImportPanel;
      chooserHelper = controller.browserImportDialogHelper;
      verify(chooser);
      check(chooser.visible && NSApp.modalWindow == chooser,
        @"The real source chooser is visible in its owned modal wait");
      closeObserver = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification
                                                                      object:chooser
                                                                       queue:nil
                                                                  usingBlock:^(NSNotification*) { chooserCloses++; }];
      if (titlebarClose) {
        [chooser performClose:nil];
        return;
      }
      [controller cancelBrowserImportDialogForOwner:@"source-chooser"
                                         completion:^(BOOL cancelled) {
                                           check(cancelled, @"Source chooser cancellation reports success");
                                           cancelCompletions++;
                                         }];
    });
    __block BOOL chooserTimedOut = NO;
    NSTimer* chooserWatchdog = [NSTimer timerWithTimeInterval:2
                                                      repeats:NO
                                                        block:^(NSTimer*) {
                                                          chooserTimedOut = YES;
                                                          NSPanel* ownedPanel = controller.browserImportPanel;
                                                          if ([controller.browserImportDialogHelper.importOwnerId isEqualToString:@"source-chooser"] && NSApp.modalWindow == ownedPanel)
                                                            [NSApp stopModalWithCode:NSModalResponseAbort];
                                                        }];
    [NSRunLoop.mainRunLoop addTimer:chooserWatchdog forMode:NSModalPanelRunLoopMode];
    NSDictionary* result = [controller showBrowserImportDialogWithData:@{
      @"presentationMode" : @"standalone",
      @"importOwnerId" : @"source-chooser",
      @"browserCards" : @[ @{@"browser" : @"dia",
        @"browserName" : @"Dia",
        @"profileCount" : @1,
        @"profiles" : @[ @{@"id" : @"synthetic", @"name" : @"Synthetic Space"} ],
        @"importItems" : @[]} ]
    }];
    [chooserWatchdog invalidate];
    check(!chooserTimedOut, @"Actual source chooser exits without watchdog assistance");
    check(![result[@"confirmed"] boolValue], @"Cancelled source selection returns unconfirmed");
    check(chooserCloses == 1 && !chooser.visible,
      @"Returning source cancellation closes its captured standalone panel exactly once");
    check(controller.browserImportPanel == nil && controller.browserImportDialogHelper == nil,
      @"Returning source cancellation clears its controller owner");
    BrowserImportDialogHelper* nextOwner = nil;
    if ([closeMode isEqualToString:@"signal-replacement"]) {
      nextOwner = [BrowserImportDialogHelper new];
      nextOwner.importOwnerId = @"next-source-chooser";
      controller.browserImportDialogHelper = nextOwner;
    }
    NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:2];
    while (!titlebarClose && cancelCompletions == 0 && deadline.timeIntervalSinceNow > 0) {
      [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
    check(cancelCompletions == (titlebarClose ? 0u : 1u) && [chooserHelper importCancellationDrained],
      @"Source cancellation drains and completes exactly once");
    check(controller.browserImportDialogHelper == nextOwner && !nextOwner.cancellationRequested,
      @"The delayed source drain preserves a replacement owner");
    check(chooserCloses == 1 && !chooser.visible,
      @"The asynchronous drain does not reclose or orphan the cancelled chooser");
    [NSNotificationCenter.defaultCenter removeObserver:closeObserver];
    // Retain a failing baseline's orphan only until assertions finish.
    if (chooser.visible) [chooser close];
    controller.browserImportDialogHelper = nil;
    check(NSApp.modalWindow == nil, @"Source chooser leaves no modal wait behind");
  }
}
