static BOOL RadiusNuxBeginsGlassSection(BOOL welcome, NSInteger beat) {
  return welcome || beat == 0 || beat == 1 || beat == 2 || beat == 5 || beat == 7 || beat == 12;
}

static Class RadiusNuxTutorialGlassClass(void) {
  return RadiusNuxLoadExistingPreview() ? NSClassFromString(@"RadiusNuxTutorialGlassView") : Nil;
}

- (BOOL)nuxPrototypingEnabled {
  if (self.nuxTutorialStandalonePreview) return YES;
  const char* flag = getenv("RADIUS_NUX_PROTOTYPING");
  return flag && strcmp(flag, "1") == 0 &&
         !self.browserHost.settingsImport && ![self.configuration[@"authenticationOnly"] boolValue];
}

- (BOOL)canUseNuxPrototypingTools {
  if (![self nuxPrototypingEnabled] || !self.panel || self.launchOverlayInProgress || self.nuxConfirmationOverlay) return NO;
  if ([self isGlassTutorialActive]) return !self.nuxTutorialAuthRequested;
  return [self.phase isEqual:@"auth"] && !self.authBusy && !self.accountAuthenticated &&
         !RadiusNuxAuthIsVerificationStep(self.authStep) && !RadiusNuxAuthHandoffReady(self.configuration) &&
         RadiusNuxTutorialGlassClass() != Nil;
}

- (BOOL)handleNuxPrototypingKeyEquivalent:(NSEvent*)event {
  if (event.type != NSEventTypeKeyDown || event.isARepeat) return NO;
  NSEventModifierFlags modifiers = NSEventModifierFlagCommand | NSEventModifierFlagShift |
                                   NSEventModifierFlagOption | NSEventModifierFlagControl;
  if ((event.modifierFlags & modifiers) != NSEventModifierFlagCommand || ![self canUseNuxPrototypingTools]) return NO;
  NSString* key = event.charactersIgnoringModifiers.lowercaseString;
  if ([key isEqual:@"t"]) [self showNuxKeypressInspector];
  else if ([key isEqual:@"g"]) [self showNuxGlassInspector];
  else if ([key isEqual:@"k"]) [self showNuxKeycapInspector];
  else if ([key isEqual:@"r"]) [self replayNuxPrototypingTutorial];
  else return NO;
  return YES;
}

- (void)resetNuxPrototypingTutorial {
  [self invalidateTimers];
  [self removeSceneSubviews];
  self.nuxTutorialStep = 0;
  [self renderSplashScene];
}

- (void)replayNuxPrototypingTutorial {
  if (![self canUseNuxPrototypingTools]) return;
  [self.nuxGlassInspector leavePreview];
  self.nuxTutorialPaused = NO;
  [self resetNuxPrototypingTutorial];
  [self.panel makeKeyAndOrderFront:nil];
}

- (void)showNuxKeypressInspector {
  if (![self canUseNuxPrototypingTools]) return;
  if (self.nuxGlassInspector.overlay || ![self isGlassTutorialActive]) [self replayNuxPrototypingTutorial];
  if (!self.nuxKeypressInspector) self.nuxKeypressInspector = [[RadiusNuxTimingInspector alloc] initWithTutorial:self];
  self.nuxKeypressInspector.keys.keycapDesign = self.nuxKeycapDesign;
  [self.nuxKeypressInspector show];
}

- (void)showNuxGlassInspector {
  if (![self canUseNuxPrototypingTools]) return;
  if (self.nuxGlassInspector.overlay) {
    [self.nuxGlassInspector.panel makeKeyAndOrderFront:nil];
    return;
  }
  if (self.nuxKeypressInspector.panel.visible) [self.nuxKeypressInspector.panel close];
  if (!self.nuxGlassInspector) {
    self.nuxGlassInspector = [[RadiusNuxGlassInspector alloc] initWithTutorial:self];
    __weak RadiusNuxWindowController* weakSelf = self;
    self.nuxGlassInspector.onPlayTutorial = ^{ [weakSelf replayNuxPrototypingTutorial]; };
  }
  self.nuxTutorialPaused = YES;
  [self resetNuxPrototypingTutorial];
  [self.panel makeKeyAndOrderFront:nil];
  RadiusSettingsOnboardingPage* page = (id)self.currentSceneContainer.subviews.firstObject;
  [self.nuxGlassInspector showOverlay:page.tutorialGlass];
}

- (void)showNuxKeycapInspector {
  if (![self canUseNuxPrototypingTools]) return;
  if (![self isGlassTutorialActive]) [self replayNuxPrototypingTutorial];
  if (!self.nuxKeycapInspector) self.nuxKeycapInspector = [[RadiusNuxKeycapInspector alloc] initWithTutorial:self];
  [self.nuxKeycapInspector show];
}

- (void)applyNuxKeycapDesign:(RadiusNuxKeycapDesign)design {
  if (![self canUseNuxPrototypingTools] || ![self isGlassTutorialActive]) return;
  self.nuxKeycapDesign = design;
  self.nuxKeypressInspector.keys.keycapDesign = design;
  for (NSView* child in self.currentSceneContainer.subviews) {
    if (![child isKindOfClass:RadiusSettingsOnboardingPage.class]) continue;
    RadiusSettingsOnboardingPage* page = (id)child;
    page.tutorialKeys.keycapDesign = design;
    if (page.tutorialHeadingKeys.count)
      [page.tutorialGlass setShortcutImage:RadiusNuxInlineKeycaps(page.tutorialHeadingKeys, design)];
    break;
  }
}

- (void)dismissNuxPrototypingTools {
  [self.nuxGlassInspector leavePreview];
  [self.nuxKeypressInspector.panel close];
  [self.nuxKeycapInspector.panel close];
}

// The account state machine stays in the NUX controller. Only its native
// presentation is composed from Settings primitives here.
- (RadiusSettingsOnboardingPage*)settingsPageForPhase:(NSString*)phase title:(NSString*)title subtitle:(NSString*)subtitle step:(NSUInteger)step {
  // Setup subpages (such as email verification) can share a phase. Animate
  // those boundaries too. Tutorial beats reuse their stage separately below.
  FlippedView* scene = [self sceneContainerForPhase:phase animated:self.sceneView.subviews.count>0 direction:0 resetTimers:YES];
  RadiusSettingsOnboardingPage* page = [[RadiusSettingsOnboardingPage alloc] initWithFrame:scene.bounds title:title subtitle:subtitle step:step total:8];
  [scene addSubview:page];
  if ([self.configuration[@"authenticationOnly"] boolValue] || self.browserHost.settingsImport) page.progress.hidden = YES;
  if([scene.layer animationForKey:@"nux-scene-opacity-in"])RadiusOnboardingBlur(page,YES);
  return page;
}

- (void)showNuxCue:(NSDictionary*)frame onPage:(RadiusSettingsOnboardingPage*)page {
  NSString* tag = frame[@"shortcutTag"] ?: @"";
  [page.tutorialKeys showCue:frame];
  [page.tutorialKeycapCaption showText:tag];
  [page layoutTutorialKeycaps];
}

