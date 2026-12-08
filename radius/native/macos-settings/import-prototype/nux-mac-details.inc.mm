static NSPasteboardType const RadiusMacDetailsTabType = @"com.radius.prototype.tab";

@interface RadiusMacDetailsDropZone : FlippedView
@property(nonatomic, weak) NSView* tabSource;
@property(nonatomic, copy) void (^onDrop)(void);
@property(nonatomic) BOOL targeted;
@end

@implementation RadiusMacDetailsDropZone
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (!self) return nil;
  [self registerForDraggedTypes:@[ RadiusMacDetailsTabType ]];
  return self;
}
- (void)drawRect:(NSRect)dirty {
  NSBezierPath* outline = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 1, 1) xRadius:9 yRadius:9];
  if (self.targeted) {
    [[NSColor.controlAccentColor colorWithAlphaComponent:0.12] setFill];
    [outline fill];
  }
  if (!self.targeted) {
    const CGFloat dash[] = {4, 3};
    [outline setLineDash:dash count:2 phase:0];
  }
  [(self.targeted ? NSColor.controlAccentColor : NSColor.separatorColor) setStroke];
  [outline stroke];
}
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)session {
  self.targeted = session.draggingSource == self.tabSource;
  self.needsDisplay = YES;
  return self.targeted ? NSDragOperationMove : NSDragOperationNone;
}
- (void)draggingExited:(id<NSDraggingInfo>)session {
  self.targeted = NO;
  self.needsDisplay = YES;
}
- (BOOL)performDragOperation:(id<NSDraggingInfo>)session {
  if (session.draggingSource != self.tabSource) return NO;
  self.targeted = NO;
  self.needsDisplay = YES;
  if (self.onDrop) self.onDrop();
  return YES;
}
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance];
  self.needsDisplay = YES;
}
@end

@interface RadiusMacDetailsTab : RadiusSettingsActionButton <NSDraggingSource>
@end
@implementation RadiusMacDetailsTab
- (NSDragOperation)draggingSession:(NSDraggingSession*)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
  return context == NSDraggingContextWithinApplication ? NSDragOperationMove : NSDragOperationNone;
}
- (void)lift:(NSPanGestureRecognizer*)recognizer {
  if (recognizer.state != NSGestureRecognizerStateBegan) return;
  NSEvent* event = NSApp.currentEvent;
  if (!event || event.window != self.window) return;

  NSPasteboardItem* item = [NSPasteboardItem new];
  [item setString:self.title forType:RadiusMacDetailsTabType];
  NSDraggingItem* drag = [[NSDraggingItem alloc] initWithPasteboardWriter:item];
  NSString* title = self.title;
  NSImage* thumbnail = [NSImage imageWithSize:NSMakeSize(182, 58)
                                      flipped:YES
                               drawingHandler:^BOOL(NSRect rect) {
                                 [NSGraphicsContext saveGraphicsState];
                                 NSShadow* shadow = [NSShadow new];
                                 shadow.shadowColor = [NSColor.blackColor colorWithAlphaComponent:0.24];
                                 shadow.shadowBlurRadius = 10;
                                 shadow.shadowOffset = NSMakeSize(0, -4);
                                 [shadow set];
                                 NSRect card = NSInsetRect(rect, 10, 12);
                                 NSBezierPath* face = [NSBezierPath bezierPathWithRoundedRect:card xRadius:9 yRadius:9];
                                 [NSColor.controlBackgroundColor setFill];
                                 [face fill];
                                 [NSGraphicsContext restoreGraphicsState];
                                 [NSColor.separatorColor setStroke];
                                 [face stroke];
                                 NSDictionary* attributes = @{NSFontAttributeName : [NSFont systemFontOfSize:13 weight:NSFontWeightMedium],
                                   NSForegroundColorAttributeName : NSColor.labelColor};
                                 NSSize size = [title sizeWithAttributes:attributes];
                                 [title drawAtPoint:NSMakePoint(NSMidX(card) - size.width / 2, NSMidY(card) - size.height / 2) withAttributes:attributes];
                                 return YES;
                               }];
  thumbnail.cacheMode = NSImageCacheNever;
  NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
  [drag setDraggingFrame:NSMakeRect(point.x - thumbnail.size.width / 2, point.y - thumbnail.size.height / 2,
                           thumbnail.size.width, thumbnail.size.height)
                contents:thumbnail];
  NSDraggingSession* session = [self beginDraggingSessionWithItems:@[ drag ] event:event source:self];
  session.animatesToStartingPositionsOnCancelOrFail = YES;
}
@end

