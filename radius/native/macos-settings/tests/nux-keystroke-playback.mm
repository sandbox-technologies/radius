#define main NuxExistingSuiteMain
#import "nux-settings-components.mm"
#undef main

static NSArray<NSView*>* ProjectTabRows(RadiusSettingsNuxBrowserDemo* demo) {
  NSView* split=[demo.prototypeView valueForKey:@"nativeSplitRowView"];
  NSView* retained=[demo.prototypeView valueForKey:@"nativeRetainedChatRowView"];
  NSMutableArray* rows=[NSMutableArray array];
  for(NSView* view in Descendants([demo.prototypeView valueForKey:@"sidebarView"]))
    if([view.accessibilityIdentifier hasPrefix:@"import-preview.tab.open/"]||view==split||view==retained)[rows addObject:view];
  return rows;
}

int main(){@autoreleasepool{
  [NSApplication sharedApplication];[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
  Require(RadiusNuxLoadExistingPreview(),@"The production preview loads");
  actions=[NSMutableArray array];gNuxCallbackEnv=reinterpret_cast<napi_env>(1);gNuxOnActionRef=reinterpret_cast<napi_ref>(1);
  const NSTimeInterval hold=RadiusNuxShortcutReadingHold;
  const auto& timing = RadiusNuxDefaultKeyTiming;
  const NSTimeInterval lead = timing.lead, anticipation = timing.anticipation, duration = timing.duration, afterAction = timing.afterAction();
  Check(timing.glow == 0 && RadiusNuxKeyGlowProgress(0.85 - anticipation, 0.85, NO) < 0, @"The default keypress has no glow");
  RadiusNuxKeyTiming withGlow = timing;
  withGlow.glow = RadiusInteractionDuration * RadiusNuxClockScale;
  Check(fabs(RadiusNuxKeyGlowProgress(0.85 - anticipation + withGlow.glow / 2, 0.85, NO, withGlow) - 0.5) < 0.001 &&
          RadiusNuxKeyGlowProgress(0.85 - anticipation + withGlow.glow + 0.001, 0.85, NO, withGlow) < 0,
    @"The optional glow follows its configured duration");
  Check(RadiusNuxKeyGlowProgress(0.85 - anticipation, 0.85, YES, withGlow) < 0, @"Reduced Motion suppresses the optional glow");
  Check(fabs(RadiusNuxPlaybackDelta(0.02)/(0.02*1.25)-1.7)<0.001,@"Default tutorial clock is exactly 1.7 times its former speed");
  Check(fabs(lead / RadiusNuxClockScale - 1.4) < 0.001, @"Shortcuts appear 1,400 ms before the result at base speed");
  Check(fabs(anticipation / RadiusNuxClockScale - 0.6) < 0.001 && fabs(duration / RadiusNuxClockScale - 0.6) < 0.001, @"The 600 ms press starts 600 ms before its result");
  Check(fabs(timing.linger / RadiusNuxClockScale - 0.4) < 0.001, @"Shortcut cues stay visible for 400 ms after release");
  Check([RadiusNuxCommandPaletteIntroFrame(0.55 + afterAction - 0.001, NO)[@"keys"] count] == 2 &&
          [RadiusNuxCommandPaletteIntroFrame(0.55 + afterAction + 0.001, NO)[@"keys"] count] == 0,
    @"The intro shortcut clears after its full hold");
  for(NSNumber* fraction in @[@0,@0.25,@0.5,@0.75,@1]){
    double f = fraction.doubleValue, amount = RadiusNuxKeyPressAmount(1 - anticipation + f * duration, 1, NO);
    double expected=f==0.5?1:(f==0||f==1)?0:0.5;
    Check(fabs(amount-expected)<0.001,@"Keys smoothly depress then release on the deterministic playback clock");
    Check(RadiusNuxKeyPressAmount(1 - anticipation + f * duration, 1, YES) == 0, @"Reduced Motion suppresses slow key movement");
  }
  NSDictionary* introBefore=RadiusNuxCommandPaletteIntroFrame(0.55-lead-0.001,NO);
  NSDictionary* introCue=RadiusNuxCommandPaletteIntroFrame(0.55-lead+0.001,NO);
  Check([introBefore[@"keys"]count]==0&&[introCue[@"keys"]isEqual:@[@"⌘",@"L"]]&&
    [introCue[@"picker"]isEqual:@""]&&![introCue[@"pressed"]boolValue],@"Command-L is visible before the intro palette opens");
  NSArray* cueCases = @[
    @[ @0, @(RadiusNuxSearchOpenTime), @[ @"↵" ], @"picker", @"search", @"" ],
    @[ @1, @0.85, @[ @"⇥" ], @"picker", @"tabs", @"actions" ],
    @[ @2, @2.6, @[ @"↵" ], @"visualBeat", @0, @6 ],
    @[ @3, @(RadiusNuxProjectFolderOpenTime), @[ @"↵" ], @"visualBeat", @6, @7 ],
    @[ @5, @0.45, @[ @"⌘", @"⇧", @"E" ], @"visualBeat", @0, @3 ],
    @[ @5, @(RadiusNuxPromptSubmitTime()), @[ @"↵" ], @"draft", RadiusNuxChatPrompt, NSNull.null ],
    @[ @7, @0.45, @[ @"⌘", @"L" ], @"picker", @"", @"terminal" ],
    @[ @8, @(RadiusNuxGroupTerminalOpenTime), @[ @"↵" ], @"visualBeat", @4, @9 ],
    @[ @10, @0.45, @[ @"⌘", @"L" ], @"picker", @"", @"terminal" ],
    @[ @10, @(RadiusNuxTerminalSplitTime), @[ @"⌘", @"↵" ], @"visualBeat", @9, @10 ],
    @[ @11, @0.8, @[ @"⌘", @"J" ], @"visualBeat", @10, @11 ],
    @[ @12, @(RadiusNuxSpaceSwipeStart), @[ @"⌥", @"⌘", @"→" ], @"research", @NO, @YES ],
  ];
  for(NSArray* item in cueCases){
    NSInteger beat=[item[0]integerValue];NSTimeInterval at=[item[1]doubleValue];
    NSDictionary* before=RadiusNuxTutorialFrame(beat,at-lead-0.001,NO);
    NSDictionary* cue=RadiusNuxTutorialFrame(beat,at-lead+0.001,NO);
    NSDictionary* justBefore=RadiusNuxTutorialFrame(beat,at-0.001,NO);
    NSDictionary* action=RadiusNuxTutorialFrame(beat,at,NO);
    if (beat != 8 && beat != 10 && [item[2] containsObject:@"↵"]) {
      Check([justBefore[item[3]]isEqual:item[4]]&&[action[item[3]]isEqual:item[5]],
        @"Hidden Return cues preserve search, folder, chat and terminal actions");
      Check([action[@"keys"] count] == 0 && [action[@"shortcuts"] count] == 0 && ![action[@"pressed"] boolValue],
        @"Other Return actions do not display a keycap or orphan modifier");
      continue;
    }
    Check(RadiusNuxTutorialStartTime(beat, NO) <= at - lead, @"Even early scene shortcuts receive the full reading lead");
    NSDictionary* peak = RadiusNuxTutorialFrame(beat, at - anticipation + duration / 2, NO);
    Check(fabs([peak[@"pressAmount"] doubleValue] - 1) < 0.001, @"Every shortcut reaches the fully depressed pose");
    Check(![before[@"keys"]isEqual:item[2]]&&[cue[@"keys"]isEqual:item[2]],@"Every shortcut appears at its shared lead boundary");
    Check([cue[item[3]] isEqual:item[4]] && [justBefore[item[3]] isEqual:item[4]] &&
            ![cue[@"pressed"] boolValue] && [peak[item[3]] isEqual:item[4]] && [justBefore[@"pressed"] boolValue],
      @"Keys visibly depress while the browser still shows the pre-action state");
    Check([action[item[3]] isEqual:item[5]] && ![action[@"pressed"] boolValue] && [action[@"pressAmount"] doubleValue] == 0, @"The keys finish releasing as the action appears");
    Check([RadiusNuxTutorialFrame(beat, at + afterAction + 0.001, NO)[@"shortcuts"] count] == 0, @"Every demonstrated shortcut clears after its hold");
    Check([cue isEqual:RadiusNuxTutorialFrame(beat,at-lead+0.001,NO)],@"Cue timing is deterministic when paused or replayed");
    Check(![RadiusNuxTutorialFrame(beat,0,YES)[@"pressed"]boolValue],@"Reduced Motion has no delayed pressed animation");
  }
  for(NSInteger beat=0;beat<13;beat++)for(NSNumber* reduced in @[@NO,@YES]){
    for(double time=RadiusNuxTutorialStartTime(beat,NO);time<=RadiusNuxTutorialHold(beat);time+=0.1){
      NSDictionary* frame=RadiusNuxTutorialFrame(beat,time,reduced.boolValue);
      Check(beat == 8 || beat == 10 || ![frame[@"keys"] containsObject:@"↵"], @"Only opening or splitting the group terminal presents a Return key");
      for(NSArray* shortcut in frame[@"shortcuts"])
        Check(beat == 8 || beat == 10 || ![shortcut containsObject:@"↵"], @"Other shortcut cues omit Return throughout playback");
    }
  }
  for(NSString* appearance in @[NSAppearanceNameAqua,NSAppearanceNameDarkAqua]){
    RadiusNuxWindowController* c=Controller(NSMakeSize(1180,720),appearance);
    NSString* ghosttyPath=[NSFileManager.defaultManager.currentDirectoryPath stringByAppendingPathComponent:@"assets/settings/editor-icons/ghostty.svg"];
    c.configuration=@{@"assets":@{@"ghosttyLogoImagePath":ghosttyPath}};
    [c renderSplashScene];
    RadiusSettingsOnboardingPage* page=CheckPage(c,@"splash");
    RadiusSettingsNuxBrowserDemo* demo=c.nuxTutorialDemo;NSView* stage=c.currentSceneContainer;
    Check(!page.tutorialSpeedButton && page.footer.hidden, @"The production walkthrough has no speed control or footer");
    for (NSNumber* width in @[ @1180, @960, @820 ]) {
      [page setFrameSize:NSMakeSize(width.doubleValue, 720)];
      [page layout];
      CheckTutorialBrowserLayout(page);
    }
    [page setFrameSize:NSMakeSize(1180,720)];[page layout];
    Require(page.tutorialKeys&&![page.tutorialKeys acceptsFirstResponder]&&[page.tutorialKeys hitTest:NSZeroPoint]==nil,@"Keycaps stay passive");
    for(NSNumber* demoWidth in @[@960,@820,@960]){
      [demo setFrameSize:NSMakeSize(demoWidth.doubleValue,NSHeight(demo.frame))];
      NSButton* projectToggle=nil;NSButton* addProject=nil;
      for(NSView* view in Descendants([demo.prototypeView valueForKey:@"sidebarView"])){
        if([view.accessibilityIdentifier isEqual:@"radius.native-shell.projects-toggle"])projectToggle=(id)view;
        if([view.accessibilityIdentifier isEqual:@"radius.native-shell.projects-empty.add-project"])addProject=(id)view;
      }
      Require(projectToggle&&addProject,@"The opening lesson shows expanded Projects and the native Add a project empty state");
      Check([projectToggle.accessibilityLabel isEqual:@"Collapse projects"]&&projectToggle.image!=nil&&projectToggle.imagePosition==NSImageTrailing,@"Expanded Projects keeps its disclosure visible after the text without hover");
      Check(addProject.target==nil&&addProject.action==nil&&NSContainsRect(demo.bounds,[addProject convertRect:addProject.bounds toView:demo]),@"The visible add-project card stays contained and passive");
    }
    [page layout];
    NSRect browserOnPage=[demo convertRect:demo.bounds toView:page];
    Check(NSHeight(demo.frame) >= 640 && page.footer.hidden, @"The browser takes the space previously reserved for tutorial controls");
    Check(fabs(NSMidX(page.tutorialKeys.frame)-NSMidX(browserOnPage))<0.01&&
      fabs(NSMinY(page.tutorialKeys.frame)+26-NSMidY(browserOnPage))<0.01&&
      NSHeight(page.tutorialKeys.frame)==72,@"Key faces stay centered with unclipped room below for the blue glow");
    [demo applyPlaybackFrame:RadiusNuxCommandPaletteIntroFrame(1,NO)];
    [page.tutorialKeys showCue:RadiusNuxCommandPaletteIntroFrame(1,NO)];
    NSString* output=NSProcessInfo.processInfo.environment[@"RADIUS_NUX_KEYCAP_ARTIFACTS"];
    if(output.length){
      NSBitmapImageRep* bitmap=[page bitmapImageRepForCachingDisplayInRect:page.bounds];
      [page cacheDisplayInRect:page.bounds toBitmapImageRep:bitmap];
      NSString* file=[NSString stringWithFormat:@"centered-keys-%@.png",appearance];
      Check([[bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}]
        writeToFile:[output stringByAppendingPathComponent:file] atomically:YES],@"Centered shortcut preview renders");
    }
    NSView* picker=[demo.prototypeView valueForKey:@"nativePickerView"];
    CGFloat width=NSWidth(picker.frame),x=NSMinX(picker.frame);
    Check(!picker.hidden&&!demo.projectPage,@"Start with Command-L on the real empty browser");
    Check(![[demo.prototypeView valueForKey:@"nativeSidebarTitles"] containsObject:@"Pull requests"],
      @"Opening the Command Palette leaves the sidebar empty of tabs");
    BOOL offersOpenTab = NO;
    for (NSView* row in Descendants(picker))
      if (!row.hiddenOrHasHiddenAncestor && [row.accessibilityIdentifier isEqual:@"radius.omnibar.suggestion.demo-tab"])
        offersOpenTab = YES;
    Check(!offersOpenTab, @"The empty-browser palette does not offer to switch to Pull requests");
    NSRect initialCaret=[[demo.prototypeView valueForKey:@"tutorialCaretFrame"]rectValue];
    Check(NSWidth(initialCaret)==1&&NSHeight(initialCaret)>10,@"The passive search field shows a text caret without borrowing focus");
    NSString *session = nil, *search = @"github";
    for(NSUInteger count=1;count<=search.length;count++){
      NSDictionary* frame = RadiusNuxTutorialFrame(0, RadiusNuxSearchTypingStart + (count - 1) * RadiusNuxTypingInterval + 0.001, NO);
      [demo applyPlaybackFrame:frame];
      Check([[demo.prototypeView valueForKey:@"tutorialPickerValue"]isEqual:[search substringToIndex:count]],@"Search types into the actual input character by character");
      NSString* identity=[demo.prototypeView valueForKey:@"tutorialPickerSession"];
      if(session)Check([identity isEqual:session],@"Typing retains the picker session");session=identity;
      Check(![frame[@"pressed"]boolValue]&&[frame[@"shortcuts"]count]==0,@"Typing never shows letter keycaps");
      NSRect caret=[[demo.prototypeView valueForKey:@"tutorialCaretFrame"]rectValue];
      Check(NSMinX(caret)>NSMinX(initialCaret),@"Caret follows the typed search text");
    }
    const NSTimeInterval opened=RadiusNuxSearchOpenTime,loaded=opened+RadiusNuxSearchLoadingDuration;
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(0,opened-0.001,NO)];
    Check(!demo.searchLoadingView&&!demo.projectPage&&!picker.hidden,@"Loading never starts before the search is submitted");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(0,opened,NO)];
    Require(demo.searchLoadingView!=nil,@"Return immediately starts navigation feedback");
    Check(!demo.projectPage&&picker.hidden&&NSEqualRects(demo.searchLoadingView.frame,[demo browserContentFrame]),@"Navigation covers only the page, preserving the browser chrome");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(0,opened+RadiusNuxSearchLoadingDuration/2,NO)];
    RadiusNuxSearchLoadingView* loader=demo.searchLoadingView;
    Check(loader.progress>0&&loader.progress<1&&loader.alphaValue==1&&!demo.projectPage,@"The brief loading bar advances before the result appears");
    Check(![[demo.prototypeView valueForKey:@"nativeSidebarTitles"] containsObject:@"Pull requests"],
      @"The sidebar has no Pull requests tab while the first result loads");
    [c.nuxTutorialPlaybackTimer invalidate];c.nuxTutorialPlaybackTimer=nil;
    double progress=loader.progress;[[NSRunLoop mainRunLoop]runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.12]];
    Check(demo.searchLoadingView==loader&&loader.progress==progress&&loader.alphaValue==1,@"Loading has no independent timer or animation while paused");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(0,loaded+RadiusInteractionDuration*RadiusNuxPlaybackRate/2,NO)];
    Check(demo.projectPage&&demo.searchLoadingView==loader&&fabs(loader.alphaValue-0.5)<0.001,@"The page reveals beneath loading with shared 80 ms timing");
    Check([[demo.prototypeView valueForKey:@"nativeSidebarTitles"] containsObject:@"Pull requests"],
      @"The first tab appears in the sidebar with the GitHub page");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(0,loaded+RadiusInteractionDuration*RadiusNuxPlaybackRate+0.001,NO)];
    Check(!demo.searchLoadingView&&demo.projectPage,@"Navigation feedback is removed after the reveal");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(0,opened,NO)];
    [demo applyPlaybackFrame:RadiusNuxCommandPaletteIntroFrame(1,NO)];
    Check(!demo.searchLoadingView&&!demo.projectPage,@"Returning to the intro clears loading immediately");
    Check(![[demo.prototypeView valueForKey:@"nativeSidebarTitles"] containsObject:@"Pull requests"],
      @"Replaying the intro starts with no open Pull requests tab");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(0,100,YES)];
    Check(!demo.searchLoadingView,@"Reduced Motion skips simulated navigation");
    Require(demo.projectPage!=nil,@"Opening the search result reveals the GitHub page");
    NSView* originalPage=demo.projectPage;
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(1,0.9,NO)];
    Check(!picker.hidden&&demo.projectPage==originalPage,@"Tab reveals actions above the same page");
    Check([[demo.prototypeView valueForKey:@"pickerIsActionsMode"]boolValue],@"Tab enters native Actions mode");
    [page.tutorialKeys showCue:RadiusNuxTutorialFrame(1,0.9,NO)];
    Check([page.tutorialKeys.accessibilityLabel containsString:@"Tab"],@"Tab keycap has a spoken label");
    session=[demo.prototypeView valueForKey:@"tutorialPickerSession"];
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(2,1.8,NO)];
    Check([[demo.prototypeView valueForKey:@"tutorialPickerValue"]isEqual:@"> Open project"]&&[[demo.prototypeView valueForKey:@"tutorialPickerSession"]isEqual:session],@"Open project filters the same Actions session");
    Check([[demo.prototypeView valueForKey:@"pickerSuggestionCount"]integerValue]==1,@"Project search reveals one action");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(2,100,YES)];
    Check(ViewsOfClass(demo,RadiusNuxFolderChooser.class).count==1&&demo.projectPage==originalPage,@"The action opens the folder chooser over the page");
    RadiusNuxFolderChooser* chooser=(id)ViewsOfClass(demo,RadiusNuxFolderChooser.class).firstObject;
    NSRect settledFolder=chooser.frame;
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(2,2.6,NO)];
    Check(chooser.superview.alphaValue==0&&NSMinY(chooser.frame)==NSMinY(settledFolder)+8,@"Folder and scrim start together, slightly below the final position");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(2,2.6+RadiusInteractionDuration*RadiusNuxPlaybackRate/2,NO)];
    Check(chooser.superview.alphaValue>0&&chooser.superview.alphaValue<1&&NSMinY(chooser.frame)>NSMinY(settledFolder),@"Folder entrance fades and settles on the tutorial clock");
    NSRect pausedFolder=chooser.frame;CGFloat pausedOpacity=chooser.superview.alphaValue;
    [[NSRunLoop mainRunLoop]runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.12]];
    Check(NSEqualRects(chooser.frame,pausedFolder)&&chooser.superview.alphaValue==pausedOpacity,@"Pausing cannot leave an independent folder animation running");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(2,100,YES)];
    Check(NSEqualRects(chooser.frame,settledFolder)&&chooser.superview.alphaValue==1,@"Reduced Motion presents a fully settled folder immediately");
    NSUInteger systemFolders=0,selectedFolders=0;
    for(NSView* view in Descendants(chooser)){
      if([view.identifier isEqual:@"nux-system-folder-icon"]){
        systemFolders++;Check([(NSImageView*)view image]==[NSImage imageNamed:NSImageNameFolder],@"Folder icons use the system image without tinting or replacement artwork");
      }
      if([view.identifier isEqual:@"nux-selected-project-folder"]){
        selectedFolders++;Check([((RadiusSettingsNuxDemoSurface*)view).fillColor isEqual:NSColor.systemBlueColor],@"The selected project folder has a blue highlight");
      }
    }
    Check(systemFolders==3&&selectedFolders==1&&[chooser.accessibilityLabel containsString:@"Selected folder: radius"],@"The selected folder matches the project that opens");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(3,100,YES)];
    Check([demo.prototypeView valueForKey:@"nativeProjectHeaderView"]!=nil&&demo.projectPage==originalPage,@"Opening a folder adds its project without discarding the page");
    NSArray<NSView*>* initialRows=ProjectTabRows(demo);
    Require(initialRows.count==1,@"The opened project starts with its page tab");
    CGFloat projectInset=NSMinX(initialRows.firstObject.frame),projectRightInset=NSWidth(initialRows.firstObject.superview.bounds)-NSMaxX(initialRows.firstObject.frame);
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(4,1,NO)];
    NSView* projectGlow=[demo.prototypeView valueForKey:@"nativeProjectGlowView"];
    NSView* projectHeader=[demo.prototypeView valueForKey:@"nativeProjectHeaderView"];
    Check(RadiusNuxTutorialHold(4)/RadiusNuxPlaybackRate>=3&&!projectGlow.hidden&&projectGlow.alphaValue==1,@"The project reveal retains its reading time and visible glow");
    Check(projectHeader.layer.borderWidth==0&&projectGlow.layer.borderWidth==0,@"The gentle glow never adds a sharp border");
    NSRect tabOutline=[initialRows.firstObject convertRect:initialRows.firstObject.bounds toView:projectGlow.superview];
    Check(NSEqualRects(NSInsetRect(projectGlow.frame,4,4),tabOutline),@"The subtle four-point halo follows the actual tab outline, not the group bounding box");
    Check([projectGlow hitTest:NSMakePoint(NSMidX(projectGlow.frame),NSMidY(projectGlow.frame))]==nil,@"The decorative glow never intercepts input");
    if(output.length){
      [demo displayIfNeeded];NSBitmapImageRep* glowRep=[demo bitmapImageRepForCachingDisplayInRect:demo.bounds];
      [demo cacheDisplayInRect:demo.bounds toBitmapImageRep:glowRep];
      Check([[glowRep representationUsingType:NSBitmapImageFileTypePNG properties:@{}]
        writeToFile:[output stringByAppendingPathComponent:[NSString stringWithFormat:@"project-group-glow-%@.png",appearance]] atomically:YES],@"Group glow renders for visual inspection");
      NSString* displayID=NSProcessInfo.processInfo.environment[@"CODEX_VIRTUAL_DISPLAY_ID"];
      if(displayID){
        NSScreen* screen=nil;
        for(NSScreen* candidate in NSScreen.screens)
          if([candidate.deviceDescription[@"NSScreenNumber"]unsignedIntValue]==displayID.intValue)screen=candidate;
        Require(screen!=nil,@"Layer capture uses the exact leased virtual display");
        NSRect rect=NSMakeRect(NSMinX(screen.frame)+20,NSMinY(screen.frame)+20,960,564);
        Require(NSContainsRect(screen.frame,rect),@"Capture fits fully inside the isolated display before show");
        NSWindow* window=[[NSWindow alloc]initWithContentRect:rect styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed=NO;window.appearance=[NSAppearance appearanceNamed:appearance];
        NSView* preview=[[[demo.prototypeView class]alloc]initWithFrame:NSMakeRect(0,0,960,564)];
        window.contentView=preview;
        ((void(*)(id,SEL,NSInteger,id))objc_msgSend)(preview,NSSelectorFromString(@"configureWithBeat:hex:"),7,nil);
        ((void(*)(id,SEL,id))objc_msgSend)(preview,NSSelectorFromString(@"configureTutorialInput:"),@{@"projectOpen":@YES,@"projectEmphasis":@1});
        [preview layoutSubtreeIfNeeded];[window orderFront:nil];[window displayIfNeeded];
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.1]];
        NSTask* capture=[NSTask new];capture.executableURL=[NSURL fileURLWithPath:@"/usr/sbin/screencapture"];
        capture.arguments=@[@"-x",@"-o",@"-l",[NSString stringWithFormat:@"%ld",(long)window.windowNumber],
          [output stringByAppendingPathComponent:[NSString stringWithFormat:@"project-group-glow-live-%@.png",appearance]]];
        [capture launchAndReturnError:nil];[capture waitUntilExit];
        Check(capture.terminationStatus==0,@"The compositor-rendered group glow is captured");
        [window orderOut:nil];[window close];
      }
    }
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(4,RadiusInteractionDuration*RadiusNuxPlaybackRate/2,NO)];
    Check(projectGlow.alphaValue>0&&projectGlow.alphaValue<1,@"The glow fades on the shared interaction clock");
    CGFloat pausedGlow=projectGlow.alphaValue;
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.03]];
    Check(projectGlow.alphaValue==pausedGlow,@"Pausing playback freezes the glow without a background animation");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(4,100,YES)];
    Check(projectGlow.hidden,@"Reduced Motion ends with the settled group, without a flashing halo");
    Check(RadiusNuxCaretVisible(0,NO)&&!RadiusNuxCaretVisible(0.75*RadiusNuxPlaybackRate,NO)&&RadiusNuxCaretVisible(0.75*RadiusNuxPlaybackRate,YES),@"Caret blink follows playback and stays steady in Reduced Motion");
    Check(projectInset>NSMinX([[demo.prototypeView valueForKey:@"nativeProjectHeaderView"]frame]),@"Project tabs are visibly nested under the project header");
    NSString* prompt=RadiusNuxChatPrompt;
    for(NSUInteger count=1;count<=prompt.length;count++){
      NSDictionary* frame=RadiusNuxTutorialFrame(5,RadiusNuxPromptTypingStart+(count-1)*RadiusNuxTypingInterval+0.001,NO);
      Check([frame[@"draft"]isEqual:[prompt substringToIndex:count]]&&[frame[@"shortcuts"]count]==0&&![frame[@"pressed"]boolValue],@"Prompt typing is unobstructed after the opening shortcut clears");
    }
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(5,RadiusNuxPromptTypingStart+0.001,NO)];
    RadiusSettingsNuxChatView* chat=demo.chatView;Require(chat!=nil,@"Chat mounts before typing");
    WKNavigation* navigation=chat.activeNavigation;
    Check([chat.draftText isEqual:@"L"]&&[demo.prototypeView valueForKey:@"nativeProjectHeaderView"]!=nil,@"Page chat preserves the project");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(5,RadiusNuxPromptSubmitTime(),NO)];
    Check(chat.draftText==nil&&!chat.showsResult,@"Return submits the passive draft");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(6,0,NO)];
    Check(chat==demo.chatView&&chat.showsResult&&chat.activeNavigation==navigation,@"The answer arrives in the same chat");
    Check(chat.responseWords.integerValue==0,@"The tool completes before any answer text arrives");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(6,RadiusNuxResponseStart+0.15*RadiusNuxPlaybackRate,NO)];
    Check(chat.responseWords.integerValue==1,@"The answer begins one word at a time on the tutorial clock");
    NSDictionary* fractional=RadiusNuxTutorialFrame(6,RadiusNuxResponseStart+0.075*RadiusNuxPlaybackRate,NO);
    Check(fabs([fractional[@"responseWords"]doubleValue]-0.5)<0.001,@"Streaming preserves fractional progress between words");
    Check([fractional[@"chatMotion"][@"open"]doubleValue]==0,@"Tool details finish folding before the answer starts");
    double previousProgress=0;
    for(double t=RadiusNuxResponseStart;t<RadiusNuxTutorialHold(6);t+=0.02){
      NSDictionary* frame=RadiusNuxTutorialFrame(6,t,NO);
      double progress=[frame[@"responseWords"]doubleValue];
      Check(progress>=previousProgress&&progress-previousProgress<0.12,@"Response advances continuously without whole-word jumps");
      Check([frame[@"chatMotion"][@"open"]doubleValue]==0,@"Streaming never shifts the answer by folding tools beneath it");
      previousProgress=progress;
    }
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(6,0,YES)];
    Check(chat.responseWords==nil,@"Reduced Motion shows the complete answer without streaming");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(7,4.5,NO)];
    Check(!picker.hidden&&[[demo.prototypeView valueForKey:@"tutorialPickerValue"]isEqual:@""]&&![[demo.prototypeView valueForKey:@"pickerIsActionsMode"]boolValue],@"Terminal stays an empty-query quick action, never a typed search or command");
    Check([[demo.prototypeView valueForKey:@"tutorialQuickActionTitles"]isEqual:@[@"New Chat in Group",@"New Terminal in Group",@"New Terminal",@"New Chat",@"Contact the team"]],@"Quick-action options match production names and order without relabeling");
    Check([[demo.prototypeView valueForKey:@"pickerSuggestionCount"]integerValue]==5&&[[demo.prototypeView valueForKey:@"pickerSelectedIndex"]integerValue]==1,@"The complete quick-action list stays visible with the project terminal selected");
    for(double t=0;t<RadiusNuxTutorialHold(7);t+=0.05){
      NSDictionary* frame=RadiusNuxTutorialFrame(7,t,NO);
      Check([frame[@"query"]isEqual:@""]&&! [frame[@"keys"]containsObject:@"⇥"],@"Terminal never types its label or enters Actions");
    }
    Check(NSWidth(picker.frame)==width&&NSMinX(picker.frame)==x,@"Palette width and horizontal position never change");
    NSDictionary* openingTerminal = RadiusNuxTutorialFrame(8, RadiusNuxGroupTerminalOpenTime, NO);
    [demo applyPlaybackFrame:openingTerminal];
    Check(picker.hidden && [openingTerminal[@"keys"] isEqual:@[ @"↵" ]],
      @"Return stays visible when the selected group terminal opens");
    Require(demo.terminalView!=nil,@"Terminal opens in the project");
    NSView* retainedChat=[demo.prototypeView valueForKey:@"nativeRetainedChatRowView"];
    Require(retainedChat!=nil&&ProjectTabRows(demo).count==2,@"New terminal preserves the page/chat split as one row and adds one terminal row");
    CGFloat retainedChatY=NSMinY(retainedChat.frame);
    for(NSView* row in ProjectTabRows(demo))if(row!=retainedChat)
      Check(NSMinY(row.frame)>NSMaxY(retainedChat.frame),@"The terminal follows the original split in the project");
    Check(chat==demo.chatView&&chat.showsResult&&chat.alphaValue==0&&NSEqualRects(demo.terminalView.frame,[demo browserContentFrame]),@"Switching to terminal retains the chat and uses the actual native viewport");
    NSArray* sidebarTitles=[demo.prototypeView valueForKey:@"nativeSidebarTitles"];
    fprintf(stdout,"Final sidebar: %s; project=%d\n",sidebarTitles.description.UTF8String,[demo.prototypeView valueForKey:@"nativeProjectHeaderView"]!=nil);
    Check([demo.prototypeView valueForKey:@"nativeProjectHeaderView"]!=nil&&[sidebarTitles containsObject:@"Pull requests"]&&[sidebarTitles containsObject:@"Chat"]&&[sidebarTitles containsObject:@"Terminal"],@"The final workspace retains its project, page, chat and terminal");
    NSSize originalSize=demo.frame.size;
    for(NSNumber* demoWidth in @[@(originalSize.width),@820]){
      [demo setFrameSize:NSMakeSize(demoWidth.doubleValue,originalSize.height)];
      for(NSNumber* step in @[@4,@5,@6,@7,@8,@9,@8,@7,@6,@5,@4]){
        for(NSNumber* time in @[@0,@0.46,@(RadiusNuxTutorialHold(step.integerValue))]){
          [demo applyPlaybackFrame:RadiusNuxTutorialFrame(step.integerValue,time.doubleValue,NO)];
          NSArray<NSView*>* rows=ProjectTabRows(demo);
          Check(rows.count>0&&[demo.prototypeView valueForKey:@"nativeProjectHeaderView"]!=nil,@"Every project beat retains its header and tab rows, forwards and backwards");
          for(NSView* row in rows)
            Check(fabs(NSMinX(row.frame)-projectInset)<0.001&&fabs(NSWidth(row.superview.bounds)-NSMaxX(row.frame)-projectRightInset)<0.001,@"Page, split chat, and terminal always use the same project indentation after resize");
        }
      }
    }
    [demo setFrameSize:originalSize];
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(9,0,NO)];
    RadiusSettingsNuxTerminalView* originalTerminal=demo.terminalView;
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(10,2.5,NO)];
    Check(demo.terminalView==originalTerminal&&demo.terminalView.alphaValue==1&&!demo.projectPage,@"The multiplex palette opens over the existing terminal, never GitHub");
    Check(!picker.hidden&&[[demo.prototypeView valueForKey:@"pickerSelectedIndex"]integerValue]==1&&NSWidth(picker.frame)==width,@"Multiplex uses the same production terminal quick action and fixed-width palette");
    NSDictionary* right=RadiusNuxTutorialFrame(10,100,YES);
    Check([right[@"shortcuts"] isEqual:@[ @[ @"⌘", @"↵" ] ]] && [right[@"shortcutTag"] isEqual:RadiusNuxOpenInSplitTag], @"Reduced Motion keeps the final split shortcut and label");
    [demo applyPlaybackFrame:right];
    Require(!demo.projectPage&&demo.terminalView==originalTerminal&&demo.rightTerminalView,@"The right split preserves the original terminal and adds another");
    RadiusSettingsNuxTerminalView* upper=demo.rightTerminalView;
    for(NSNumber* demoWidth in @[@(originalSize.width),@820,@(originalSize.width)]){
      [demo setFrameSize:NSMakeSize(demoWidth.doubleValue,originalSize.height)];
      for(NSNumber* step in @[@10,@11,@10,@11]){
        [demo applyPlaybackFrame:RadiusNuxTutorialFrame(step.integerValue,100,YES)];
        NSArray<NSValue*>* panes=[demo.prototypeView valueForKey:@"splitContentFrames"];
        NSArray<NSView*>* headers=[demo.prototypeView valueForKey:@"nativeSplitHeaderViews"];
        Require(panes.count==(step.integerValue==11?3:2)&&headers.count==panes.count,@"Native split geometry and headers grow from two panes to three and back");
        Check(!demo.projectPage&&demo.terminalView==originalTerminal&&demo.rightTerminalView==upper,@"Splitting retains both terminal hosts without a page substitution");
        Check(NSEqualRects(originalTerminal.frame,panes[0].rectValue)&&NSEqualRects(upper.frame,panes[1].rectValue),@"Terminals fit the actual native split viewports");
        if(step.integerValue==11){
          Require(demo.lowerTerminalView!=nil,@"Command-J mounts a separate passive terminal");
          Check(NSEqualRects(demo.lowerTerminalView.frame,panes[2].rectValue)&&NSMinX(upper.frame)==NSMinX(demo.lowerTerminalView.frame)&&NSMaxY(upper.frame)<NSMinY(demo.lowerTerminalView.frame),@"The new terminal opens below the focused right pane, not below the whole browser");
          Check([demo.playbackFrame[@"keys"]isEqual:@[@"⌘",@"J"]],@"The below split uses the actual Command-J shortcut");
        }else Check(demo.lowerTerminalView.alphaValue==0,@"Going back hides the lower terminal immediately");
        for(NSView* row in ProjectTabRows(demo))Check(fabs(NSMinX(row.frame)-projectInset)<0.001,@"Multiplex keeps project tab indentation");
        NSView* preserved=[demo.prototypeView valueForKey:@"nativeRetainedChatRowView"];
        Require(preserved!=nil&&ProjectTabRows(demo).count==2,@"Multiplex retains the earlier page/chat split beside the terminal collection");
        Check(NSMinY(preserved.frame)==retainedChatY&&NSMinY([[demo.prototypeView valueForKey:@"nativeSplitRowView"]frame])>NSMaxY(preserved.frame),@"The earlier split stays in place as terminals are added");
        for(NSValue* pane in panes)Check(NSContainsRect(demo.bounds,pane.rectValue),@"Every split viewport remains inside the demo");
      }
    }
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(12,0,NO)];
    Check(demo.terminalView&&!demo.terminalView.hidden&&[demo.prototypeView valueForKey:@"nativeProjectHeaderView"],@"Spaces starts at the retained project terminal");
    NSArray* engineeringPins=[demo.prototypeView valueForKey:@"tutorialPinDomains"];
    Check([engineeringPins isEqual:@[@"github.com",@"figma.com"]],@"Engineering pins contain only its own tools, with no placeholders");
    Check([[demo.prototypeView valueForKey:@"workspaceName"]isEqual:@"Engineering"],@"The original project workspace is named Engineering");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(12,1.5,NO)];
    Check(demo.spaceGestureView&&demo.spaceGestureView.progress==0&&![demo.playbackFrame[@"research"]boolValue],@"The stationary gesture cue teaches the target before any space motion");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(12,RadiusNuxSpaceSwipeStart+RadiusNuxSpaceSwipeDuration/2,NO)];
    Require(demo.sidebarSwipe!=nil,@"The sidebar has an actual clipped outgoing/incoming swipe strip");
    Check(fabs([[demo.prototypeView valueForKey:@"tutorialChromeTransitionProgress"]doubleValue]-0.5)<0.001&&[[demo.prototypeView valueForKey:@"sidebarView"]alphaValue]==0,@"One shared backdrop interpolates with the swipe while live sidebar controls are hidden");
    NSArray* chromeWeights=[demo.prototypeView valueForKey:@"tutorialChromeBlendWeights"];
    Check(chromeWeights.count==2&&fabs([chromeWeights[0]doubleValue]-0.5)<0.001&&fabs([chromeWeights[1]doubleValue]-0.5)<0.001,@"Native space artwork blends equal normalized endpoint weights at the midpoint");
    Check(NSMaxX(demo.sidebarSwipe.frame)<=NSMinX([demo browserContentFrame])&&NSMinX(demo.sidebarSwipe.subviews[0].frame)<0&&NSMinX(demo.sidebarSwipe.subviews[1].frame)>0,@"The next sidebar arrives from the right as Engineering moves left, without moving the page");
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(12,RadiusNuxSpaceSwipeStart+RadiusNuxSpaceSwipeDuration+0.8,NO)];
    Check(!demo.sidebarSwipe&&[[demo.prototypeView valueForKey:@"sidebarView"]alphaValue]==1&&[[demo.prototypeView valueForKey:@"tutorialChromeTransitionProgress"]doubleValue]==1,@"Settling restores live controls and the final shared chrome color together");
    Check([[demo.prototypeView valueForKey:@"tutorialChromeBlendWeights"]isEqual:@[@0,@1]],@"Settling retains only the destination artwork without a tint handoff");
    Check([demo.playbackFrame[@"research"]boolValue]&&demo.documentPage&&!demo.projectPage&&![demo.prototypeView valueForKey:@"nativeProjectHeaderView"],@"The real space shortcut reveals a distinct GTM workspace");
    Check([[demo.prototypeView valueForKey:@"workspaceName"]isEqual:@"GTM"]&&[[demo.prototypeView valueForKey:@"tutorialSpaceIcons"]isEqual:@[@"💻",@"📣"]],@"Workstream names and icons are distinct");
    NSArray* gtmPins=[demo.prototypeView valueForKey:@"tutorialPinDomains"];
    Check([gtmPins isEqual:@[@"notion.so",@"calendar.google.com",@"mail.google.com"]],@"GTM pins contain only marketing tools, with no engineering pins");
    Check(![[NSSet setWithArray:gtmPins]intersectsSet:[NSSet setWithArray:engineeringPins]],@"Workstream pin sets never overlap");
    Check(![[demo.prototypeView valueForKey:@"tutorialPinDomains"]isEqual:engineeringPins]&&[[demo.prototypeView valueForKey:@"tutorialTabTitles"]isEqual:@[@"GTM launch plan",@"Campaign calendar",@"Launch messaging"]],@"GTM has its own marketing pins and tabs instead of copied engineering content");
    Check(((RadiusNuxExamplePage*)demo.documentPage).content.launchPlan&&[demo.documentPage.identifier isEqual:@"nux-demo-gtm-plan"]&&NSContainsRect(demo.bounds,demo.documentPage.frame),@"The GTM page recreates a Notion launch brief inside the browser viewport, never the shortcuts placeholder");
    for(NSNumber* width in @[@(originalSize.width),@820,@(originalSize.width)]){
      [demo setFrameSize:NSMakeSize(width.doubleValue,originalSize.height)];
      NSButton* add=nil;NSView* toggle=nil;NSUInteger count=0;
      for(NSView* view in Descendants([demo.prototypeView valueForKey:@"sidebarView"])){
        if([view.accessibilityIdentifier isEqual:@"radius.native-shell.projects-empty.add-project"]){add=(id)view;count++;}
        if([view.accessibilityIdentifier isEqual:@"radius.native-shell.projects-toggle"])toggle=view;
      }
      Require(count==1&&add&&toggle,@"GTM shows exactly one production Add a project affordance after every resize");
      Check([toggle.accessibilityLabel isEqual:@"Collapse projects"],@"GTM Projects is expanded, not just painted with an empty-state card");
      Check(NSHeight(add.frame)==88&&add.enabled&&add.action==nil&&add.target==nil,@"The native placeholder keeps production size and appearance without a live action");
      Check(NSMaxY([toggle convertRect:toggle.bounds toView:add.superview])<=NSMinY(add.frame),@"Add a project sits below the expanded Projects header");
      for(NSView* row in ProjectTabRows(demo))
        Check(NSMaxY(add.frame)<NSMinY([row convertRect:row.bounds toView:add.superview]),@"GTM tabs reflow below the empty-project UI without overlap");
      Check(NSContainsRect(demo.bounds,[add convertRect:add.bounds toView:demo])&&[demo hitTest:NSZeroPoint]==nil,@"The empty state stays visible and passive inside the tutorial");
    }
    Check([RadiusNuxTutorialFrame(12,RadiusNuxSpaceSwipeStart,NO)[@"keys"]isEqual:@[@"⌥",@"⌘",@"→"]]&&[demo.playbackFrame[@"keys"]count]==0,@"Space shortcut matches the app and clears after the switch");
    for (double t = RadiusNuxSpaceGestureEnd; t <= RadiusNuxTutorialHold(12); t += 0.1) {
      [demo applyPlaybackFrame:RadiusNuxTutorialFrame(12,t,NO)];
      Check(!demo.spaceGestureView&&[demo.playbackFrame[@"research"]boolValue]&&[[demo.prototypeView valueForKey:@"workspaceName"]isEqual:@"GTM"],@"After the swipe, the demo stays in GTM through the end");
      Check(demo.terminalView.alphaValue==0&&demo.rightTerminalView.alphaValue==0&&demo.lowerTerminalView.alphaValue==0,@"Engineering terminals stay hidden in the final space");
    }
    [demo applyPlaybackFrame:RadiusNuxTutorialFrame(12,3.5,YES)];
    Check(!demo.spaceGestureView,@"Reduced Motion skips the moving gesture cue");
    NSDictionary* sectionTitles = @{@0 : @"Search for anything, just like a browser",
      @1 : @"Press Tab to find actions",
      @2 : @"Open your projects",
      @5 : @"Chat with any page using Command + Shift + E",
      @7 : @"Run terminals next to your tabs",
      @12 : @"Stay organized with spaces"};
    NSArray* times = @[ @[ @(RadiusNuxSearchOpenTime) ], @[ @0.85 ], @[ @2.6 ], @[ @(RadiusNuxProjectFolderOpenTime) ], @[], @[ @0.45, @(RadiusNuxPromptSubmitTime()) ], @[], @[ @0.45 ], @[ @(RadiusNuxGroupTerminalOpenTime) ], @[], @[ @0.45, @(RadiusNuxTerminalSplitTime) ], @[ @0.8 ], @[ @(RadiusNuxSpaceSwipeStart + RadiusNuxSpaceSwipeDuration + 0.8) ] ];
    for(NSInteger beat=0;beat<13;beat++){
      c.nuxTutorialStep=beat;[c renderIntroScene];page=CheckPage(c,@"intro");
      NSString* sectionTitle = sectionTitles[@(beat)];
      Check(page.tutorialGlass.hidden == (sectionTitle == nil), @"Only a section change shows glass");
      if (sectionTitle) {
        NSTextField* title = (id)ViewsOfClass(page.tutorialGlass, NSTextField.class).firstObject;
        Check([title.accessibilityLabel isEqual:sectionTitle], @"Action-oriented glass headings appear in order");
        if (beat == 1 || beat == 5)
          Check([title.attributedStringValue.string containsString:@"￼"], @"The title renders its shortcut as an inline keycap");
      }
      for(NSNumber* at in times[beat]){
        NSDictionary *start = RadiusNuxTutorialFrame(beat, at.doubleValue, NO), *held = RadiusNuxTutorialFrame(beat, at.doubleValue + MAX(hold, afterAction + 0.001), NO);
        Check([held[@"shortcuts"]count]==0&&[start[@"visualBeat"]isEqual:held[@"visualBeat"]]&&[start[@"picker"]isEqual:held[@"picker"]]&&![held[@"pressed"]boolValue],@"The result remains readable after its shortcut clears");
        Check(RadiusNuxTutorialHold(beat)>at.doubleValue+hold,@"The lesson waits for the shortcut result");
      }
      for(double t=0;t<=RadiusNuxTutorialHold(beat);t+=0.05){
        NSDictionary* frame=RadiusNuxTutorialFrame(beat,t,NO);
        Check(![frame[@"keys"]containsObject:@"↓"]&&![frame[@"keys"]containsObject:@"⌃"]&&![frame[@"keys"]containsObject:@"O"],@"No arrow navigation, space switching, or extra project shortcut is taught");
      }
      for(NSNumber* time in @[@0,@1,@(RadiusNuxTutorialHold(beat))]){
        NSDictionary* frame=RadiusNuxTutorialFrame(beat,time.doubleValue,NO);
        [demo applyPlaybackFrame:frame];
        NSArray* expectedPins=[frame[@"research"]boolValue]?gtmPins:engineeringPins;
        Check([[demo.prototypeView valueForKey:@"tutorialPinDomains"]isEqual:expectedPins],@"Each space keeps its curated pin set throughout all tutorial beats");
      }
      Check([RadiusNuxTutorialFrame(beat,0,YES)isEqual:RadiusNuxTutorialFrame(beat,100,YES)],@"Reduced Motion shows stable results");
    }
    Check(c.currentSceneContainer == stage && page.footer.hidden, @"All seven sections retain one stage without a visible footer");
    [c toggleNuxTutorialPlayback:nil];
    NSDictionary* paused = demo.playbackFrame;
    c.nuxTutorialElapsed=1.2;[c.nuxTutorialPlaybackTimer fire];
    Check([demo.playbackFrame isEqual:paused]&&c.nuxTutorialElapsed==1.2,@"Pause freezes playback");
    Check(fabs(hold/RadiusNuxPlaybackRate-0.75)<0.000001,@"Shortcut reading holds remain 750ms");
    Check([RadiusNuxTutorialFrame(1, 0.85 - anticipation + duration - 0.001, NO)[@"pressed"] boolValue] && ![RadiusNuxTutorialFrame(1, 0.85 - anticipation + duration + 0.001, NO)[@"pressed"] boolValue], @"Every teaching press uses the shared slow gesture duration");
    NoAction(@"No browser, project, agent, or terminal commands are executed");Dispose(c);
  }
  printf("Progressive tutorial: %lu checks, %lu failures\n",(unsigned long)checks,(unsigned long)failures);return failures?1:0;
}}
