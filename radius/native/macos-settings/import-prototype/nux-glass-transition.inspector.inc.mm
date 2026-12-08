struct RadiusNuxGlassDial {
  NSString* __unsafe_unretained label;
  NSTimeInterval RadiusNuxGlassTransition::* member;
  NSInteger maximum;
};

static const RadiusNuxGlassDial RadiusNuxGlassDials[] = {
  {@"Fade in", &RadiusNuxGlassTransition::fadeIn, 1800},
  {@"Hold", &RadiusNuxGlassTransition::hold, 4500},
  {@"Fade out", &RadiusNuxGlassTransition::fadeOut, 1800},
};

@interface RadiusNuxGlassInspector : NSObject <NSWindowDelegate>
@property(nonatomic, weak) RadiusNuxWindowController* tutorial;
@property(nonatomic, weak) NSView* overlay;
@property(nonatomic, strong) NSPanel* panel;
@property(nonatomic, strong) NSSlider* timeline;
@property(nonatomic, strong) NSTextField* readout;
@property(nonatomic, strong) NSTextField* stage;
@property(nonatomic, strong) NSButton* play;
@property(nonatomic, strong) NSButton* loop;
@property(nonatomic, strong) NSPopUpButton* curve;
@property(nonatomic, copy) NSArray<NSSlider*>* dials;
@property(nonatomic, copy) NSArray<NSTextField*>* values;
@property(nonatomic, strong) NSTimer* timer;
@property(nonatomic) CFTimeInterval lastTick;
@property(nonatomic) NSTimeInterval elapsed;
@property(nonatomic, copy) void (^onPlayTutorial)(void);
- (instancetype)initWithTutorial:(RadiusNuxWindowController*)tutorial;
- (void)showOverlay:(NSView*)overlay;
- (void)leavePreview;
@end