- (void)renderSettingsIntroductionForPhase:(NSString*)phase openingGlassVisible:(BOOL)openingGlassVisible {
  [self resetPostcardAnimationState];
  self.nuxTutorialAuthRequested = NO;
  BOOL welcome=[phase isEqual:@"splash"];
  Class glassClass = RadiusNuxTutorialGlassClass();
  BOOL glassTutorial = glassClass != Nil;
  BOOL standalone = self.nuxTutorialStandalonePreview;
  BOOL tune = [self nuxPrototypingEnabled];
  NSInteger beat=MAX(0,MIN(12,self.nuxTutorialStep));
  NSArray* titles = @[ @"Search for anything, just like a browser", @"Press Tab to find actions",
    @"Open your projects", @"Open your projects", @"Open your projects",
    @"Chat with any page using ⌘⇧E", @"Chat with any page using ⌘⇧E",
    @"Multiplex libghostty terminals next to your tabs", @"Multiplex libghostty terminals next to your tabs", @"Multiplex libghostty terminals next to your tabs",
    @"Multiplex libghostty terminals next to your tabs", @"Multiplex libghostty terminals next to your tabs", @"Stay organized with spaces" ];
  NSArray* details=@[@"Type what you’re looking for, then open a result.",
    @"Use the command palette to find anything Radius can do.",
    @"Choose a folder to work on your project in Radius.",@"Choose a folder to work on your project in Radius.",@"Find your folder under Projects in the sidebar.",
    @"Ask a question with the page attached automatically.",@"Read the answer without leaving the page.",
    @"Open a terminal next to your project.",@"Open a terminal next to your project.",@"Run commands alongside your pages and chats.",
    @"Choose a terminal and open it beside your current pane.",@"Press ⌘J to open another terminal below the focused pane.",
    @"Keep code in Engineering and launch plans in GTM. Each space has its own tabs and tools."];
  NSString* title=welcome?@"Start with ⌘L":titles[beat];
  BOOL terminalLesson=!welcome&&beat>=7&&beat<=11;
  NSString* detail=welcome?@"Find a page, search the web, or run an action.":details[beat];
  RadiusSettingsOnboardingPage* page=nil;
  if(([self.phase isEqual:@"intro"]||[self.phase isEqual:@"splash"])&&self.nuxTutorialDemo.superview){
    for(NSView* child in self.currentSceneContainer.subviews)
      if([child isKindOfClass:RadiusSettingsOnboardingPage.class]){page=(id)child;break;}
  }
  if(page){
    // The stage, scroll view, browser, footer, and keyboard focus stay put.
    // Reparenting the browser here used to cancel its compositor animations.
    [self invalidateTimers];self.phase=phase;
    [self emitAnalyticsStepViewedIfNeeded:phase];[self updateWindowControlsForPhase:phase animated:NO];
    if (!glassTutorial) {
      if (!terminalLesson) RadiusOnboardingReplaceWords(page.titleLabel, title);
      RadiusOnboardingReplaceWords(page.subtitleLabel, detail);
      [self refreshBottomNavigationState];
    }
  }else{
    page=[self settingsPageForPhase:phase title:title subtitle:detail step:0];
    page.browserFocusedLayout=YES;
    page.tutorialKeys=[[RadiusNuxKeycapStrip alloc]initWithFrame:NSZeroRect];
    page.tutorialKeycapCaption = [[RadiusNuxKeycapCaption alloc] initWithFrame:NSZeroRect];
    page.tutorialKeycapCaption.identifier = @"nux-tutorial-keycap-caption";
    [page addSubview:page.tutorialKeycapCaption];
    page.tutorialKeys.identifier=@"nux-tutorial-keycaps";[page addSubview:page.tutorialKeys];[page layout];
    CGFloat width=MIN(960,NSWidth(page.body.bounds)*0.84),height=MAX(0,NSHeight(page.bodyScroll.bounds)-16);
    [page setDocumentHeight:height+16];
    RadiusSettingsNuxBrowserDemo* demo=[[RadiusSettingsNuxBrowserDemo alloc] initWithFrame:RadiusOnboardingCenteredBodyFrame(page,width,height)];
    self.nuxTutorialDemo=demo;demo.autoresizingMask=NSViewNotSizable;
    [page.body addSubview:demo];
    page.browserPreview = demo;
    page.tutorialPalette = demo;
    page.bodyScroll.hasVerticalScroller = NO;
    page.bodyScroll.verticalScrollElasticity = NSScrollElasticityNone;
    page.bodyScroll.horizontalScrollElasticity = NSScrollElasticityNone;
    if (glassTutorial) {
      page.tutorialGlass = (NSView<RadiusNuxTutorialGlass>*)[[glassClass alloc] initWithFrame:NSZeroRect];
      [page.tutorialGlass setTutorialHeadingFont:RadiusNuxDisplayFont(48, NSFontWeightMedium)
                                    subtitleFont:RadiusNuxSansFont(16, NSFontWeightRegular)];
      if (page.tutorialGlass) [page addSubview:page.tutorialGlass positioned:NSWindowAbove relativeTo:page.tutorialKeys];
      if (!standalone) {
        RadiusSettingsActionButton* skip = RadiusOnboardingAction(@"Skip tutorial", self, @selector(skipNuxTutorial:), NO);
        skip.identifier = @"nux-skip-tutorial";
        skip.plain = YES;
        skip.glassPill = YES;
        skip.accessibilityHelp = @"Continues to Radius sign-in.";
        page.tutorialSkipButton = skip;
        [page addSubview:skip positioned:NSWindowAbove relativeTo:page.tutorialGlass];
      }
      page.titleLabel.hidden = YES;
      page.subtitleLabel.hidden = YES;
      page.footer.hidden = YES;
      self.navigationBackButton = nil;
      self.navigationForwardButton = nil;
      page.accessibilityElement = YES;
      page.accessibilityRole = NSAccessibilityGroupRole;
      page.accessibilityLabel = @"Onboarding tutorial";
      __weak RadiusNuxWindowController* weakSelf = self;
      NSMutableArray* actions = [NSMutableArray arrayWithObject:
          [[NSAccessibilityCustomAction alloc] initWithName:@"Pause or resume tutorial"
                                                    handler:^BOOL {
                                                      RadiusNuxWindowController* owner = weakSelf;
                                                      if (![owner isGlassTutorialActive] || owner.nuxTutorialAuthRequested) return NO;
                                                      [owner toggleNuxTutorialPlayback:nil];
                                                      return YES;
                                                    }]];
      if (!standalone) [actions addObject:[[NSAccessibilityCustomAction alloc] initWithName:@"Continue to sign-in"
                                                                                    handler:^BOOL {
                                                                                      RadiusNuxWindowController* owner = weakSelf;
                                                                                      if (![owner isGlassTutorialActive] || owner.nuxTutorialAuthRequested) return NO;
                                                                                      [owner skipNuxTutorial:nil];
                                                                                      return YES;
                                                                                    }]];
      page.accessibilityCustomActions = actions;
    } else {
      [page placePrimaryButton:RadiusOnboardingAction(@"Continue to login", self, @selector(skipNuxTutorial:), YES)
               secondaryButton:RadiusOnboardingAction(self.nuxTutorialPaused ? @"Play" : @"Pause", self, @selector(toggleNuxTutorialPlayback:), NO)];
      page.tutorialSpeedButton = RadiusOnboardingAction(@"1×", self, @selector(cycleNuxTutorialSpeed:), NO);
      page.tutorialSpeedButton.identifier = @"nux-tutorial-speed";
      page.tutorialSpeedButton.toolTip = @"Playback speed: 1×, 1.5×, 2×, 3×. Click to cycle.";
      [page.footer addSubview:page.tutorialSpeedButton];
      [self addBottomNavigationToScene:self.currentSceneContainer];
    }
  }
  if (page.tutorialSkipButton && !page.tutorialSkipButton.enabled) page.tutorialSkipButton.enabled = YES;
  page.brandLabel.hidden=YES;
  if(terminalLesson)RadiusOnboardingTitleWithLogo(page.titleLabel,title,@"libghostty",
    [self imageForAssetKey:@"ghosttyLogoImagePath" fallbackAccountAsset:nil]);
  else page.titleLabel.accessibilityLabel=title;
  page.tutorialKeys.hidesCaption=YES;
  page.tutorialKeys.keycapDesign = self.nuxKeycapDesign;
  page.tutorialHeadingKeys = nil;
  NSUInteger chapter=beat<2?beat+1:beat<5?3:beat<7?4:beat<12?5:6;
  page.secondaryButton.title=self.nuxTutorialPaused?@"Play":@"Pause";
  page.secondaryButton.accessibilityLabel=page.secondaryButton.title;
  page.tutorialSpeedButton.title=[NSString stringWithFormat:@"%g×",RadiusNuxTutorialSpeed(self.nuxTutorialSpeedIndex)];
  page.tutorialSpeedButton.accessibilityLabel=[NSString stringWithFormat:@"Playback speed, %g times. Activate to change speed.",RadiusNuxTutorialSpeed(self.nuxTutorialSpeedIndex)];
  [page layout];
  page.progress.total=7;page.progress.step=welcome?0:chapter;page.progress.needsDisplay=YES;
  page.progress.accessibilityLabel=[NSString stringWithFormat:@"Tutorial: lesson %lu of 7",(unsigned long)(welcome?0:chapter)+1];
  RadiusNuxKeyTiming timing = tune ? self.nuxTutorialKeyTiming : RadiusNuxDefaultKeyTiming;
  self.nuxTutorialElapsed = RadiusNuxTutorialStartTime(beat, welcome, timing);
  self.nuxTutorialPreviewWait=0;
  BOOL reduced = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  NSDictionary* first = welcome ? RadiusNuxCommandPaletteIntroFrame(self.nuxTutorialElapsed, reduced, timing) : RadiusNuxTutorialFrame(beat, self.nuxTutorialElapsed, reduced, timing);
  __block BOOL showingGlass = page.tutorialGlass && RadiusNuxBeginsGlassSection(welcome, beat);
  RadiusNuxGlassTransition glass = tune ? self.nuxTutorialGlassTransition : RadiusNuxDefaultGlassTransition;
  // The unboxing itself introduces the opening lesson. Capture it at the
  // reading frame and start that same hold once the unboxing releases it.
  __block NSTimeInterval glassElapsed = openingGlassVisible && !reduced ? glass.fadeIn : 0;
  if (showingGlass) {
    NSString* glassTitle = terminalLesson ? @"Run terminals next to your tabs" : title;
    NSString* glassDetail = terminalLesson ? @"Open a terminal in your project and add more beside it." : detail;
    NSString* shortcut = nil;
    NSArray<NSString*>* keys = nil;
    if (welcome) {
      shortcut = @"⌘L";
      keys = @[ @"⌘", @"L" ];
    } else if (beat == 1) {
      shortcut = @"Tab";
      keys = @[ @"⇥" ];
    } else if (beat == 5) {
      shortcut = @"⌘⇧E";
      keys = @[ @"⌘", @"⇧", @"E" ];
    }
    NSRange range = shortcut ? [glassTitle rangeOfString:shortcut] : NSMakeRange(NSNotFound, 0);
    NSString* spokenTitle = !keys || range.location == NSNotFound ? glassTitle : [glassTitle stringByReplacingCharactersInRange:range withString:RadiusNuxSpokenShortcut(keys)];
    NSDictionary* sectionArtwork = @{@0 : @"search",
      @2 : @"folder",
      @7 : @"terminal",
      @12 : @"spaces"};
    [page.tutorialGlass setLessonArtwork:keys ? nil : sectionArtwork[@(beat)]];
    page.tutorialHeadingKeys = keys;
    [page.tutorialGlass setTitleText:glassTitle
                        subtitleText:glassDetail
                       shortcutRange:range
                       shortcutImage:keys ? RadiusNuxInlineKeycaps(keys, page.tutorialKeys.keycapDesign) : nil
                  accessibilityTitle:spokenTitle];
    page.tutorialGlass.alphaValue = glass.opacity(glassElapsed, reduced);
    page.tutorialGlass.hidden = NO;
    page.tutorialKeys.hidden = YES;
    [page.tutorialKeycapCaption showText:@""];
    if (welcome) [self.nuxTutorialDemo applyPlaybackFrame:RadiusNuxCommandPaletteIntroFrame(self.nuxTutorialElapsed, NO)];
  } else {
    page.tutorialGlass.hidden = YES;
    [self.nuxTutorialDemo applyPlaybackFrame:first];
    page.tutorialKeys.hidden = NO;
    [self showNuxCue:first onPage:page];
  }
  self.nuxTutorialLastTick=CACurrentMediaTime();
  __weak RadiusNuxWindowController* weakSelf=self;
  // Reading dwell is not an interaction-animation duration. Complex beats get
  // enough time to read; progression stops while hidden, inactive, or paused.
  // Longer holds on complete ideas, shorter holds on the steps that connect
  // them. The result is a story, not ten equally weighted setup screens.
  NSTimeInterval dwell=welcome?RadiusNuxCommandPaletteIntroHold:RadiusNuxTutorialHold(beat);
  self.nuxTutorialPlaybackTimer=[NSTimer timerWithTimeInterval:0.02 repeats:YES block:^(NSTimer* timer){
    RadiusNuxWindowController* owner=weakSelf;
    if(!owner||owner.nuxTutorialPlaybackTimer!=timer||(![owner.phase isEqual:@"intro"]&&![owner.phase isEqual:@"splash"])) {[timer invalidate];return;}
    CFTimeInterval now=CACurrentMediaTime();
    // Cap stalled frames while honoring the selected narrative speed. Lost
    // wall time isn't instruction time; Pause/Skip still acts immediately.
    double speed=RadiusNuxTutorialSpeed(owner.nuxTutorialSpeedIndex);
    CFTimeInterval delta = now - owner.nuxTutorialLastTick;
    owner.nuxTutorialLastTick = now;
    if(![owner nuxTutorialCanPlay])return;
    if (showingGlass) {
      glassElapsed += MIN(0.05, MAX(0, delta));
      BOOL reduced = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
      if (glassElapsed < glass.duration(reduced)) {
        page.tutorialGlass.alphaValue = glass.opacity(glassElapsed, reduced);
        return;
      }
      showingGlass = NO;
      page.tutorialGlass.hidden = YES;
      page.tutorialKeys.hidden = NO;
      RadiusNuxKeyTiming timing = tune ? owner.nuxTutorialKeyTiming : RadiusNuxDefaultKeyTiming;
      owner.nuxTutorialElapsed = RadiusNuxTutorialStartTime(beat, welcome, timing);
      NSDictionary* frame = welcome ? RadiusNuxCommandPaletteIntroFrame(owner.nuxTutorialElapsed, reduced, timing) : RadiusNuxTutorialFrame(beat, owner.nuxTutorialElapsed, reduced, timing);
      [owner.nuxTutorialDemo applyPlaybackFrame:frame];
      [owner showNuxCue:frame onPage:page];
      return;
    }
    CFTimeInterval elapsed = RadiusNuxPlaybackDelta(delta, speed);
    owner.nuxTutorialElapsed+=elapsed;
    const NSTimeInterval beforePrompt=RadiusNuxPromptTypingStart-0.02;
    if(!welcome&&beat==5&&owner.panel.visible&&owner.nuxTutorialElapsed>=beforePrompt&&owner.nuxTutorialElapsed<RadiusNuxPromptTypingStart+0.1&&
       owner.nuxTutorialDemo.chatView.activeNavigation&&!owner.nuxTutorialDemo.chatView.terminalReady&&!NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion){
      owner.nuxTutorialPreviewWait+=elapsed/(RadiusNuxPlaybackRate*RadiusNuxBaseSpeedMultiplier*speed);
      if(owner.nuxTutorialPreviewWait<3){owner.nuxTutorialElapsed=beforePrompt;return;}
      [owner.nuxTutorialDemo.chatView showTerminalFailure]; // show the truthful unavailable state; never stall autoplay
    }
    {
      BOOL reduced=NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
      RadiusNuxKeyTiming timing = tune ? owner.nuxTutorialKeyTiming : RadiusNuxDefaultKeyTiming;
      NSDictionary* frame = welcome ? RadiusNuxCommandPaletteIntroFrame(owner.nuxTutorialElapsed, reduced, timing) : RadiusNuxTutorialFrame(beat, owner.nuxTutorialElapsed, reduced, timing);
      [owner.nuxTutorialDemo applyPlaybackFrame:frame];
      [owner showNuxCue:frame onPage:page];
    }
    if(owner.nuxTutorialElapsed<dwell)return;
    [timer invalidate];owner.nuxTutorialPlaybackTimer=nil;
    if([owner.phase isEqual:@"splash"])[owner continueFromIntro:nil];else [owner advanceNuxTutorial:nil];
  }];
  [[NSRunLoop mainRunLoop] addTimer:self.nuxTutorialPlaybackTimer forMode:NSRunLoopCommonModes];
}
- (BOOL)isGlassTutorialActive {
  if (![self.phase isEqual:@"intro"] && ![self.phase isEqual:@"splash"]) return NO;
  for (NSView* child in self.currentSceneContainer.subviews)
    if ([child isKindOfClass:RadiusSettingsOnboardingPage.class]) return ((RadiusSettingsOnboardingPage*)child).tutorialGlass != nil;
  return NO;
}
static NSPanel* RadiusNuxMakeUnboxingPanel(NSRect screenFrame, NSWindowLevel level) {
  NSPanel* panel = [[NSPanel alloc] initWithContentRect:screenFrame
                                              styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
  panel.floatingPanel = NO;
  panel.level = level;
  panel.collectionBehavior = NSWindowCollectionBehaviorTransient | NSWindowCollectionBehaviorIgnoresCycle;
  panel.hasShadow = NO;
  panel.ignoresMouseEvents = YES;
  panel.hidesOnDeactivate = YES;
  panel.releasedWhenClosed = NO;
  return panel;
}

- (void)prepareNuxUnboxingControlsInScreenFrame:(NSRect)screenFrame {
  RadiusSettingsActionButton* skip = RadiusOnboardingAction(@"Skip unboxing", self, @selector(skipNuxUnboxing:), NO);
  skip.identifier = @"nux-skip-unboxing";
  skip.accessibilityHelp = @"Opens the first lesson of the tutorial.";
  RadiusSettingsActionButton* sound = RadiusOnboardingAction(@"Unmute", self, @selector(toggleNuxUnboxingSound:), NO);
  sound.identifier = @"nux-unboxing-sound";
  sound.enabled = self.nuxUnboxingSound != nil;
  sound.animateTitleChanges = NO;
  self.nuxUnboxingSoundButton = sound;
  [self applyNuxUnboxingSoundEnabled:NO];

  CGFloat height = 36;
  CGFloat spacing = 8;
  CGFloat inset = 24;
  CGFloat skipWidth = [skip preferredActionWidth];
  CGFloat soundWidth = [sound preferredActionWidth];
  CGFloat width = skipWidth + spacing + soundWidth;
  NSRect frame = NSMakeRect(NSMaxX(screenFrame) - width - inset, NSMinY(screenFrame) + inset, width, height);
  NSPanel* panel = RadiusNuxMakeUnboxingPanel(frame, self.nuxUnboxingTakeoverPanel.level + 1);
  panel.opaque = NO;
  panel.backgroundColor = NSColor.clearColor;
  panel.ignoresMouseEvents = NO;
  panel.appearance = self.panel.effectiveAppearance;

  skip.frame = NSMakeRect(0, 0, skipWidth, height);
  sound.frame = NSMakeRect(skipWidth + spacing, 0, soundWidth, height);
  for (RadiusSettingsActionButton* button in @[ skip, sound ]) {
    button.glassPill = YES;
    [panel.contentView addSubview:button];
    RadiusSettingsUpdateControlBackdrop(button, height / 2);
    RadiusSettingsGlassBackdrop* backdrop = RadiusSettingsControlBackdrop(button);
    if ([backdrop.effect isKindOfClass:NSVisualEffectView.class]) {
      NSVisualEffectView* material = (NSVisualEffectView*)backdrop.effect;
      material.blendingMode = NSVisualEffectBlendingModeBehindWindow;
      material.state = NSVisualEffectStateActive;
    }
  }
  self.nuxUnboxingControlsPanel = panel;
}

- (void)applyNuxUnboxingSoundEnabled:(BOOL)enabled {
  self.nuxUnboxingSoundEnabled = enabled;
  RadiusSettingsActionButton* button = self.nuxUnboxingSoundButton;
  NSString* title = enabled ? @"Mute" : @"Unmute";
  button.title = title;
  button.accessibilityLabel = title;
  button.image = [NSImage imageWithSystemSymbolName:enabled ? @"speaker.wave.2" : @"speaker.slash"
                           accessibilityDescription:nil];
}

- (void)toggleNuxUnboxingSound:(id)sender {
  if (!self.nuxUnboxingCover || !self.nuxUnboxingSound) return;
  [self applyNuxUnboxingSoundEnabled:!self.nuxUnboxingSoundEnabled];
  if (!self.nuxUnboxingSoundEnabled) {
    // Discard volume changes made while the sound was on. Only a subsequent
    // increase in the system volume should opt the user back in.
    self.nuxUnboxingOutputVolume = RadiusNuxReadOutputVolume();
    self.nuxUnboxingVolumeSampleTime = CACurrentMediaTime();
  }
  [self updateNuxUnboxingSoundPlayback];
}

- (void)skipNuxUnboxing:(id)sender {
  [self stopNuxUnboxing];
}

- (void)prepareNuxUnboxingSound {
  NSString* path = SettingsAssetPath(@"settings/nux/soft-light.m4a");
  if (!path) return;
  NSSound* sound = [[NSSound alloc] initWithContentsOfFile:path byReference:YES];
  if (sound.duration <= 0) return;
  self.nuxUnboxingSound = sound;
  self.nuxUnboxingOutputVolume = RadiusNuxReadOutputVolume();
  self.nuxUnboxingVolumeSampleTime = CACurrentMediaTime();
}

- (void)observeNuxUnboxingOutputVolume:(RadiusNuxOutputVolume)volume {
  RadiusNuxOutputVolume previous = self.nuxUnboxingOutputVolume;
  self.nuxUnboxingOutputVolume = volume;
  // A new route establishes its own baseline, even if it is louder.
  if (self.nuxUnboxingCover && self.nuxUnboxingSound && volume.device &&
      volume.device == previous.device && volume.level > previous.level + 0.001f) {
    [self applyNuxUnboxingSoundEnabled:YES];
  }
}

- (NSTimeInterval)nuxUnboxingSoundTime {
  NSTimeInterval elapsed = self.nuxUnboxingElapsed;
  NSTimeInterval revealStart = RadiusNuxUnboxingRevealStart();
  if (!self.nuxUnboxingReducedMotion || elapsed < revealStart) return elapsed;
  // Keep the bloom at the focus handoff when Reduce Motion shortens the reveal.
  return elapsed + RadiusNuxUnboxingRevealDuration + RadiusNuxLaunchOverlayHandoffDuration - RadiusInteractionDuration;
}

- (void)updateNuxUnboxingSoundPlayback {
  NSSound* sound = self.nuxUnboxingSound;
  if (!sound) return;
  BOOL visible = self.panel.visible && !self.panel.miniaturized && NSApp.active && !self.nuxConfirmationOverlay;
  NSTimeInterval time = [self nuxUnboxingSoundTime];
  if (!visible || !self.nuxUnboxingSoundEnabled || time >= sound.duration) {
    if (sound.playing) [sound stop];
    return;
  }
  if (sound.playing && fabs(sound.currentTime - time) > 0.2) [sound stop];
  if (!sound.playing) {
    // Soften the cut when opting in partway through the cue or resuming it.
    self.nuxUnboxingSoundFadeStart = self.nuxUnboxingElapsed;
    sound.volume = 0;
    sound.currentTime = time;
    if (![sound play]) {
      [self applyNuxUnboxingSoundEnabled:NO];
      return;
    }
  }
  sound.volume = RadiusNuxUnboxingUnit(
    (self.nuxUnboxingElapsed - self.nuxUnboxingSoundFadeStart) / RadiusInteractionDuration);
}

- (void)renderInitialSplashScene {
  NSWindow* window = self.panel;
  NSScreen* screen = window.screen ?: NSScreen.mainScreen;
  NSRect screenFrame = screen.frame;
  BOOL unboxing = [self.configuration[@"showBrandedUnboxing"] boolValue] &&
                  !self.browserHost.settingsImport && !NSIsEmptyRect(screenFrame);
  [self renderSettingsIntroductionForPhase:@"splash" openingGlassVisible:unboxing];
  if (!unboxing || !self.nuxTutorialDemo.prototypeView) return;
  NSView* stage = self.currentSceneContainer;
  NSRect windowRect = [stage convertRect:stage.bounds toView:nil];
  NSRect screenRect = [window convertRectToScreen:windowRect];
  NSRect target = NSMakeRect(NSMinX(screenRect) - NSMinX(screenFrame),
    NSMaxY(screenFrame) - NSMaxY(screenRect),
    NSWidth(screenRect), NSHeight(screenRect));
  RadiusNuxUnboxingView* cover = [[RadiusNuxUnboxingView alloc]
    initWithFrame:NSMakeRect(0, 0, NSWidth(screenFrame), NSHeight(screenFrame))];
  [cover prepareTakeoverForTarget:target];
  if (![cover captureOpeningFrame:stage] || !cover.tutorialFrostContents) return;

  // Put the frozen tutorial in its real window. WindowServer clips it to the
  // same native rounded corners as the live page underneath.
  FlippedView* tutorialFrost = [[FlippedView alloc] initWithFrame:stage.frame];
  tutorialFrost.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  tutorialFrost.wantsLayer = YES;
  tutorialFrost.layer.contents = cover.tutorialFrostContents;
  tutorialFrost.layer.contentsScale = window.backingScaleFactor;
  tutorialFrost.layer.contentsGravity = kCAGravityResize;
  [self.sceneView addSubview:tutorialFrost positioned:NSWindowAbove relativeTo:stage];
  self.nuxUnboxingTutorialFrost = tutorialFrost;

  // The dimmer stays below the tutorial. The blur stays above it and can
  // clear separately while the desktop is still dimmed.
  NSPanel* scrim = RadiusNuxMakeUnboxingPanel(screenFrame, window.level);
  scrim.opaque = YES;
  scrim.backgroundColor = NSColor.blackColor;
  NSPanel* takeover = RadiusNuxMakeUnboxingPanel(screenFrame, window.level + 2);
  takeover.opaque = NO;
  takeover.backgroundColor = NSColor.clearColor;
  takeover.contentView = cover;
  self.nuxUnboxingCover = cover;
  self.nuxUnboxingTakeoverPanel = takeover;
  self.nuxUnboxingScrimPanel = scrim;
  self.nuxUnboxingTutorialAlpha = window.alphaValue;
  self.nuxUnboxingTutorialLevel = window.level;
  self.nuxUnboxingElapsed = 0;
  self.nuxUnboxingReducedMotion = cover.reduceMotion;
  [self prepareNuxUnboxingSound];
  [self prepareNuxUnboxingControlsInScreenFrame:screenFrame];
  [self presentNuxUnboxingAtTime:0];
  [self orderNuxUnboxingPanels];
  [self updateNuxUnboxingSoundPlayback];

  __weak RadiusNuxWindowController* weakSelf = self;
  __block CFTimeInterval previousTick = CACurrentMediaTime();
  self.nuxUnboxingTimer = [NSTimer timerWithTimeInterval:1.0 / 60
                                                 repeats:YES
                                                   block:^(NSTimer* timer) {
                                                     RadiusNuxWindowController* owner = weakSelf;
                                                     if (!owner || owner.nuxUnboxingTimer != timer) {
                                                       [timer invalidate];
                                                       return;
                                                     }
                                                     CFTimeInterval now = CACurrentMediaTime();
                                                     // Time spent in another app or in a confirmation does not consume a line.
                                                     NSTimeInterval delta = MIN(0.05, now - previousTick);
                                                     previousTick = now;
                                                     if (!owner.panel.visible || owner.panel.miniaturized || !NSApp.active) {
                                                       if (owner.nuxUnboxingTakeoverPanel.visible) [owner.nuxUnboxingTakeoverPanel orderOut:nil];
                                                       if (owner.nuxUnboxingScrimPanel.visible) [owner.nuxUnboxingScrimPanel orderOut:nil];
                                                       if (owner.nuxUnboxingControlsPanel.visible) [owner.nuxUnboxingControlsPanel orderOut:nil];
                                                       if (owner.nuxUnboxingCover && owner.panel.level != owner.nuxUnboxingTutorialLevel)
                                                         owner.panel.level = owner.nuxUnboxingTutorialLevel;
                                                       owner.nuxUnboxingOutputVolume = {};
                                                       [owner updateNuxUnboxingSoundPlayback];
                                                       return;
                                                     }
                                                     if (owner.nuxConfirmationOverlay) {
                                                       if (owner.nuxUnboxingControlsPanel.visible) [owner.nuxUnboxingControlsPanel orderOut:nil];
                                                       owner.nuxUnboxingOutputVolume = {};
                                                       [owner updateNuxUnboxingSoundPlayback];
                                                       return;
                                                     }
                                                     if (owner.nuxUnboxingCover && (!owner.nuxUnboxingTakeoverPanel.visible || !owner.nuxUnboxingScrimPanel.visible ||
                                                                                     !owner.nuxUnboxingControlsPanel.visible)) {
                                                       [owner orderNuxUnboxingPanels];
                                                     }
                                                     if (RadiusNuxPreviewOutputVolume && owner.nuxUnboxingSound && !owner.nuxUnboxingSoundEnabled &&
                                                         now - owner.nuxUnboxingVolumeSampleTime >= 0.10) {
                                                       owner.nuxUnboxingVolumeSampleTime = now;
                                                       [owner observeNuxUnboxingOutputVolume:RadiusNuxReadOutputVolume()];
                                                     }
                                                     owner.nuxUnboxingElapsed += delta;
                                                     [owner presentNuxUnboxingAtTime:owner.nuxUnboxingElapsed];
                                                     if (!owner.nuxUnboxingCover &&
                                                         (!owner.nuxUnboxingSoundEnabled || [owner nuxUnboxingSoundTime] >= owner.nuxUnboxingSound.duration)) {
                                                       [owner stopNuxUnboxing];
                                                       return;
                                                     }
                                                     [owner updateNuxUnboxingSoundPlayback];
                                                   }];
  [NSRunLoop.mainRunLoop addTimer:self.nuxUnboxingTimer forMode:NSRunLoopCommonModes];
}

- (void)orderNuxUnboxingPanels {
  NSWindow* window = self.panel;
  if (!self.nuxUnboxingCover || !window.visible || window.miniaturized || !NSApp.active) return;
  // A deminiaturize or key-window change can reorder peers at one level.
  // Keep a dedicated level for each surface until the takeover ends.
  if (window.level != self.nuxUnboxingTutorialLevel + 1) window.level = self.nuxUnboxingTutorialLevel + 1;
  [self.nuxUnboxingScrimPanel orderWindow:NSWindowBelow relativeTo:window.windowNumber];
  [self.nuxUnboxingTakeoverPanel orderWindow:NSWindowAbove relativeTo:window.windowNumber];
  [self.nuxUnboxingControlsPanel orderWindow:NSWindowAbove relativeTo:self.nuxUnboxingTakeoverPanel.windowNumber];
}

- (void)presentNuxUnboxingAtTime:(NSTimeInterval)elapsed {
  RadiusNuxUnboxingView* cover = self.nuxUnboxingCover;
  if (!cover) return;
  BOOL reduceMotion = cover.reduceMotion;
  self.nuxUnboxingReducedMotion = reduceMotion;
  NSTimeInterval revealDuration = reduceMotion ? 0 : RadiusNuxUnboxingRevealDuration;
  NSTimeInterval handoffDuration = reduceMotion ? RadiusInteractionDuration : RadiusNuxLaunchOverlayHandoffDuration;
  NSTimeInterval revealStart = RadiusNuxUnboxingRevealStart();
  NSTimeInterval sinceWelcome = elapsed - revealStart;
  NSTimeInterval sinceReveal = sinceWelcome - revealDuration;
  if (sinceReveal >= handoffDuration) {
    if (self.nuxUnboxingSoundEnabled) [self finishNuxUnboxingVisuals];
    else [self stopNuxUnboxing];
    return;
  }

  if (elapsed <= revealStart && NSApp.active && !self.nuxUnboxingOwnsPresentation) {
    NSApplicationPresentationOptions current = NSApp.presentationOptions;
    if (!(current & (NSApplicationPresentationHideDock | NSApplicationPresentationHideMenuBar |
                      NSApplicationPresentationFullScreen))) {
      self.nuxUnboxingPriorPresentation = current;
      self.nuxUnboxingOwnsPresentation = YES;
      NSApp.presentationOptions = current | NSApplicationPresentationAutoHideDock |
                                  NSApplicationPresentationAutoHideMenuBar;
    }
  }

  CGFloat surroundingsFade = sinceReveal >= 0 ? 1 : reduceMotion ? 0
                                                                 : RadiusNuxUnboxingRevealProgress(elapsed, revealDuration);
  CGFloat handoff = RadiusNuxUnboxingUnit(sinceReveal / handoffDuration);
  CGFloat scrim = RadiusNuxLaunchOverlayScrimOpacity *
                  RadiusNuxUnboxingUnit(elapsed / RadiusNuxLaunchOverlayScrimFadeInDuration) *
                  (1 - surroundingsFade);

  if (sinceWelcome < 0) {
    [cover applyTime:elapsed duration:handoffDuration playing:YES];
  } else {
    cover.headline.hidden = YES;
  }
  self.nuxUnboxingScrimPanel.alphaValue = scrim;
  self.nuxUnboxingControlsPanel.alphaValue = 1 - surroundingsFade;
  [cover applyOpeningBlurAtTime:elapsed];
  [cover applyTakeoverFade:surroundingsFade];
  self.currentSceneContainer.hidden = sinceReveal < 0;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.nuxUnboxingTutorialFrost.alphaValue = 1 - handoff;
  [CATransaction commit];
  CGFloat tutorialAlpha = sinceWelcome >= 0 ? self.nuxUnboxingTutorialAlpha : 0;
  if (self.panel.alphaValue != tutorialAlpha) self.panel.alphaValue = tutorialAlpha;
}

- (void)stopNuxUnboxing {
  [self finishNuxUnboxingVisuals];
  [self.nuxUnboxingTimer invalidate];
  self.nuxUnboxingTimer = nil;
  [self.nuxUnboxingSound stop];
  self.nuxUnboxingSound = nil;
  self.nuxUnboxingOutputVolume = {};
  self.nuxUnboxingSoundEnabled = NO;
}

- (void)finishNuxUnboxingVisuals {
  if (!self.nuxUnboxingCover) return;
  self.currentSceneContainer.hidden = NO;
  [self.nuxUnboxingTutorialFrost removeFromSuperview];
  self.nuxUnboxingTutorialFrost = nil;
  self.panel.alphaValue = self.nuxUnboxingTutorialAlpha;
  [self.nuxUnboxingTakeoverPanel orderOut:nil];
  [self.nuxUnboxingScrimPanel orderOut:nil];
  [self.nuxUnboxingTakeoverPanel close];
  [self.nuxUnboxingScrimPanel close];
  [self.nuxUnboxingControlsPanel close];
  self.nuxUnboxingControlsPanel = nil;
  self.nuxUnboxingSoundButton = nil;
  self.panel.level = self.nuxUnboxingTutorialLevel;
  self.nuxUnboxingTakeoverPanel = nil;
  self.nuxUnboxingScrimPanel = nil;
  self.nuxUnboxingCover = nil;
  if (self.nuxUnboxingOwnsPresentation) {
    NSApp.presentationOptions = self.nuxUnboxingPriorPresentation;
    self.nuxUnboxingOwnsPresentation = NO;
  }
  self.nuxTutorialLastTick = CACurrentMediaTime();
}

- (BOOL)nuxTutorialCanPlay {
  return !self.nuxUnboxingCover && !self.nuxTutorialPaused && !self.nuxGlassInspector.overlay && self.panel.visible && NSApp.active;
}
- (void)cycleNuxTutorialSpeed:(NSButton*)sender {
  if(![self.phase isEqual:@"intro"]&&![self.phase isEqual:@"splash"])return;
  self.nuxTutorialSpeedIndex=(self.nuxTutorialSpeedIndex+1)%4;
  double speed=RadiusNuxTutorialSpeed(self.nuxTutorialSpeedIndex);
  sender.title=[NSString stringWithFormat:@"%g×",speed];
  sender.accessibilityLabel=[NSString stringWithFormat:@"Playback speed, %g times. Activate to change speed.",speed];
  // Keep the mounted page, elapsed position, timer and Pause state intact.
  // Do not apply the new rate retroactively to the preceding timer interval.
  self.nuxTutorialLastTick=CACurrentMediaTime();
  NSAccessibilityPostNotification(sender,NSAccessibilityValueChangedNotification);
}
- (void)toggleNuxTutorialPlayback:(NSButton*)sender {
  if(![self.phase isEqual:@"intro"]&&![self.phase isEqual:@"splash"])return;
  self.nuxTutorialPaused=!self.nuxTutorialPaused;
  sender.title=self.nuxTutorialPaused?@"Play":@"Pause";sender.accessibilityLabel=sender.title;
}
- (void)advanceNuxTutorial:(id)sender {
  if(![self.phase isEqual:@"intro"])return;
  if (self.nuxTutorialStep < 12) {
    self.nuxTutorialStep++;
    [self renderIntroScene];
  } else if (!self.nuxTutorialStandalonePreview) [self skipNuxTutorial:sender];
}
- (void)skipNuxTutorial:(id)sender {
  if (self.nuxTutorialAuthRequested || (![self.phase isEqual:@"intro"] && ![self.phase isEqual:@"splash"])) return;
  self.nuxTutorialAuthRequested = YES;
  [self stopNuxUnboxing];
  NSView* content = self.currentSceneContainer.subviews.firstObject;
  if ([content isKindOfClass:RadiusSettingsOnboardingPage.class])
    ((RadiusSettingsOnboardingPage*)content).tutorialSkipButton.enabled = NO;
  [self dismissNuxPrototypingTools];
  [self.nuxTutorialPlaybackTimer invalidate];self.nuxTutorialPlaybackTimer=nil;
  EmitNuxActionPayload(@{@"type":@"start-auth"});
}

- (void)renderSettingsWelcomeScene {
  // Compatibility for saved/replayed `welcome` phases. This is a render-only
  // alias: never emit an action that can re-enter updateWithData in a loop.
  self.authEnvelopeView = nil;
  if ([self.phase isEqual:@"subscription"] && self.currentSceneContainer.superview == self.sceneView) return;
  [self renderSubscriptionScene];
}

- (void)renderSettingsPostcardScene {
  // Legacy developer replay entrypoint goes directly to the source chooser.
  EmitNuxActionPayload(@{@"type":@"start-import"});
}

- (void)renderSettingsImportLoadingScene {
  // Discovery is prewarmed at launch. The importer replaces this host directly;
  // there is no discovery spinner, explanatory card or extra Continue step.
  [self settingsPageForPhase:@"import" title:@"Bring your browser" subtitle:@"Import from a browser, or start fresh." step:3];
  [self addBottomNavigationToScene:self.currentSceneContainer];
}

- (void)layoutSettingsAuthForm {
  if(!self.authFormPane)return;
  RadiusSettingsOnboardingPage* page=nil;
  for(NSView* ancestor=self.authFormPane.superview;ancestor;ancestor=ancestor.superview)
    if([ancestor isKindOfClass:RadiusSettingsOnboardingPage.class]){page=(id)ancestor;break;}
  if(!page)return;
  CGFloat width=MIN(400,MAX(0,NSWidth(page.body.bounds)-48)),x=0,fieldWidth=width;
  BOOL verification=RadiusNuxAuthIsVerificationStep(self.authStep);
  CGFloat errorHeight=self.authErrorLabel.hidden?0:60;
  CGFloat height=(verification?112:self.authSignupMode?428:360)+errorHeight;
  CGFloat anchorHeight=verification?height:392;
  CGFloat top=MAX(8,floor((NSHeight(page.bodyScroll.contentView.bounds)-anchorHeight)/2));
  [page setDocumentHeight:MAX(height+24,top+height+12)];
  // The shared provider/email/password targets must not jump when the
  // confirmation row disappears or an auth error arrives. Anchor credentials
  // to the signup composition; only the lower rows change, with real frames.
  NSRect formFrame=RadiusOnboardingCenteredBodyFrame(page,width,anchorHeight);
  formFrame.size.height=height;
  self.authFormPane.frame=formFrame;
  if(verification){
    self.authVerificationCodeHost.frame=NSMakeRect(x,0,fieldWidth,56);
    self.authErrorLabel.frame=NSMakeRect(x,68,fieldWidth,48);
    self.authVerificationBackButton.frame=NSMakeRect(x,76+errorHeight,fieldWidth,32);
    return;
  }
  self.authGoogleButton.frame=NSMakeRect(x,0,(fieldWidth-12)/2,44);
  self.authGithubButton.frame=NSMakeRect(x+(fieldWidth+12)/2,0,(fieldWidth-12)/2,44);
  self.authDividerLabel.frame=NSMakeRect((width-96)/2,62,96,20);
  self.authDividerLeftLine.frame=NSMakeRect(0,71,(width-120)/2,1);
  self.authDividerRightLine.frame=NSMakeRect((width+120)/2,71,(width-120)/2,1);
  self.authEmailHost.frame=NSMakeRect(x,96,fieldWidth,56);
  self.authPasswordHost.frame=NSMakeRect(x,164,fieldWidth,56);
  self.authConfirmHost.frame=NSMakeRect(x,232,fieldWidth,56);
  self.authConfirmHost.hidden=!self.authSignupMode;self.authConfirmHost.alphaValue=1;
  CGFloat y=self.authSignupMode?300:232;
  self.authErrorLabel.frame=NSMakeRect(x,y,fieldWidth,48);y+=errorHeight;
  self.authSubmitButton.frame=NSMakeRect(x,y,fieldWidth,40);y+=60;
  CGFloat promptWidth=ceil([self.authSwitchPromptLabel.stringValue sizeWithAttributes:@{NSFontAttributeName:self.authSwitchPromptLabel.font}].width)+4;
  self.authSwitchPromptLabel.maximumNumberOfLines=1;
  self.authSwitchPromptLabel.cell.wraps=NO;
  self.authSwitchPromptLabel.cell.usesSingleLineMode=YES;
  self.authSwitchPromptLabel.preferredMaxLayoutWidth=promptWidth;
  CGFloat actionWidth=[(RadiusSettingsActionButton*)self.authModeButton preferredActionWidth];
  CGFloat left=(width-promptWidth-actionWidth)/2;
  self.authSwitchPromptLabel.frame=NSMakeRect(left,y+8,promptWidth,20);
  self.authModeButton.frame=NSMakeRect(left+promptWidth,y,actionWidth,32);
  CGFloat termsWidth=ceil([self.authTermsButton.attributedTitle size].width)+12;
  CGFloat privacyWidth=ceil([self.authPrivacyButton.attributedTitle size].width)+12;
  CGFloat legalLeft=(width-termsWidth-privacyWidth-8)/2;
  self.authTermsButton.frame=NSMakeRect(legalLeft,y+36,termsWidth,28);
  self.authPrivacyButton.frame=NSMakeRect(legalLeft+termsWidth+8,y+36,privacyWidth,28);
}

- (void)openAuthLegalDocument:(NSButton*)sender {
  if(![self.phase isEqual:@"auth"] || (sender!=self.authTermsButton&&sender!=self.authPrivacyButton))return;
  EmitNuxActionPayload(@{@"type":@"open-legal-document",@"document":sender==self.authTermsButton?@"terms":@"privacy"});
}

- (void)renderSettingsAuthSceneWithMode:(NSString*)mode email:(NSString*)email error:(NSString*)error busy:(BOOL)busy authStep:(NSString*)authStep {
  BOOL signup=![mode isEqual:@"signin"], verification=RadiusNuxAuthIsVerificationStep(authStep);
  if(!verification && !RadiusNuxAuthIsVerificationStep(self.authStep) && [self.phase isEqual:@"auth"] && self.authEmailField && self.authPasswordField && self.authConfirmField) {
    [self transitionAuthFormToSignupMode:signup email:email error:error busy:busy];
    return;
  }
  self.authSignupMode=signup;self.authStep=verification?@"verify-email":@"credentials";
  self.authVerificationEmail=verification?(email?:@""):@"";_authBusy=busy;
  RadiusSettingsOnboardingPage* page=[self settingsPageForPhase:@"auth" title:verification?@"Verify email":RadiusNuxAuthTitleText(signup) subtitle:@"" step:1];
  page.brandLabel.font = RadiusNuxDisplayFont(14, NSFontWeightMedium);
  page.brandLabel.maximumNumberOfLines = 1;
  page.brandLabel.cell.wraps = NO;
  page.brandLabel.cell.usesSingleLineMode = YES;
  NSImage* logo = [self imageForAssetKey:@"authLogoImagePath" fallbackAccountAsset:nil] ?: [[NSImage alloc] initWithContentsOfFile:RadiusNuxPreviewResourcePath(@"AuthLogomark.png")] ?
                                                                                                                                                                                      : SettingsAssetImage(@"auth/logos/logomark-solid.png");
  if (logo) {
    NSImage* mark = [logo copy];
    [mark setTemplate:YES];
    NSImageView* markView = [NSImageView imageViewWithImage:mark];
    markView.identifier = @"nux-auth-brand-mark";
    markView.imageScaling = NSImageScaleProportionallyUpOrDown;
    markView.contentTintColor = NSColor.labelColor;
    markView.accessibilityElement = NO;
    page.brandMark = markView;
    [page addSubview:markView];
  }
  self.authTitleLabel=page.titleLabel;self.authEnvelopeView=nil;
  self.authEmailField=nil;self.authPasswordField=nil;self.authConfirmField=nil;self.authVerificationCodeField=nil;
  self.authEmailHost=nil;self.authPasswordHost=nil;self.authConfirmHost=nil;self.authVerificationCodeHost=nil;
  self.authVerificationHintLabel=nil;self.authVerificationBackButton=nil;self.authModeButton=nil;self.authSwitchPromptLabel=nil;
  self.authTermsButton=nil;self.authPrivacyButton=nil;
  self.authGoogleButton=nil;self.authGithubButton=nil;self.authDividerLabel=nil;self.authDividerLeftLine=nil;self.authDividerRightLine=nil;
  CGFloat height=verification?112:signup?428:360;
  [page setDocumentHeight:height+24];
  NSRect frame=RadiusOnboardingCenteredBodyFrame(page,400,height);
  FlippedView* form=[[FlippedView alloc] initWithFrame:frame];
  form.identifier=@"nux-auth-form";form.autoresizingMask=NSViewMinXMargin|NSViewMaxXMargin|NSViewMinYMargin|NSViewMaxYMargin;
  self.authFormPane=form;[page.body addSubview:form];
  self.authErrorLabel=RadiusOnboardingLabel(error,NSZeroRect,NO);self.authErrorLabel.textColor=NSColor.systemRedColor;
  self.authErrorLabel.hidden=error.length==0;self.authErrorLabel.accessibilityLabel=@"Account error";[form addSubview:self.authErrorLabel];
  if(verification){
    self.authVerificationHintLabel=page.subtitleLabel;
    self.authVerificationHintLabel.stringValue=[NSString stringWithFormat:@"A verification code has been sent to\n%@",self.authVerificationEmail];
    self.authVerificationCodeField=[self authTextFieldWithFrame:NSMakeRect(20,88,400,56) placeholder:@"Verification code" secure:NO parent:form];
    self.authVerificationCodeHost=self.authVerificationCodeField.superview;
    self.authVerificationBackButton=RadiusOnboardingAction(RadiusNuxAuthVerificationBackText(signup),self,@selector(goBackFromAuthVerification:),NO);
    ((RadiusSettingsActionButton*)self.authVerificationBackButton).plain=YES;[form addSubview:self.authVerificationBackButton];
    self.authSubmitButton=RadiusOnboardingAction(RadiusNuxAuthVerificationSubmitText(busy),self,@selector(submitAuthVerificationCode:),YES);
  }else{
    self.authEmailField=[self authTextFieldWithFrame:NSMakeRect(20,16,400,56) placeholder:@"Email" secure:NO parent:form];self.authEmailHost=self.authEmailField.superview;self.authEmailField.stringValue=email?:@"";
    self.authPasswordField=(NSSecureTextField*)[self authTextFieldWithFrame:NSMakeRect(20,82,400,56) placeholder:@"Password" secure:YES parent:form];self.authPasswordHost=self.authPasswordField.superview;
    self.authConfirmField=(NSSecureTextField*)[self authTextFieldWithFrame:NSMakeRect(20,148,400,56) placeholder:@"Confirm Password" secure:YES parent:form];self.authConfirmHost=self.authConfirmField.superview;
    __weak RadiusNuxWindowController* weakSelf=self;
    void (^reveal)(BOOL)=^(BOOL value){ RadiusNuxWindowController* owner=weakSelf;if(!owner)return;
      EmitNuxAnalyticsInteraction(@"auth_password_visibility_toggled",@{@"enabled":@(value)});
      [(RadiusNuxAuthFieldHost*)owner.authPasswordHost applyRevealsSecureText:value];
      [(RadiusNuxAuthFieldHost*)owner.authConfirmHost applyRevealsSecureText:value]; };
    ((RadiusNuxAuthFieldHost*)self.authPasswordHost).onRevealToggled=reveal;
    ((RadiusNuxAuthFieldHost*)self.authConfirmHost).onRevealToggled=reveal;
    RadiusSettingsAuthProviderButton* google=[[RadiusSettingsAuthProviderButton alloc] initWithFrame:NSZeroRect];
    google.title=@"Google";google.accessibilityLabel=@"Continue with Google";google.font=[NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
    google.providerIcon=RadiusNuxAuthProviderIconGoogle;google.target=self;google.action=@selector(startGoogleAuth:);
    self.authGoogleButton=google;
    [form addSubview:self.authGoogleButton];
    RadiusSettingsAuthProviderButton* github=[[RadiusSettingsAuthProviderButton alloc] initWithFrame:NSZeroRect];
    github.title=@"GitHub";github.accessibilityLabel=@"Continue with GitHub";github.font=google.font;
    github.providerIcon=RadiusNuxAuthProviderIconGitHub;github.target=self;github.action=@selector(startGitHubAuth:);
    self.authGithubButton=github;
    [form addSubview:self.authGithubButton];
    self.authDividerLabel=RadiusOnboardingLabel(@"or use email",NSZeroRect,NO);self.authDividerLabel.alignment=NSTextAlignmentCenter;
    [form addSubview:self.authDividerLabel];
    self.authDividerLeftLine=[[RadiusSettingsDividerView alloc] initWithFrame:NSZeroRect];[form addSubview:self.authDividerLeftLine];
    self.authDividerRightLine=[[RadiusSettingsDividerView alloc] initWithFrame:NSZeroRect];[form addSubview:self.authDividerRightLine];
    self.authSwitchPromptLabel=RadiusOnboardingLabel([RadiusNuxAuthSwitchPromptText(signup) stringByReplacingOccurrencesOfString:@"\n" withString:@" "],NSZeroRect,NO);self.authSwitchPromptLabel.alignment=NSTextAlignmentCenter;[form addSubview:self.authSwitchPromptLabel];
    self.authModeButton=RadiusOnboardingAction(RadiusNuxAuthSwitchActionText(signup),self,@selector(toggleAuthMode:),NO);
    ((RadiusSettingsActionButton*)self.authModeButton).plain=YES;
    ((RadiusSettingsActionButton*)self.authModeButton).compactInlineBackground=YES;
    [form addSubview:self.authModeButton];
    self.authTermsButton=RadiusNuxLegalLink(@"Terms of Service",self,@selector(openAuthLegalDocument:),0);
    self.authPrivacyButton=RadiusNuxLegalLink(@"Privacy Policy",self,@selector(openAuthLegalDocument:),1);
    [form addSubview:self.authTermsButton];[form addSubview:self.authPrivacyButton];
    self.authSubmitButton=RadiusOnboardingAction(RadiusNuxAuthSubmitText(signup,busy),self,@selector(submitAuthForm:),YES);
    [self connectAuthFieldKeyViewLoop];
  }
  // Credentials submit alongside the fields; verification uses the shared
  // bottom-right action. Each step has exactly one Return target.
  if(verification)[page placePrimaryButton:self.authSubmitButton secondaryButton:nil];
  else {
    [form addSubview:self.authSubmitButton];
    [page placePrimaryButton:nil secondaryButton:nil];
  }
  [self layoutSettingsAuthForm];[self setAuthBusy:busy];[self addBottomNavigationToScene:self.currentSceneContainer];
  if(!verification&&!self.startupAnimationCompletionEmitted){self.startupAnimationCompletionEmitted=YES;EmitNuxActionPayload(@{@"type":@"startup-animation-complete"});}
}