typedef NS_ENUM(NSInteger, RadiusMacDetailsScene) {
  RadiusMacDetailsCommands,
  RadiusMacDetailsProjects,
  RadiusMacDetailsSpaces,
  RadiusMacDetailsDrag,
};

@interface RadiusMacDetailsPanel : NSWindow
@property(nonatomic, copy) BOOL (^openInSplit)(void);
@end
@implementation RadiusMacDetailsPanel
- (BOOL)performKeyEquivalent:(NSEvent*)event {
  NSEventModifierFlags mask = NSEventModifierFlagCommand | NSEventModifierFlagOption |
                              NSEventModifierFlagControl | NSEventModifierFlagShift;
  if ((event.keyCode == 36 || event.keyCode == 76) && (event.modifierFlags & mask) == NSEventModifierFlagCommand &&
      self.openInSplit && self.openInSplit()) return YES;
  return [super performKeyEquivalent:event];
}
@end

@interface RadiusMacDetailsWindow : NSObject <NSWindowDelegate>
@property(nonatomic, strong) RadiusMacDetailsPanel* window;
@property(nonatomic, strong) FlippedView* root;
@property(nonatomic, strong) RadiusSettingsNuxBrowserDemo* browser;
@property(nonatomic, strong) NSSegmentedControl* scenes;
@property(nonatomic, strong) NSStackView* actions;
@property(nonatomic, strong) RadiusNuxKeycapStrip* keys;
@property(nonatomic, strong) RadiusNuxKeycapCaption* commandCaption;
@property(nonatomic, strong) FlippedView* dragStage;
@property(nonatomic, strong) NSVisualEffectView* dragSidebar;
@property(nonatomic, strong) RadiusMacDetailsTab* tab;
@property(nonatomic, strong) RadiusMacDetailsDropZone* dropZone;
@property(nonatomic, strong) NSSlider* spaceSlider;
@property(nonatomic, strong) NSTimer* timer;
@property(nonatomic) NSInteger commandRevision;
@property(nonatomic) NSInteger projectStep;
@property(nonatomic) CFTimeInterval swipeStarted;
- (void)show;
@end

