@interface RadiusNuxKeycapInspector : NSObject
@property(nonatomic, weak) RadiusNuxWindowController* tutorial;
@property(nonatomic, strong) NSPanel* panel;
@property(nonatomic, copy) NSArray<NSButton*>* choices;
@property(nonatomic, copy) NSArray<RadiusNuxKeycapStrip*>* commandPreviews;
@property(nonatomic, copy) NSArray<RadiusNuxKeycapStrip*>* tabPreviews;
- (instancetype)initWithTutorial:(RadiusNuxWindowController*)tutorial;
- (void)show;
@end

@implementation RadiusNuxKeycapInspector
- (instancetype)initWithTutorial:(RadiusNuxWindowController*)tutorial {
  self = [super init];
  if (!self) return nil;
  _tutorial = tutorial;
  RadiusNuxToolPanel* panel = [[RadiusNuxToolPanel alloc] initWithContentRect:NSMakeRect(0, 0, 390, 300)
                                                                    styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskUtilityWindow
                                                                      backing:NSBackingStoreBuffered
                                                                        defer:NO];
  panel.tutorial = tutorial;
  panel.title = @"Keycap Design";
  panel.floatingPanel = YES;
  panel.hidesOnDeactivate = !tutorial.nuxTutorialStandalonePreview;
  panel.releasedWhenClosed = NO;
  _panel = panel;

  FlippedView* content = [[FlippedView alloc] initWithFrame:panel.contentView.bounds];
  panel.contentView = content;
  NSMutableArray<NSButton*>* choices = [NSMutableArray array];
  NSMutableArray<RadiusNuxKeycapStrip*>* commands = [NSMutableArray array];
  NSMutableArray<RadiusNuxKeycapStrip*>* tabs = [NSMutableArray array];
  NSArray<NSString*>* titles = @[ @"Classic", @"Outline", @"Frosted", @"Dark" ];
  for (NSInteger index = 0; index < (NSInteger)titles.count; index++) {
    CGFloat y = 12 + 59 * index;
    NSButton* choice = [NSButton radioButtonWithTitle:titles[index] target:self action:@selector(selectDesign:)];
    choice.frame = NSMakeRect(20, y + 14, 105, 24);
    choice.tag = RadiusNuxKeycapDesignClassic + index;
    [content addSubview:choice];
    [choices addObject:choice];

    RadiusNuxKeycapStrip* command = [[RadiusNuxKeycapStrip alloc] initWithFrame:NSMakeRect(130, y, 128, 54)];
    RadiusNuxKeycapStrip* tab = [[RadiusNuxKeycapStrip alloc] initWithFrame:NSMakeRect(266, y, 103, 54)];
    for (RadiusNuxKeycapStrip* preview in @[ command, tab ]) {
      preview.keycapDesign = (RadiusNuxKeycapDesign)choice.tag;
      preview.hidesCaption = YES;
      [content addSubview:preview];
    }
    [commands addObject:command];
    [tabs addObject:tab];
  }
  _choices = [choices copy];
  _commandPreviews = [commands copy];
  _tabPreviews = [tabs copy];

  NSButton* pressed = [NSButton checkboxWithTitle:@"Show pressed" target:self action:@selector(updatePreviews:)];
  pressed.frame = NSMakeRect(20, 259, 140, 24);
  [content addSubview:pressed];
  [content addSubview:RadiusNuxTimingLabel(@"⌘R replays the tutorial.", NSMakeRect(219, 263, 151, 18), YES)];
  [self updatePreviews:pressed];
  return self;
}

- (void)updatePreviews:(NSButton*)sender {
  NSNumber* pressAmount = @(sender.state == NSControlStateValueOn ? 1 : 0);
  for (RadiusNuxKeycapStrip* preview in self.commandPreviews)
    [preview showCue:@{@"shortcuts" : @[ @[ @"⌘", @"L" ] ], @"caption" : @"Command palette", @"pressAmount" : pressAmount}];
  for (RadiusNuxKeycapStrip* preview in self.tabPreviews)
    [preview showCue:@{@"shortcuts" : @[ @[ @"⇥" ] ], @"caption" : @"Find an action", @"pressAmount" : pressAmount}];
}

- (void)syncSelection {
  for (NSButton* choice in self.choices)
    choice.state = choice.tag == self.tutorial.nuxKeycapDesign ? NSControlStateValueOn : NSControlStateValueOff;
}

- (void)selectDesign:(NSButton*)sender {
  [self.tutorial applyNuxKeycapDesign:(RadiusNuxKeycapDesign)sender.tag];
  [self syncSelection];
}

- (void)show {
  if (!self.panel.visible) {
    NSRect tour = self.tutorial.panel.frame;
    NSRect screen = (self.tutorial.panel.screen ?: NSScreen.mainScreen).visibleFrame;
    CGFloat x = MAX(NSMinX(screen) + 12, NSMinX(tour) - NSWidth(self.panel.frame) - 12);
    [self.panel setFrameTopLeftPoint:NSMakePoint(x, NSMaxY(tour))];
  }
  [self syncSelection];
  [self.panel makeKeyAndOrderFront:nil];
}
@end
