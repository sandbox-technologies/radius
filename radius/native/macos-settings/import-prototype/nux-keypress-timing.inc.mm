// This inspector shares the tutorial's cue clock, easing and native keycap view.
struct RadiusNuxTimingDial {
  NSString* __unsafe_unretained label;
  NSTimeInterval RadiusNuxKeyTiming::* value;
  double minimum;
  double maximum;
};

static const RadiusNuxTimingDial RadiusNuxTimingDials[] = {
  {@"Show before action", &RadiusNuxKeyTiming::lead, 0, 1400},
  {@"Press before action", &RadiusNuxKeyTiming::anticipation, 0, 800},
  {@"Press and release", &RadiusNuxKeyTiming::duration, 80, 1100},
  {@"Glow duration", &RadiusNuxKeyTiming::glow, 0, 300},
  {@"Hold after release", &RadiusNuxKeyTiming::linger, 0, 400},
};
static constexpr double RadiusNuxScrubLimit = 1800;
static double RadiusNuxMilliseconds(NSTimeInterval time) { return time * 1000 / RadiusNuxClockScale; }
static NSTimeInterval RadiusNuxTime(double milliseconds) { return milliseconds * RadiusNuxClockScale / 1000; }

@interface RadiusNuxToolPanel : NSPanel
@property(nonatomic, weak) RadiusNuxWindowController* tutorial;
@end
@implementation RadiusNuxToolPanel
- (BOOL)performKeyEquivalent:(NSEvent*)event {
  return [self.tutorial handleNuxPrototypingKeyEquivalent:event] || [super performKeyEquivalent:event];
}
@end

@interface RadiusNuxTimingInspector : NSObject <NSWindowDelegate>
@property(nonatomic, weak) RadiusNuxWindowController* tutorial;
@property(nonatomic, strong) NSPanel* panel;
@property(nonatomic, strong) NSPopUpButton* shortcuts;
@property(nonatomic, strong) RadiusNuxKeycapStrip* keys;
@property(nonatomic, strong) NSTextField* phase;
@property(nonatomic, strong) NSTextField* readout;
@property(nonatomic, strong) NSSlider* playhead;
@property(nonatomic, strong) NSButton* play;
@property(nonatomic, strong) NSButton* loop;
@property(nonatomic, copy) NSArray<NSSlider*>* dials;
@property(nonatomic, copy) NSArray<NSTextField*>* values;
@property(nonatomic, strong) NSTimer* timer;
@property(nonatomic) CFTimeInterval lastTick;
@property(nonatomic) double milliseconds;
- (instancetype)initWithTutorial:(RadiusNuxWindowController*)tutorial;
- (void)show;
@end

static NSTextField* RadiusNuxTimingLabel(NSString* value, NSRect frame, BOOL small) {
  NSTextField* label = [NSTextField labelWithString:value];
  label.frame = frame;
  label.font = [NSFont systemFontOfSize:small ? 11 : 13];
  if (small) label.textColor = NSColor.secondaryLabelColor;
  return label;
}