@implementation RadiusNuxGlassInspector
- (instancetype)initWithTutorial:(RadiusNuxWindowController*)tutorial {
  self = [super init];
  if (!self) return nil;
  _tutorial = tutorial;
  RadiusNuxToolPanel* panel = [[RadiusNuxToolPanel alloc] initWithContentRect:NSMakeRect(0, 0, 422, 338)
                                                                    styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskUtilityWindow
                                                                      backing:NSBackingStoreBuffered
                                                                        defer:NO];
  panel.tutorial = tutorial;
  _panel = panel;
  _panel.title = @"Glass Transition";
  _panel.floatingPanel = YES;
  _panel.hidesOnDeactivate = !tutorial.nuxTutorialStandalonePreview;
  _panel.releasedWhenClosed = NO;
  _panel.delegate = self;
  FlippedView* content = [[FlippedView alloc] initWithFrame:_panel.contentView.bounds];
  _panel.contentView = content;

  [content addSubview:RadiusNuxTimingLabel(@"Timeline", NSMakeRect(20, 21, 120, 18), NO)];
  _readout = RadiusNuxTimingLabel(@"", NSMakeRect(280, 21, 122, 18), NO);
  _readout.font = [NSFont monospacedDigitSystemFontOfSize:13 weight:NSFontWeightMedium];
  _readout.alignment = NSTextAlignmentRight;
  [content addSubview:_readout];
  _timeline = [NSSlider sliderWithValue:0 minValue:0 maxValue:1 target:self action:@selector(scrub:)];
  _timeline.frame = NSMakeRect(19, 43, 384, 22);
  _timeline.continuous = YES;
  _timeline.accessibilityLabel = @"Glass transition timeline";
  [content addSubview:_timeline];
  _panel.initialFirstResponder = _timeline;
  _stage = RadiusNuxTimingLabel(@"", NSMakeRect(20, 70, 382, 17), YES);
  [content addSubview:_stage];

  _play = [NSButton buttonWithTitle:@"Play" target:self action:@selector(togglePlayback:)];
  _play.frame = NSMakeRect(20, 95, 86, 28);
  [content addSubview:_play];
  NSButton* replay = [NSButton buttonWithTitle:@"Replay" target:self action:@selector(replay:)];
  replay.frame = NSMakeRect(110, 95, 76, 28);
  [content addSubview:replay];
  _loop = [NSButton checkboxWithTitle:@"Loop" target:nil action:nil];
  _loop.frame = NSMakeRect(198, 95, 64, 28);
  _loop.state = NSControlStateValueOn;
  [content addSubview:_loop];
  NSButton* reset = [NSButton buttonWithTitle:@"Reset" target:self action:@selector(reset:)];
  reset.frame = NSMakeRect(324, 95, 78, 28);
  [content addSubview:reset];
  NSBox* rule = [[NSBox alloc] initWithFrame:NSMakeRect(20, 135, 382, 1)];
  rule.boxType = NSBoxSeparator;
  [content addSubview:rule];

  NSMutableArray* dials = [NSMutableArray array];
  NSMutableArray* values = [NSMutableArray array];
  for (NSUInteger i = 0; i < std::size(RadiusNuxGlassDials); i++) {
    const auto& dial = RadiusNuxGlassDials[i];
    CGFloat y = 151 + i * 34;
    [content addSubview:RadiusNuxTimingLabel(dial.label, NSMakeRect(20, y + 4, 126, 18), NO)];
    NSSlider* slider = [NSSlider sliderWithValue:0 minValue:0 maxValue:dial.maximum target:self action:@selector(adjust:)];
    slider.frame = NSMakeRect(143, y, 176, 23);
    slider.continuous = YES;
    slider.tag = i;
    slider.accessibilityLabel = dial.label;
    [content addSubview:slider];
    [dials addObject:slider];
    NSTextField* value = [[NSTextField alloc] initWithFrame:NSMakeRect(331, y, 49, 23)];
    value.font = [NSFont monospacedDigitSystemFontOfSize:12 weight:NSFontWeightRegular];
    value.alignment = NSTextAlignmentRight;
    value.tag = i;
    value.target = self;
    value.action = @selector(adjust:);
    value.cell.sendsActionOnEndEditing = YES;
    NSNumberFormatter* formatter = [NSNumberFormatter new];
    formatter.numberStyle = NSNumberFormatterDecimalStyle;
    formatter.allowsFloats = NO;
    formatter.usesGroupingSeparator = NO;
    value.formatter = formatter;
    value.accessibilityLabel = [dial.label stringByAppendingString:@" in milliseconds"];
    [content addSubview:value];
    [values addObject:value];
    [content addSubview:RadiusNuxTimingLabel(@"ms", NSMakeRect(385, y + 4, 18, 17), YES)];
  }
  _dials = [dials copy];
  _values = [values copy];

  [content addSubview:RadiusNuxTimingLabel(@"Easing", NSMakeRect(20, 258, 110, 18), NO)];
  _curve = [[NSPopUpButton alloc] initWithFrame:NSMakeRect(143, 250, 259, 28) pullsDown:NO];
  [_curve addItemsWithTitles:@[ @"Ease in and out", @"Linear", @"Ease out" ]];
  _curve.target = self;
  _curve.action = @selector(changeCurve:);
  _curve.accessibilityLabel = @"Easing";
  [content addSubview:_curve];

  NSButton* tour = [NSButton buttonWithTitle:@"Play Full Tutorial" target:self action:@selector(playTutorial:)];
  tour.bezelStyle = NSBezelStyleRounded;
  tour.frame = NSMakeRect(243, 291, 159, 30);
  [content addSubview:tour];
  [self syncControls];
  return self;
}

- (void)showOverlay:(NSView*)overlay {
  self.overlay = overlay;
  NSRect tour = self.tutorial.panel.frame;
  NSRect screen = (self.tutorial.panel.screen ?: NSScreen.mainScreen).visibleFrame;
  CGFloat width = NSWidth(self.panel.frame);
  CGFloat pairWidth = NSWidth(tour) + 12 + width;
  if (self.tutorial.nuxTutorialStandalonePreview &&
      NSMaxX(tour) + 12 + width > NSMaxX(screen) - 12 && pairWidth + 24 <= NSWidth(screen)) {
    tour.origin.x = floor(NSMidX(screen) - pairWidth / 2);
    [self.tutorial.panel setFrameOrigin:tour.origin];
  }
  [self.panel setFrameTopLeftPoint:NSMakePoint(MIN(NSMaxX(tour) + 12, NSMaxX(screen) - width - 12), NSMaxY(tour))];
  [self syncControls];
  [self.panel makeKeyAndOrderFront:nil];
  [self replay:nil];
}

