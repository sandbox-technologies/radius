// Reuse the unshown component harness and its synthetic action sink.
#define main NuxComponentSuiteMain
#import "nux-settings-components.mm"
#undef main

@interface NuxPlaybackTestController : RadiusNuxWindowController
@end
@implementation NuxPlaybackTestController
// Only the visibility gate is overridden. Timers, page rendering,
// generation checks and actions are the real production code.
- (BOOL)nuxTutorialCanPlay { return !self.nuxTutorialPaused; }
@end

@interface NuxPlaybackKeyPanel : NuxUnshownPanel
@end
@implementation NuxPlaybackKeyPanel
- (BOOL)isKeyWindow {
  return YES;
}
@end

static void TickTutorial(RadiusNuxWindowController* controller) {
  controller.nuxTutorialLastTick = CACurrentMediaTime() - 0.05;
  [controller.nuxTutorialPlaybackTimer fire];
}

static void SeekTutorial(RadiusNuxWindowController* controller, NSTimeInterval time) {
  controller.nuxTutorialElapsed = time;
  controller.nuxTutorialLastTick = CACurrentMediaTime();
  [controller.nuxTutorialPlaybackTimer fire];
}

int main(int argc,char**argv){@autoreleasepool{
  [NSApplication sharedApplication];[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
  Require(RadiusNuxLoadExistingPreview(),@"Preview dylib loaded");
  BrowserImportRegisterDisplayFont();
  actions=[NSMutableArray array];gNuxCallbackEnv=reinterpret_cast<napi_env>(1);gNuxOnActionRef=reinterpret_cast<napi_ref>(1);
  RadiusNuxWindowController* c=Controller(NSMakeSize(1180,720),NSAppearanceNameAqua);
  const char* previousFlag = getenv("RADIUS_NUX_PROTOTYPING");
  NSString* savedFlag = previousFlag ? @(previousFlag) : nil;
  unsetenv("RADIUS_NUX_PROTOTYPING");
  [c renderSplashScene];c.nuxTutorialElapsed=100;[c.nuxTutorialPlaybackTimer fire];
  Check([c.phase isEqual:@"splash"],@"Hidden/inactive tutorial never advances");
  object_setClass(c,NuxPlaybackTestController.class);
  RadiusSettingsOnboardingPage* page=CheckPage(c,@"splash");
  Require(page.tutorialGlass != nil, @"Production mounts the Swift glass without a prototype flag");
  CheckTutorialBrowserLayout(page);
  Check(![c nuxPrototypingEnabled] && !c.nuxKeypressInspector && !c.nuxGlassInspector,
    @"Normal onboarding does not expose the timing tools");
  BOOL reduced = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  if (!reduced) Check(page.tutorialGlass.alphaValue == 0, @"The first frame starts with a clear browser");
  c.nuxTutorialElapsed = RadiusNuxTutorialStartTime(0, YES);
  NSTimeInterval opening = c.nuxTutorialElapsed;
  NSAccessibilityCustomAction* toggle = page.accessibilityCustomActions.firstObject;
  Require(toggle.handler != nil, @"The tutorial exposes an accessible pause action");
  Check(toggle.handler() && c.nuxTutorialPaused, @"The accessible action pauses playback");
  CGFloat opacity = page.tutorialGlass.alphaValue;
  TickTutorial(c);
  Check(c.nuxTutorialElapsed == opening && page.tutorialGlass.alphaValue == opacity, @"Pause freezes both glass and demo time");
  Check(toggle.handler() && !c.nuxTutorialPaused, @"The accessible action also resumes playback");
  TickTutorial(c);
  if (!reduced) Check(page.tutorialGlass.alphaValue > 0 && page.tutorialGlass.alphaValue < 1, @"The production timer gradually brings in the glass");
  RadiusSettingsNuxBrowserDemo* browser=c.nuxTutorialDemo;
  NSView* stage=c.currentSceneContainer;
  NSView* parent=browser.superview;
  WKNavigation* chatNavigation=nil;
  NSUInteger chatGeneration=0;
  Check(RadiusInteractionDuration==0.08 && RadiusNuxNarrativeDuration==0.32 && RadiusNuxWordsDuration==0.24,
    @"Narrative timing is separate from the shared 80 ms interaction token");
  if (!reduced) {
    NSTimeInterval swipeComplete = RadiusNuxSpaceSwipeStart + RadiusNuxSpaceSwipeDuration;
    NSDictionary* settled = RadiusNuxTutorialFrame(12, swipeComplete + 0.02, NO);
    Check([settled[@"spaceGesture"] boolValue] && [settled[@"spaceGestureProgress"] doubleValue] == 1 &&
            [settled[@"spaceSwipe"] doubleValue] == 1 && [settled[@"research"] boolValue],
      @"The cue stays on the new Space after the slide finishes");
    Check(![RadiusNuxTutorialFrame(12, RadiusNuxSpaceGestureEnd, NO)[@"spaceGesture"] boolValue],
      @"The cue clears after its stationary hold");
    NSDictionary* traveling = RadiusNuxTutorialFrame(3, 0.4 * RadiusNuxClockScale, NO);
    Check([traveling[@"folderPointerTravel"] doubleValue] > 0 && [traveling[@"folderPointerTravel"] doubleValue] < 1 &&
            [traveling[@"folderPointerClick"] doubleValue] == 0,
      @"The pointer is still traveling after 400 ms at 1×");
    NSDictionary* clicked = RadiusNuxTutorialFrame(3, RadiusNuxProjectFolderClickTime + 0.02, NO);
    Check([clicked[@"folderPointerClick"] doubleValue] == 1 && [clicked[@"visualBeat"] integerValue] == 6 &&
            ![clicked[@"projectOpen"] boolValue],
      @"The clicked chooser stays visible before the project appears");
    Check([RadiusNuxTutorialFrame(3, RadiusNuxProjectFolderOpenTime, NO)[@"projectOpen"] boolValue],
      @"The project appears after the confirmation hold");
  }
  NSUInteger sections = 0;
  for (NSUInteger tick = 0; tick < 14; tick++) {
    BOOL splash = [c.phase isEqual:@"splash"];
    NSInteger beat = c.nuxTutorialStep;
    if (!page.tutorialGlass.hidden) {
      sections++;
      Check(page.tutorialKeys.keycapDesign == RadiusNuxKeycapDesignDark,
        @"Production section headings use the MacBook keycap design");
      NSTimeInterval start = c.nuxTutorialElapsed;
      NSDictionary* frame = browser.playbackFrame;
      Check(page.tutorialKeys.hidden, @"Demo key cues wait behind the glass");
      TickTutorial(c);
      Check(c.nuxTutorialElapsed == start && [browser.playbackFrame isEqual:frame], @"Glass time does not advance the native demo");
      for (NSUInteger i = 0; i < 80 && !page.tutorialGlass.hidden; i++) TickTutorial(c);
      Check(page.tutorialGlass.hidden && !page.tutorialKeys.hidden, @"The glass clears before the demo hands off");
    }
    Check(page.tutorialKeys.keycapDesign == RadiusNuxKeycapDesignDark,
      @"Production keypress cues use the MacBook design throughout the tutorial");
    if (!splash && beat == 3 && !reduced) {
      SeekTutorial(c, RadiusNuxProjectFolderClickTime - RadiusInteractionDuration * RadiusNuxClockScale / 2);
      RadiusNuxFolderChooser* chooser = (id)ViewsOfClass(browser, RadiusNuxFolderChooser.class).firstObject;
      Require(chooser != nil, @"The production folder lesson mounts the native chooser");
      Check(chooser.pointer.superview == chooser && chooser.openControl.nativeCell.highlighted &&
              chooser.pointer.clickProgress > 0 && chooser.pointer.clickProgress < 1,
        @"The simulated mouse click animates the actual Open button");
      SeekTutorial(c, RadiusNuxProjectFolderOpenTime - 0.04);
      Check(chooser.pointer.superview == chooser && chooser.pointer.clickProgress == 1 &&
              fabs(NSMidX(chooser.pointer.frame) - NSMidX(chooser.openControl.frame)) < 0.1 &&
              fabs(NSMidY(chooser.pointer.frame) - NSMidY(chooser.openControl.frame)) < 0.1 &&
              ViewsOfClass(browser, RadiusNuxFolderChooser.class).firstObject == chooser,
        @"The chooser and pointer stay visible on Open through the confirmation hold");
      SeekTutorial(c, RadiusNuxProjectFolderOpenTime + 0.02);
      Check(ViewsOfClass(browser, RadiusNuxFolderChooser.class).count == 0 && [browser.playbackFrame[@"projectOpen"] boolValue],
        @"The app reveals the project after the mouse confirmation");
    }
    if (!splash && beat == 5) {
      [browser applyPlaybackFrame:RadiusNuxTutorialFrame(5,5.2+RadiusNuxShortcutReadingHold,NO)];
      chatNavigation=browser.chatView.activeNavigation;chatGeneration=browser.chatView.loadGeneration;
    }
    if (!splash && beat == 8) {
      const auto& timing = RadiusNuxDefaultKeyTiming;
      c.nuxTutorialElapsed = RadiusNuxGroupTerminalOpenTime - timing.anticipation + timing.duration / 2;
      c.nuxTutorialLastTick = CACurrentMediaTime();
      [c.nuxTutorialPlaybackTimer fire];
      if (!reduced) Check([page.tutorialKeys.cue[@"shortcuts"] isEqual:@[ @[ @"↵" ] ]] &&
                            [page.tutorialKeys.cue[@"pressAmount"] doubleValue] > 0.99 &&
                            [browser.playbackFrame[@"picker"] isEqual:@"terminal"] && [browser.playbackFrame[@"selection"] integerValue] == 1,
        @"Return presses while New Terminal in Group is selected");
      CGFloat labelTop = NSMinY(page.tutorialKeycapCaption.frame);
      if (!reduced) {
        NSValue* card = [browser.prototypeView valueForKey:@"tutorialPickerCardBounds"];
        NSRect palette = [browser.nativePickerOverlay convertRect:card.rectValue toView:page];
        Check(labelTop >= NSMaxY(palette) + 7.9, @"The label and keycap sit below the actual palette card");
      }
      c.nuxTutorialElapsed = RadiusNuxGroupTerminalOpenTime + 0.01;
      c.nuxTutorialLastTick = CACurrentMediaTime();
      [c.nuxTutorialPlaybackTimer fire];
      Check([page.tutorialKeys.cue[@"shortcuts"] isEqual:@[ @[ @"↵" ] ]] &&
              [browser.playbackFrame[@"picker"] isEqual:@""] && [browser.playbackFrame[@"visualBeat"] integerValue] == 9,
        @"Return remains visible as the terminal opens in the group");
      if (!reduced) Check(fabs(NSMinY(page.tutorialKeycapCaption.frame) - labelTop) < 0.1,
        @"The cue does not jump when the palette closes");
    }
    if (!splash && (beat == 8 || beat == 10 || beat == 11)) {
      NSString* expected = beat == 8 ? RadiusNuxOpenInGroupTag : beat == 10 ? RadiusNuxOpenInSplitTag
                                                                            : RadiusNuxSplitBelowTag;
      NSTimeInterval action = beat == 8 ? RadiusNuxGroupTerminalOpenTime : beat == 10 ? RadiusNuxTerminalSplitTime
                                                                                      : 0.8;
      c.nuxTutorialElapsed = action + 0.02;
      c.nuxTutorialLastTick = CACurrentMediaTime();
      [c.nuxTutorialPlaybackTimer fire];
      Check(!page.tutorialKeycapCaption.hidden && [page.tutorialKeycapCaption.label.stringValue isEqual:expected] &&
              page.tutorialKeys.keycapDesign == RadiusNuxKeycapDesignDark &&
              NSMaxY(page.tutorialKeycapCaption.frame) < NSMinY(page.tutorialKeys.frame),
        @"Each terminal action displays its glass label above its Mac keycaps");
    }
    if (!splash && beat == 12 && !reduced) {
      SeekTutorial(c, RadiusNuxSpaceSwipeStart + RadiusNuxSpaceSwipeDuration + 0.02);
      Require(browser.spaceGestureView != nil, @"The production lesson shows the two-finger gesture after the switch");
      Check(browser.spaceGestureView.superview == browser.demoCanvas && browser.spaceGestureView.progress == 1 &&
              [browser.playbackFrame[@"research"] boolValue] && !browser.sidebarSwipe,
        @"The two-finger cue remains on the settled GTM Space");
      SeekTutorial(c, RadiusNuxSpaceGestureEnd + 0.02);
      Check(!browser.spaceGestureView && [browser.playbackFrame[@"research"] boolValue],
        @"The gesture clears after its hold and leaves the new Space visible");
    }
    NSTimer* previous=c.nuxTutorialPlaybackTimer;
    if([c.phase isEqual:@"intro"]){
      NSInteger beat=c.nuxTutorialStep;
      c.nuxTutorialElapsed=RadiusNuxTutorialHold(beat)-0.1;
      c.nuxTutorialLastTick=CACurrentMediaTime();[previous fire];
      Check(previous.valid&&c.nuxTutorialStep==beat,@"The controller preserves the extended shortcut reading time before advancing");
    }
    c.nuxTutorialElapsed=100;[previous fire];
    Check(!previous.valid,@"Each automatic page change invalidates the old timer");
    Check(c.nuxTutorialDemo==browser,@"Automatic beats animate the same browser instance");
    Check(c.currentSceneContainer==stage&&browser.superview==parent,@"Playback never replaces the stage or reparents its browser");
    Check(page.tutorialSkipButton.enabled == !c.nuxTutorialAuthRequested &&
            !page.primaryButton && !page.secondaryButton && !page.tutorialSpeedButton,
      @"The corner skip button stays available until the sign-in handoff");
    if(c.nuxTutorialStep==6)Check(chatNavigation&&browser.chatView.activeNavigation==chatNavigation&&browser.chatView.loadGeneration==chatGeneration,
      @"The answer updates the existing chat document without navigation or a loading flash");
  }
  Check(sections == 7, @"Only the seven section intros use the glass");
  ExpectAction(@{@"type":@"start-auth"},@"Full tutorial advances to account setup exactly once, without clicks");
  Check(c.nuxTutorialPlaybackTimer==nil,@"Completion leaves no autoplay timer");
  [c skipNuxTutorial:nil];
  NoAction(@"A duplicate request cannot reopen the account handoff");
  [c continueFromIntro:nil];
  page = CheckPage(c, @"intro");
  NSAccessibilityCustomAction* skip = page.accessibilityCustomActions.lastObject;
  Check(skip.handler && skip.handler(), @"VoiceOver can continue directly to sign-in");
  ExpectAction(@{@"type":@"start-auth"},@"Skip explicitly exits the tutorial");
  Check(c.nuxTutorialPlaybackTimer==nil,@"Skip cancels playback");
  [c renderSplashScene];
  page = CheckPage(c, @"splash");
  [page.tutorialSkipButton performClick:nil];
  ExpectAction(@{@"type" : @"start-auth"}, @"The glass Skip tutorial button continues to sign-in");
  Check(!page.tutorialSkipButton.enabled && c.nuxTutorialPlaybackTimer == nil,
    @"Clicking Skip disables the button and stops playback while sign-in loads");
  [page.tutorialSkipButton performClick:nil];
  NoAction(@"A second click cannot request sign-in again");
  [c renderSplashScene];
  object_setClass(c.panel, NuxPlaybackKeyPanel.class);
  ((NuxUnshownPanel*)c.panel).simulateVisibleForAuthMotion = YES;
  NSEvent* space = [NSEvent keyEventWithType:NSEventTypeKeyDown
                                    location:NSZeroPoint
                               modifierFlags:0
                                   timestamp:0
                                windowNumber:c.panel.windowNumber
                                     context:nil
                                  characters:@" "
                 charactersIgnoringModifiers:@" "
                                   isARepeat:NO
                                     keyCode:49];
  Check([c handleGlassTutorialKeyEquivalent:space] && c.nuxTutorialPaused, @"Space pauses tutorial playback");
  Check([c handleGlassTutorialKeyEquivalent:space] && !c.nuxTutorialPaused, @"Space resumes the tutorial");
  NSEvent* escape = [NSEvent keyEventWithType:NSEventTypeKeyDown
                                     location:NSZeroPoint
                                modifierFlags:0
                                    timestamp:0
                                 windowNumber:c.panel.windowNumber
                                      context:nil
                                   characters:@"\033"
                  charactersIgnoringModifiers:@"\033"
                                    isARepeat:NO
                                      keyCode:53];
  Check([c handleGlassTutorialKeyEquivalent:escape], @"Escape offers a keyboard path to sign-in");
  ExpectAction(@{@"type" : @"start-auth"}, @"Escape requests sign-in exactly once");
  ((NuxUnshownPanel*)c.panel).simulateVisibleForAuthMotion = NO;
  object_setClass(c.panel, NuxUnshownPanel.class);
  [c clearScene];
  setenv("RADIUS_NUX_PROTOTYPING", "1", 1);
  Check([c nuxPrototypingEnabled], @"The flag enables tools on the native NUX controller");
  NSDictionary* configuration = c.configuration;
  c.configuration = @{@"authenticationOnly" : @YES};
  Check(![c nuxPrototypingEnabled], @"Authentication-only windows do not expose onboarding tools");
  c.configuration = configuration;
  RadiusNuxGlassTransition glass = RadiusNuxDefaultGlassTransition;
  glass.fadeIn = 0;
  glass.hold = 0.10;
  glass.fadeOut = 0;
  c.nuxTutorialGlassTransition = glass;
  RadiusNuxKeyTiming timing = RadiusNuxDefaultKeyTiming;
  timing.lead = 0;
  timing.anticipation = 0;
  c.nuxTutorialKeyTiming = timing;
  c.nuxKeycapDesign = RadiusNuxKeycapDesignClassic;
  [c renderSplashScene];
  page = CheckPage(c, @"splash");
  Check(page.tutorialGlass.alphaValue == 1, @"The flagged tutorial scene uses the tuned glass fade");
  NSTextField* heading = (id)ViewsOfClass(page.tutorialGlass, NSTextField.class).firstObject;
  NSUInteger keycapIndex = [heading.attributedStringValue.string rangeOfString:@"￼"].location;
  Require(keycapIndex != NSNotFound, @"The welcome heading includes a keycap attachment");
  NSTextAttachment* classic = [heading.attributedStringValue attribute:NSAttachmentAttributeName atIndex:keycapIndex effectiveRange:nil];
  Check(classic.bounds.size.height >= 65, @"Heading keycaps reach at least 65 points in the full-size window");
  NSFont* headingFont = [heading.attributedStringValue attribute:NSFontAttributeName atIndex:0 effectiveRange:nil];
  NSTextField* subtitle = (id)ViewsOfClass(page.tutorialGlass, NSTextField.class).lastObject;
  Check([headingFont.fontName containsString:@"Grotesk"] && [headingFont.fontName containsString:@"Medium"] &&
          [subtitle.font.fontName containsString:@"Grotesk"] && [subtitle.font.fontName containsString:@"Regular"],
    @"The glass uses the native Radius brand fonts for its heading and supporting copy");
  NSTimer* playback = c.nuxTutorialPlaybackTimer;
  [c applyNuxKeycapDesign:RadiusNuxKeycapDesignDark];
  [page.tutorialGlass layoutSubtreeIfNeeded];
  NSTextAttachment* dark = [heading.attributedStringValue attribute:NSAttachmentAttributeName atIndex:keycapIndex effectiveRange:nil];
  Check(page.tutorialKeys.keycapDesign == RadiusNuxKeycapDesignDark && dark.image != classic.image &&
          dark.bounds.size.height == classic.bounds.size.height && dark.bounds.size.width > classic.bounds.size.width &&
          c.nuxTutorialPlaybackTimer == playback,
    @"Changing styles refreshes the actual heading and demo in place");

  for (NSUInteger i = 0; i < 4 && !page.tutorialGlass.hidden; i++) TickTutorial(c);
  Check(page.tutorialGlass.hidden, @"The tuned glass hold applies to the real scene timer");
  Check(c.nuxTutorialElapsed == RadiusNuxTutorialStartTime(0, YES, timing) &&
          c.nuxTutorialElapsed != RadiusNuxTutorialStartTime(0, YES, RadiusNuxDefaultKeyTiming),
    @"The native demo starts using the tuned keypress lead");
  [c clearScene];
  if (savedFlag) setenv("RADIUS_NUX_PROTOTYPING", savedFlag.UTF8String, 1);
  else unsetenv("RADIUS_NUX_PROTOTYPING");
  NSDictionary* workspace=@{@"selectedSpaceID":@"design",@"spaces":@[
    @{@"id":@"design",@"name":@"Product design",@"selected":@YES,@"icon":@"🎨",@"colorHex":@"#D98899",
      @"folderNames":@[@"Release notes"],@"previewItems":@[
        @{@"title":@"Design library",@"domain":@"figma.com",@"pinned":@YES},
        @{@"title":@"Project repository",@"domain":@"github.com",@"pinned":@YES},
        @{@"title":@"Launch checklist",@"domain":@"notion.so",@"pinned":@NO}]},
    @{@"id":@"personal",@"name":@"Personal",@"selected":@YES,@"icon":@"🌿",@"colorHex":@"#7BD3A0",@"previewItems":@[]}]};
  [c mergeConfigurationWithData:@{@"nuxWorkspace":workspace,@"nuxLook":RadiusDefaultLook(@"#D98899")}];
  for(NSString* mode in @[NSAppearanceNameAqua,NSAppearanceNameDarkAqua]){
    c.panel.appearance=[NSAppearance appearanceNamed:mode];[c renderSettingsAppearanceScene];
    NSView* prototype=c.nuxColorDemo.prototypeView;
    Check([[prototype valueForKey:@"workspaceName"]isEqual:@"Product design"],@"Appearance uses the imported space name");
    Check([[prototype valueForKey:@"workspaceTabCount"]integerValue]==3,@"Appearance uses the imported tabs");
    Check(![[prototype valueForKey:@"hasTutorialFixture"]boolValue],@"No tutorial fixture survives the appearance handoff");
    Check([[prototype valueForKey:@"hasConfiguredLook"]boolValue],@"Source color remains active on imported content");
    if(argc>1){
      [c.sceneView layoutSubtreeIfNeeded];
      NSBitmapImageRep* bitmap=[c.sceneView bitmapImageRepForCachingDisplayInRect:c.sceneView.bounds];
      [c.sceneView cacheDisplayInRect:c.sceneView.bounds toBitmapImageRep:bitmap];
      NSString* file=[[NSString stringWithUTF8String:argv[1]]stringByAppendingPathComponent:[mode isEqual:NSAppearanceNameAqua]?@"imported-appearance-light.png":@"imported-appearance-dark.png"];
      Check([[bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}]writeToFile:file atomically:YES],@"Offscreen appearance image saved");
    }
  }
  [c clearScene];Check(c.nuxTutorialPlaybackTimer==nil,@"Leaving NUX cancels playback");Dispose(c);
  printf("%lu checks, %lu failures; no windows shown.\n",(unsigned long)checks,(unsigned long)failures);return failures?1:0;
}}