@implementation RadiusNuxTimingInspector
- (instancetype)initWithTutorial:(RadiusNuxWindowController*)tutorial {
  self = [super init];
  if (!self) return nil;
  _tutorial = tutorial;
  RadiusNuxToolPanel* panel = [[RadiusNuxToolPanel alloc] initWithContentRect:NSMakeRect(0, 0, 422, 528)
                                                                    styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskUtilityWindow
                                                                      backing:NSBackingStoreBuffered
                                                                        defer:NO];
  panel.tutorial = tutorial;
  _panel = panel;
  _panel.title = @"Keypress Timing";
  _panel.floatingPanel = YES;
  _panel.hidesOnDeactivate = !tutorial.nuxTutorialStandalonePreview;
  _panel.releasedWhenClosed = NO;
  _panel.delegate = self;
  FlippedView* content = [[FlippedView alloc] initWithFrame:_panel.contentView.bounds];
  _panel.contentView = content;
  [content addSubview:RadiusNuxTimingLabel(@"Shortcut", NSMakeRect(20, 20, 100, 18), NO)];
  _shortcuts = [[NSPopUpButton alloc] initWithFrame:NSMakeRect(130, 14, 272, 26) pullsDown:NO];
  NSArray* samples = @[
    @[ @"⌘L   Command palette", @[ @"⌘", @"L" ], @"Command palette opens" ],
    @[ @"Tab ⇥   Find an action", @[ @"⇥" ], @"Actions appear" ],
    @[ @"⌘⇧E   Chat with this page", @[ @"⌘", @"⇧", @"E" ], @"Chat opens" ],
    @[ @"Return ↵   New Terminal in Group", @[ @"↵" ], @"Terminal opens in the tab group" ],
    @[ @"⌘J   Terminal below", @[ @"⌘", @"J" ], @"Terminal opens below" ],
    @[ @"⌥⌘→   Switch space", @[ @"⌥", @"⌘", @"→" ], @"Space switches" ],
  ];
  for (NSArray* sample in samples) {
    [_shortcuts addItemWithTitle:sample[0]];
    _shortcuts.lastItem.representedObject = sample;
  }
  _shortcuts.accessibilityLabel = @"Preview shortcut";
  _shortcuts.target = self;
  _shortcuts.action = @selector(replay:);
  [content addSubview:_shortcuts];

  NSBox* preview = [[NSBox alloc] initWithFrame:NSMakeRect(20, 55, 382, 110)];
  preview.titlePosition = NSNoTitle;
  preview.boxType = NSBoxCustom;
  preview.cornerRadius = 12;
  preview.borderColor = NSColor.separatorColor;
  preview.fillColor = NSColor.controlBackgroundColor;
  FlippedView* canvas = [[FlippedView alloc] initWithFrame:preview.contentView.bounds];
  preview.contentView = canvas;
  _keys = [[RadiusNuxKeycapStrip alloc] initWithFrame:NSMakeRect(0, 10, 382, 72)];
  _keys.hidesCaption = YES;
  [canvas addSubview:_keys];
  _phase = RadiusNuxTimingLabel(@"", NSMakeRect(12, 80, 358, 17), YES);
  _phase.alignment = NSTextAlignmentCenter;
  [canvas addSubview:_phase];
  [content addSubview:preview];

  [content addSubview:RadiusNuxTimingLabel(@"Timeline", NSMakeRect(20, 181, 100, 18), NO)];
  _readout = RadiusNuxTimingLabel(@"", NSMakeRect(302, 181, 100, 18), NO);
  _readout.font = [NSFont monospacedDigitSystemFontOfSize:13 weight:NSFontWeightMedium];
  _readout.alignment = NSTextAlignmentRight;
  [content addSubview:_readout];
  _playhead = [NSSlider sliderWithValue:0 minValue:-RadiusNuxScrubLimit maxValue:RadiusNuxScrubLimit target:self action:@selector(scrub:)];
  _playhead.frame = NSMakeRect(19, 202, 384, 22);
  _playhead.continuous = YES;
  _playhead.numberOfTickMarks = 3;
  _playhead.accessibilityLabel = @"Timeline in milliseconds, zero is the browser action";
  [content addSubview:_playhead];
  _panel.initialFirstResponder = _playhead;
  NSTextField* action = RadiusNuxTimingLabel(@"Action · 0 ms", NSMakeRect(151, 226, 120, 17), YES);
  action.alignment = NSTextAlignmentCenter;
  [content addSubview:action];

  _play = [NSButton buttonWithTitle:@"Play" target:self action:@selector(togglePlayback:)];
  _play.frame = NSMakeRect(20, 253, 86, 28);
  [content addSubview:_play];
  NSButton* replay = [NSButton buttonWithTitle:@"Replay" target:self action:@selector(replay:)];
  replay.frame = NSMakeRect(110, 253, 76, 28);
  [content addSubview:replay];
  _loop = [NSButton checkboxWithTitle:@"Loop" target:nil action:nil];
  _loop.frame = NSMakeRect(197, 253, 64, 28);
  _loop.state = NSControlStateValueOn;
  [content addSubview:_loop];
  NSButton* reset = [NSButton buttonWithTitle:@"Reset" target:self action:@selector(reset:)];
  reset.frame = NSMakeRect(324, 253, 78, 28);
  reset.toolTip = @"Restore Radius’s default keypress timings";
  [content addSubview:reset];
  NSBox* rule = [[NSBox alloc] initWithFrame:NSMakeRect(20, 294, 382, 1)];
  rule.boxType = NSBoxSeparator;
  [content addSubview:rule];

  NSMutableArray* dials = [NSMutableArray array];
  NSMutableArray* values = [NSMutableArray array];
  for (NSUInteger index = 0; index < std::size(RadiusNuxTimingDials); index++) {
    const auto& dial = RadiusNuxTimingDials[index];
    CGFloat y = 309 + index * 34;
    [content addSubview:RadiusNuxTimingLabel(dial.label, NSMakeRect(20, y + 4, 145, 18), NO)];
    NSSlider* slider = [NSSlider sliderWithValue:0 minValue:dial.minimum maxValue:dial.maximum target:self action:@selector(adjust:)];
    slider.frame = NSMakeRect(168, y, 156, 23);
    slider.continuous = YES;
    slider.tag = index;
    slider.accessibilityLabel = dial.label;
    [content addSubview:slider];
    [dials addObject:slider];
    NSTextField* value = [[NSTextField alloc] initWithFrame:NSMakeRect(334, y, 45, 23)];
    value.font = [NSFont monospacedDigitSystemFontOfSize:12 weight:NSFontWeightRegular];
    value.alignment = NSTextAlignmentRight;
    value.tag = index;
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
  [content addSubview:RadiusNuxTimingLabel(@"⌘R replays the full tutorial with these timings.", NSMakeRect(20, 493, 382, 18), YES)];
  [self syncDials];
  return self;
}

- (void)show {
  if (!self.panel.visible) {
    NSRect tour = self.tutorial.panel.frame;
    NSRect screen = (self.tutorial.panel.screen ?: NSScreen.mainScreen).visibleFrame;
    CGFloat width = NSWidth(self.panel.frame), height = NSHeight(self.panel.frame);
    CGFloat pairWidth = NSWidth(tour) + 12 + width;
    if (self.tutorial.nuxTutorialStandalonePreview &&
        NSMaxX(tour) + 12 + width > NSMaxX(screen) - 12 && pairWidth + 24 <= NSWidth(screen)) {
      tour.origin.x = floor(NSMidX(screen) - pairWidth / 2);
      [self.tutorial.panel setFrameOrigin:tour.origin];
    }
    CGFloat x = MIN(NSMaxX(tour) + 12, NSMaxX(screen) - width - 12);
    CGFloat y = MAX(NSMinY(screen) + 12, NSMaxY(tour) - height);
    [self.panel setFrameOrigin:NSMakePoint(x, y)];
    [self replay:nil];
  }
  [self.panel makeKeyAndOrderFront:nil];
}

- (void)syncDials {
  RadiusNuxKeyTiming timing = self.tutorial.nuxTutorialKeyTiming;
  for (NSUInteger index = 0; index < self.dials.count; index++) {
    const auto& dial = RadiusNuxTimingDials[index];
    double milliseconds = round(RadiusNuxMilliseconds(timing.*(dial.value)));
    self.dials[index].doubleValue = milliseconds;
    self.values[index].doubleValue = milliseconds;
  }
}

- (void)adjust:(NSControl*)sender {
  const auto& dial = RadiusNuxTimingDials[sender.tag];
  RadiusNuxKeyTiming timing = self.tutorial.nuxTutorialKeyTiming;
  double milliseconds = MIN(dial.maximum, MAX(dial.minimum, round(sender.doubleValue)));
  timing.*(dial.value) = RadiusNuxTime(milliseconds);
  timing.anticipation = MIN(timing.anticipation, MIN(timing.lead, timing.duration));
  self.tutorial.nuxTutorialKeyTiming = timing;
  [self syncDials];
  [self render];
}

- (void)reset:(id)sender {
  self.tutorial.nuxTutorialKeyTiming = RadiusNuxDefaultKeyTiming;
  [self syncDials];
  [self replay:nil];
}

- (void)render {
  NSArray* sample = self.shortcuts.selectedItem.representedObject;
  NSString* result = sample[2];
  RadiusNuxKeyTiming timing = self.tutorial.nuxTutorialKeyTiming;
  NSTimeInterval time = RadiusNuxTime(self.milliseconds);
  BOOL reduced = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  [self.keys showCue:@{
    @"shortcuts" : timing.contains(time, 0) ? @[ sample[1] ] : @[],
    @"caption" : result,
    @"pressed" : @(RadiusNuxKeyIsPressed(time, 0, reduced, timing)),
    @"pressAmount" : @(RadiusNuxKeyPressAmount(time, 0, reduced, timing)),
    @"keyGlow" : @(RadiusNuxKeyGlowProgress(time, 0, reduced, timing)),
  }];
  self.playhead.doubleValue = self.milliseconds;
  NSInteger milliseconds = (NSInteger)round(self.milliseconds);
  self.readout.stringValue = [NSString stringWithFormat:@"%+ld ms", (long)milliseconds];
  self.phase.stringValue = time < 0 ? @"Before action" : result;
}

- (double)replayStart {
  return -RadiusNuxMilliseconds(self.tutorial.nuxTutorialKeyTiming.lead) - 180;
}

- (double)replayEnd {
  return RadiusNuxMilliseconds(self.tutorial.nuxTutorialKeyTiming.afterAction()) + 220;
}

- (void)replay:(id)sender {
  self.milliseconds = self.replayStart;
  [self render];
  [self start];
}

- (void)scrub:(NSSlider*)sender {
  [self stop];
  self.milliseconds = round(sender.doubleValue);
  [self render];
}

- (void)togglePlayback:(id)sender {
  if (self.timer) [self stop];
  else [self start];
}

- (void)start {
  self.lastTick = CACurrentMediaTime();
  if (self.timer) return;
  if (self.milliseconds >= self.replayEnd) {
    self.milliseconds = self.replayStart;
    [self render];
  }
  self.play.title = @"Pause";
  __weak RadiusNuxTimingInspector* weakSelf = self;
  self.timer = [NSTimer timerWithTimeInterval:1.0 / 60.0
                                      repeats:YES
                                        block:^(NSTimer* timer) {
                                          RadiusNuxTimingInspector* inspector = weakSelf;
                                          if (inspector) [inspector tick];
                                          else [timer invalidate];
                                        }];
  [NSRunLoop.mainRunLoop addTimer:self.timer forMode:NSRunLoopCommonModes];
}

- (void)tick {
  CFTimeInterval now = CACurrentMediaTime();
  double elapsed = MIN(0.05, now - self.lastTick);
  self.lastTick = now;
  if (!NSApp.active || !self.panel.visible) return;
  self.milliseconds += elapsed * 1000;
  double end = self.replayEnd;
  if (self.milliseconds >= end) {
    if (self.loop.state == NSControlStateValueOn) self.milliseconds = self.replayStart;
    else {
      self.milliseconds = end;
      [self stop];
    }
  }
  [self render];
}

- (void)stop {
  [self.timer invalidate];
  self.timer = nil;
  self.play.title = @"Play";
}

- (void)windowWillClose:(NSNotification*)notification {
  [self stop];
}
@end