- (void)syncControls {
  RadiusNuxGlassTransition glass = self.tutorial.nuxTutorialGlassTransition;
  for (NSUInteger i = 0; i < self.dials.count; i++) {
    double value = round((glass.*(RadiusNuxGlassDials[i].member)) * 1000);
    self.dials[i].doubleValue = value;
    self.values[i].doubleValue = value;
  }
  [self.curve selectItemAtIndex:(NSInteger)glass.curve];
}

- (void)adjust:(NSControl*)sender {
  const auto& dial = RadiusNuxGlassDials[sender.tag];
  RadiusNuxGlassTransition glass = self.tutorial.nuxTutorialGlassTransition;
  glass.*(dial.member) = MIN(dial.maximum, MAX(0, round(sender.doubleValue))) / 1000;
  self.tutorial.nuxTutorialGlassTransition = glass;
  [self syncControls];
  [self render];
}

- (void)changeCurve:(NSPopUpButton*)sender {
  RadiusNuxGlassTransition glass = self.tutorial.nuxTutorialGlassTransition;
  glass.curve = (RadiusNuxGlassCurve)sender.indexOfSelectedItem;
  self.tutorial.nuxTutorialGlassTransition = glass;
  [self render];
}

- (void)reset:(id)sender {
  self.tutorial.nuxTutorialGlassTransition = RadiusNuxDefaultGlassTransition;
  [self syncControls];
  [self replay:nil];
}

- (NSTimeInterval)previewDuration {
  BOOL reduced = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  return self.tutorial.nuxTutorialGlassTransition.duration(reduced) + 0.35;
}

- (void)render {
  RadiusNuxGlassTransition glass = self.tutorial.nuxTutorialGlassTransition;
  BOOL reduced = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  self.elapsed = MIN(self.elapsed, self.previewDuration);
  CGFloat alpha = glass.opacity(self.elapsed, reduced);
  self.overlay.alphaValue = alpha;
  self.timeline.maxValue = round(self.previewDuration * 1000);
  self.timeline.doubleValue = round(self.elapsed * 1000);
  self.readout.stringValue = [NSString stringWithFormat:@"%.0f ms", self.timeline.doubleValue];
  NSString* phase = @"Browser clear";
  if (self.elapsed < glass.duration(reduced)) {
    if (!reduced && self.elapsed < glass.fadeIn) phase = @"Glass coming in";
    else if (reduced || self.elapsed < glass.fadeIn + glass.hold) phase = @"Title on glass";
    else phase = @"Glass clearing";
  }
  self.stage.stringValue = [NSString stringWithFormat:@"%@ · %.0f%%", phase, alpha * 100];
}

- (void)replay:(id)sender {
  self.elapsed = 0;
  [self render];
  [self start];
}

- (void)scrub:(NSSlider*)sender {
  [self stop];
  self.elapsed = round(sender.doubleValue) / 1000;
  [self render];
}

- (void)togglePlayback:(id)sender {
  if (self.timer) [self stop];
  else [self start];
}

- (void)start {
  self.lastTick = CACurrentMediaTime();
  if (self.timer) return;
  if (self.elapsed >= self.previewDuration) self.elapsed = 0;
  self.play.title = @"Pause";
  __weak RadiusNuxGlassInspector* weakSelf = self;
  self.timer = [NSTimer timerWithTimeInterval:0.02
                                      repeats:YES
                                        block:^(NSTimer* timer) {
                                          RadiusNuxGlassInspector* inspector = weakSelf;
                                          if (inspector) [inspector tick];
                                          else [timer invalidate];
                                        }];
  [NSRunLoop.mainRunLoop addTimer:self.timer forMode:NSRunLoopCommonModes];
}

- (void)tick {
  CFTimeInterval now = CACurrentMediaTime();
  double delta = MIN(0.05, MAX(0, now - self.lastTick));
  self.lastTick = now;
  if (!NSApp.active || !self.panel.visible) return;
  self.elapsed += delta;
  if (self.elapsed >= self.previewDuration) {
    if (self.loop.state == NSControlStateValueOn) self.elapsed = 0;
    else [self stop];
  }
  [self render];
}

- (void)stop {
  [self.timer invalidate];
  self.timer = nil;
  self.play.title = @"Play";
}

- (void)leavePreview {
  [self stop];
  self.overlay = nil;
  [self.panel orderOut:nil];
}

- (void)playTutorial:(id)sender {
  [self.panel close];
}

- (void)windowWillClose:(NSNotification*)notification {
  [self stop];
  self.overlay = nil;
  if (self.onPlayTutorial) self.onPlayTutorial();
}
@end
