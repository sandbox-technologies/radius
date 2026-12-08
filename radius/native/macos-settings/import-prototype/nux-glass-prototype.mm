#import "../src/macos_settings_bridge.mm"
#import "nux-mac-details.inc.mm"

@interface RadiusNuxGlassPrototypeApp : NSObject <NSApplicationDelegate>
@property(nonatomic, strong) RadiusNuxWindowController* tutorial;
@property(nonatomic, strong) RadiusMacDetailsWindow* macDetails;
@end

@implementation RadiusNuxGlassPrototypeApp
- (void)applicationDidFinishLaunching:(NSNotification*)notification {
  NSArray<NSString*>* arguments = NSProcessInfo.processInfo.arguments;
  BOOL macDetailsOnly = [arguments containsObject:@"--mac-details"];
  BOOL glassTiming = [arguments containsObject:@"--glass-timing"];
  BOOL keypressTiming = [arguments containsObject:@"--keypress-timing"];
  NSMenu* menuBar = [NSMenu new];
  NSMenuItem* appItem = [NSMenuItem new];
  [menuBar addItem:appItem];
  NSMenu* menu = [[NSMenu alloc] initWithTitle:@"Radius NUX Prototype"];
  if (!macDetailsOnly) {
    NSMenuItem* replay = [menu addItemWithTitle:@"Replay Tutorial" action:@selector(replayTutorial:) keyEquivalent:@"r"];
    replay.target = self;
    NSMenuItem* unboxing = [menu addItemWithTitle:@"Replay Unboxing" action:@selector(replayUnboxing:) keyEquivalent:@"R"];
    unboxing.target = self;
    NSMenuItem* timing = [menu addItemWithTitle:@"Keypress Timing" action:@selector(showTiming:) keyEquivalent:@"t"];
    timing.target = self;
    NSMenuItem* glass = [menu addItemWithTitle:@"Glass Transition" action:@selector(showGlass:) keyEquivalent:@"g"];
    glass.target = self;
    NSMenuItem* design = [menu addItemWithTitle:@"Keycap Design" action:@selector(showKeycapDesign:) keyEquivalent:@"k"];
    design.target = self;
  }
  NSMenuItem* details = [menu addItemWithTitle:@"Mac Details" action:@selector(showMacDetails:) keyEquivalent:@"m"];
  details.target = self;
  [menu addItem:NSMenuItem.separatorItem];
  [menu addItemWithTitle:@"Quit Radius NUX Prototype" action:@selector(terminate:) keyEquivalent:@"q"];
  appItem.submenu = menu;
  NSApp.mainMenu = menuBar;
  BrowserImportRegisterDisplayFont();
  if (macDetailsOnly) {
    [self showMacDetails:nil];
    [NSApp activate];
    return;
  }

  self.tutorial = [RadiusNuxWindowController new];
  self.tutorial.nuxTutorialStandalonePreview = YES;
  self.tutorial.nuxTutorialGlassTransition = RadiusNuxDefaultGlassTransition;
  self.tutorial.nuxTutorialKeyTiming = RadiusNuxDefaultKeyTiming;
  self.tutorial.configuration = @{@"assets" : @{}, @"agentHarnesses" : @[], @"authenticatedHarnesses" : @[], @"showBrandedUnboxing" : @YES};
  NSRect screen = NSScreen.mainScreen.visibleFrame;
  NSRect rect = NSMakeRect(0, 0, MIN(1180, NSWidth(screen) - 48), MIN(720, NSHeight(screen) - 48));
  self.tutorial.panel = [[NSPanel alloc] initWithContentRect:rect
                                                   styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
                                                     backing:NSBackingStoreBuffered
                                                       defer:NO];
  self.tutorial.panel.title = @"Radius Onboarding Prototype";
  self.tutorial.panel.minSize = NSMakeSize(700, 480);
  self.tutorial.panel.hidesOnDeactivate = NO;
  self.tutorial.panel.releasedWhenClosed = NO;
  self.tutorial.sceneView = [[FlippedView alloc] initWithFrame:rect];
  self.tutorial.panel.contentView = self.tutorial.sceneView;
  [self.tutorial.panel center];
  if (glassTiming || keypressTiming) {
    [self.tutorial renderSplashScene];
    [self.tutorial.panel makeKeyAndOrderFront:nil];
    if (glassTiming) [self showGlass:nil];
    else [self showTiming:nil];
  } else {
    [self replayUnboxing:nil];
  }
  [NSApp activate];
}

- (void)showMacDetails:(id)sender {
  if (!self.macDetails) self.macDetails = [RadiusMacDetailsWindow new];
  [self.macDetails show];
}
- (void)showTiming:(id)sender {
  [self.tutorial showNuxKeypressInspector];
}
- (void)showKeycapDesign:(id)sender {
  [self.tutorial showNuxKeycapInspector];
}
- (void)showGlass:(id)sender {
  [self.tutorial showNuxGlassInspector];
}
- (void)replayTutorial:(id)sender {
  [self.tutorial replayNuxPrototypingTutorial];
}
- (void)replayUnboxing:(id)sender {
  RadiusNuxWindowController* tutorial = self.tutorial;
  [tutorial dismissNuxPrototypingTools];
  [tutorial clearScene];
  tutorial.nuxTutorialPaused = NO;
  tutorial.nuxTutorialStep = 0;

  NSPanel* window = tutorial.panel;
  window.styleMask |= NSWindowStyleMaskFullSizeContentView;
  window.titleVisibility = NSWindowTitleHidden;
  window.titlebarAppearsTransparent = YES;
  [tutorial renderInitialSplashScene];
  [window makeKeyAndOrderFront:nil];
  [tutorial orderNuxUnboxingPanels];
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication*)app {
  return YES;
}
@end

int main() {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    if (!RadiusNuxLoadExistingPreview() || !NSClassFromString(@"RadiusNuxTutorialGlassView")) return 1;
    __attribute__((objc_precise_lifetime)) RadiusNuxGlassPrototypeApp* delegate = [RadiusNuxGlassPrototypeApp new];
    NSApp.delegate = delegate;
    [NSApp run];
  }
  return 0;
}