@implementation RadiusMacDetailsWindow
- (instancetype)init {
  self = [super init];
  if (!self) return nil;
  NSRect screen = NSScreen.mainScreen.visibleFrame;
  NSRect frame = NSMakeRect(0, 0, MIN(1000, NSWidth(screen) - 48), MIN(650, NSHeight(screen) - 56));
  _window = [[RadiusMacDetailsPanel alloc] initWithContentRect:frame
                                                     styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
                                                       backing:NSBackingStoreBuffered
                                                         defer:NO];
  _window.releasedWhenClosed = NO;
  _window.delegate = self;
  _window.title = @"Radius Mac Details";
  _window.minSize = NSMakeSize(740, 470);
  _root = [[FlippedView alloc] initWithFrame:NSMakeRect(0, 0, NSWidth(frame), NSHeight(frame))];
  _window.contentView = _root;

  _scenes = [NSSegmentedControl segmentedControlWithLabels:@[ @"Command Palette", @"Project Folder", @"Space Gesture", @"Tab Drag" ]
                                              trackingMode:NSSegmentSwitchTrackingSelectOne
                                                    target:self
                                                    action:@selector(changeScene:)];
  _scenes.selectedSegment = RadiusMacDetailsCommands;
  _scenes.accessibilityLabel = @"Mac details preview";
  [_scenes sizeToFit];
  [_root addSubview:_scenes];

  _browser = [[RadiusSettingsNuxBrowserDemo alloc] initWithFrame:NSZeroRect];
  [_root addSubview:_browser];
  _keys = [[RadiusNuxKeycapStrip alloc] initWithFrame:NSZeroRect];
  _keys.hidesCaption = YES;
  _keys.keycapDesign = RadiusNuxKeycapDesignDark;
  [_root addSubview:_keys];
  _commandCaption = [[RadiusNuxKeycapCaption alloc] initWithFrame:NSZeroRect];
  [_root addSubview:_commandCaption];

  _actions = [NSStackView stackViewWithViews:@[]];
  _actions.orientation = NSUserInterfaceLayoutOrientationHorizontal;
  _actions.alignment = NSLayoutAttributeCenterY;
  _actions.spacing = 8;
  [_root addSubview:_actions];

  _dragStage = [[FlippedView alloc] initWithFrame:NSZeroRect];
  _dragStage.wantsLayer = YES;
  _dragStage.layer.cornerRadius = 12;
  _dragStage.layer.masksToBounds = YES;
  [_root addSubview:_dragStage];
  NSBox* documentBackground = [[NSBox alloc] initWithFrame:_dragStage.bounds];
  documentBackground.boxType = NSBoxCustom;
  documentBackground.borderWidth = 0;
  documentBackground.fillColor = NSColor.textBackgroundColor;
  documentBackground.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [_dragStage addSubview:documentBackground];

  _dragSidebar = [[NSVisualEffectView alloc] initWithFrame:NSZeroRect];
  _dragSidebar.material = NSVisualEffectMaterialSidebar;
  _dragSidebar.blendingMode = NSVisualEffectBlendingModeWithinWindow;
  [_dragStage addSubview:_dragSidebar];

  NSTextField* tabs = [NSTextField labelWithString:@"Tabs"];
  tabs.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
  tabs.textColor = NSColor.secondaryLabelColor;
  tabs.frame = NSMakeRect(20, 19, 160, 20);
  [_dragStage addSubview:tabs];
  _dropZone = [[RadiusMacDetailsDropZone alloc] initWithFrame:NSMakeRect(14, 98, 210, 78)];
  NSTextField* group = [NSTextField labelWithString:@"Launch plan"];
  group.frame = NSMakeRect(10, 8, 184, 18);
  group.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
  [_dropZone addSubview:group];
  [_dragStage addSubview:_dropZone];
  NSTextField* doc = [NSTextField labelWithString:@"Product brief"];
  doc.font = RadiusNuxDisplayFont(28, NSFontWeightMedium);
  doc.frame = NSMakeRect(252, 66, 300, 40);
  [_dragStage addSubview:doc];

  _tab = [RadiusMacDetailsTab buttonWithTitle:@"Product brief" target:self action:@selector(moveTab:)];
  _tab.image = [NSImage imageWithSystemSymbolName:@"doc.text" accessibilityDescription:nil];
  _tab.accessibilityLabel = @"Move Product brief to Launch plan";
  _tab.frame = NSMakeRect(16, 46, 196, 33);
  [_dragStage addSubview:_tab];
  NSPanGestureRecognizer* lift = [[NSPanGestureRecognizer alloc] initWithTarget:_tab action:@selector(lift:)];
  lift.delaysPrimaryMouseButtonEvents = YES;
  [_tab addGestureRecognizer:lift];
  _dropZone.tabSource = _tab;
  __weak RadiusMacDetailsWindow* weakSelf = self;
  _dropZone.onDrop = ^{ [weakSelf setTabGrouped:YES]; };
  _window.openInSplit = ^BOOL {
    RadiusMacDetailsWindow* owner = weakSelf;
    if (!owner || owner.scenes.selectedSegment != RadiusMacDetailsCommands) return NO;
    [owner runCommand:2];
    return YES;
  };

  [_window center];
  [self layout];
  return self;
}

- (void)show {
  [self.window makeKeyAndOrderFront:nil];
  if (!self.actions.arrangedSubviews.count) [self changeScene:self.scenes];
}
- (void)windowDidResize:(NSNotification*)note {
  [self layout];
}
- (void)windowWillClose:(NSNotification*)note {
  [self.timer invalidate];
  self.timer = nil;
  self.commandRevision++;
}
- (void)layout {
  CGFloat width = NSWidth(self.root.bounds), height = NSHeight(self.root.bounds);
  NSSize segments = self.scenes.fittingSize;
  self.scenes.frame = NSMakeRect((width - segments.width) / 2, 13, segments.width, segments.height);
  NSRect stage = NSMakeRect(18, 52, width - 36, height - 114);
  self.browser.frame = stage;
  self.dragStage.frame = stage;
  self.dragSidebar.frame = NSMakeRect(0, 0, 236, NSHeight(stage));
  CGFloat cueTop = [self.browser terminalCueTopInView:self.root];
  self.keys.frame = NSMakeRect(NSMidX(stage) - 160, cueTop + 27, 320, 54);
  self.commandCaption.frame = NSMakeRect(NSMidX(stage) - 160, cueTop, 320, 24);
  NSSize controls = self.actions.fittingSize;
  self.actions.frame = NSMakeRect((width - controls.width) / 2, height - 46, controls.width, 36);
}
- (NSButton*)button:(NSString*)title action:(SEL)action tag:(NSInteger)tag {
  NSButton* button = [NSButton buttonWithTitle:title target:self action:action];
  button.bezelStyle = NSBezelStyleRounded;
  button.tag = tag;
  return button;
}
- (void)showActions:(NSArray<NSView*>*)views {
  for (NSView* view in self.actions.arrangedSubviews) {
    [self.actions removeArrangedSubview:view];
    [view removeFromSuperview];
  }
  for (NSView* view in views) [self.actions addArrangedSubview:view];
  [self layout];
}
- (void)showCommandCue:(NSInteger)action pressed:(BOOL)pressed {
  NSArray* shortcuts = @[ @[ @"↵" ], @[ @"↵" ], @[ @"⌘", @"↵" ], @[ @"⌘", @"J" ] ];
  NSArray* titles = @[ @"", RadiusNuxOpenInGroupTag, RadiusNuxOpenInSplitTag, RadiusNuxSplitBelowTag ];
  NSString* caption = titles[action];
  [self.commandCaption showText:caption];
  [self.keys showCue:@{@"shortcuts" : @[ shortcuts[action] ], @"caption" : caption, @"pressAmount" : @(pressed ? 1 : 0)}];
}
- (void)changeScene:(NSSegmentedControl*)sender {
  [self.timer invalidate];
  self.timer = nil;
  self.commandRevision++;
  RadiusMacDetailsScene scene = (RadiusMacDetailsScene)sender.selectedSegment;
  self.browser.hidden = scene == RadiusMacDetailsDrag;
  self.dragStage.hidden = scene != RadiusMacDetailsDrag;
  self.keys.hidden = scene != RadiusMacDetailsCommands;
  [self.commandCaption showText:@""];
  switch (scene) {
  case RadiusMacDetailsCommands: {
    NSButton* open = [self button:@"Open in group" action:@selector(command:) tag:1];
    open.keyEquivalent = @"\r";
    NSButton* split = [self button:@"Open in split" action:@selector(command:) tag:2];
    split.toolTip = @"Command-Return";
    NSButton* below = [self button:@"Split below" action:@selector(command:) tag:3];
    below.keyEquivalent = @"j";
    below.keyEquivalentModifierMask = NSEventModifierFlagCommand;
    [self showActions:@[ [self button:@"Show palette" action:@selector(command:) tag:0], open, split, below ]];
    [self showCommand:0];
    break;
  }
  case RadiusMacDetailsProjects:
    self.projectStep = 0;
    [self updateProject];
    break;
  case RadiusMacDetailsSpaces: {
    double start = 1.3, end = RadiusNuxSpaceGestureEnd;
    self.spaceSlider = [NSSlider sliderWithValue:start minValue:start maxValue:end target:self action:@selector(scrubSpace:)];
    self.spaceSlider.continuous = YES;
    self.spaceSlider.accessibilityLabel = @"Space swipe position";
    [self.spaceSlider.widthAnchor constraintEqualToConstant:224].active = YES;
    [self showActions:@[ [self button:@"Play swipe" action:@selector(playSwipe:) tag:0], self.spaceSlider ]];
    [self showSpace:start];
    break;
  }
  case RadiusMacDetailsDrag:
    [self showActions:@[ [self button:@"Move tab" action:@selector(moveTab:) tag:0] ]];
    break;
  }
}
- (void)showCommand:(NSInteger)action {
  switch (action) {
  case 0:
    [self.browser applyPlaybackFrame:RadiusNuxTutorialFrame(8, 0, NO)];
    break;
  case 1:
    [self.browser applyPlaybackFrame:RadiusNuxTutorialFrame(8, RadiusNuxGroupTerminalOpenTime, NO)];
    break;
  case 2:
    [self.browser applyPlaybackFrame:RadiusNuxTutorialFrame(10, RadiusNuxTutorialHold(10), NO)];
    break;
  case 3:
    [self.browser applyPlaybackFrame:RadiusNuxTutorialFrame(11, RadiusNuxTutorialHold(11), NO)];
    break;
  }
  [self showCommandCue:action pressed:NO];
  [self layout];
}
- (void)command:(NSButton*)sender {
  [self runCommand:sender.tag];
}
- (void)runCommand:(NSInteger)action {
  NSInteger revision = ++self.commandRevision;
  if (!action || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    [self showCommand:action];
    return;
  }
  [self showCommandCue:action pressed:YES];
  [self layout];
  __weak RadiusMacDetailsWindow* weakSelf = self;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, RadiusInteractionDuration * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    RadiusMacDetailsWindow* owner = weakSelf;
    if (owner.commandRevision == revision) [owner showCommand:action];
  });
}
- (void)updateProject {
  switch (self.projectStep) {
  case 0:
    [self.browser applyPlaybackFrame:RadiusNuxCommandPaletteIntroFrame(0, NO)];
    break;
  case 1:
    [self.browser applyPlaybackFrame:RadiusNuxTutorialFrame(2, RadiusNuxTutorialHold(2), NO)];
    break;
  case 2:
    [self.browser applyPlaybackFrame:RadiusNuxTutorialFrame(4, 1, NO)];
    break;
  }
  NSArray* titles = @[ @"Add a project", @"Open folder", @"Start over" ];
  [self showActions:@[ [self button:titles[self.projectStep] action:@selector(nextProject:) tag:0] ]];
}
- (void)nextProject:(NSButton*)sender {
  if (self.projectStep != 1 || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    self.projectStep = (self.projectStep + 1) % 3;
    [self updateProject];
    return;
  }
  if (self.timer) return;
  sender.enabled = NO;
  CFTimeInterval start = CACurrentMediaTime();
  __weak RadiusMacDetailsWindow* weakSelf = self;
  self.timer = [NSTimer timerWithTimeInterval:1.0 / 60
                                      repeats:YES
                                        block:^(NSTimer* timer) {
                                          RadiusMacDetailsWindow* owner = weakSelf;
                                          if (!owner) {
                                            [timer invalidate];
                                            return;
                                          }
                                          double time = (CACurrentMediaTime() - start) * RadiusNuxClockScale;
                                          if (time >= RadiusNuxProjectFolderOpenTime) {
                                            [timer invalidate];
                                            owner.timer = nil;
                                            owner.projectStep = 2;
                                            [owner updateProject];
                                            return;
                                          }
                                          [owner.browser applyPlaybackFrame:RadiusNuxTutorialFrame(3, time, NO)];
                                        }];
  [[NSRunLoop mainRunLoop] addTimer:self.timer forMode:NSRunLoopCommonModes];
}
- (void)showSpace:(double)position {
  self.spaceSlider.doubleValue = position;
  [self.browser applyPlaybackFrame:RadiusNuxTutorialFrame(12, position, NO)];
}
- (void)scrubSpace:(NSSlider*)sender {
  [self.timer invalidate];
  self.timer = nil;
  [self showSpace:sender.doubleValue];
}
- (void)playSwipe:(id)sender {
  [self.timer invalidate];
  self.timer = nil;
  if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    [self showSpace:self.spaceSlider.maxValue];
    return;
  }
  self.swipeStarted = CACurrentMediaTime();
  [self showSpace:self.spaceSlider.minValue];
  __weak RadiusMacDetailsWindow* weakSelf = self;
  self.timer = [NSTimer timerWithTimeInterval:1.0 / 60
                                      repeats:YES
                                        block:^(NSTimer* timer) {
                                          RadiusMacDetailsWindow* owner = weakSelf;
                                          if (!owner) {
                                            [timer invalidate];
                                            return;
                                          }
                                          double position = MIN(owner.spaceSlider.maxValue, owner.spaceSlider.minValue + CACurrentMediaTime() - owner.swipeStarted);
                                          [owner showSpace:position];
                                          if (position >= owner.spaceSlider.maxValue) {
                                            [timer invalidate];
                                            owner.timer = nil;
                                          }
                                        }];
  [[NSRunLoop mainRunLoop] addTimer:self.timer forMode:NSRunLoopCommonModes];
}
- (void)setTabGrouped:(BOOL)grouped {
  NSView* container = grouped ? self.dropZone : self.dragStage;
  if (self.tab.superview != container) {
    [self.tab removeFromSuperview];
    [container addSubview:self.tab];
  }
  self.tab.frame = grouped ? NSMakeRect(7, 31, 196, 33) : NSMakeRect(16, 46, 196, 33);
  self.tab.accessibilityLabel = grouped ? @"Move Product brief back to Tabs" : @"Move Product brief to Launch plan";
}
- (void)moveTab:(id)sender {
  [self setTabGrouped:self.tab.superview != self.dropZone];
}
@end
