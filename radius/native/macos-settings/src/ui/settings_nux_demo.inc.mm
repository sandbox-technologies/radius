#pragma once
#import <dlfcn.h>
static NSImage* RadiusNuxGithubBrandImage(NSColor* color);
// The chrome is the EXISTING Spaces import prototype, compiled from its original
// Swift source and the production RadiusNativeTabs classes. Only the synthetic
// webpage/agent tutorial content below is illustrative.
static NSTextField* RadiusNuxDemoLabel(NSView* parent, NSString* text, NSRect frame,
                                      CGFloat size, NSFontWeight weight, BOOL secondary) {
  NSTextField* label = RadiusOnboardingLabel(text, frame, NO);
  label.font = [NSFont systemFontOfSize:size weight:weight];
  label.textColor = secondary ? NSColor.secondaryLabelColor : NSColor.labelColor;
  label.selectable = NO;
  label.maximumNumberOfLines = 0;
  [parent addSubview:label];
  return label;
}

static NSImageView* RadiusNuxDemoSymbol(NSView* parent, NSString* name, NSRect frame, NSColor* tint) {
  NSImageView* image = [[NSImageView alloc] initWithFrame:frame];
  image.image = RadiusSettingsControlImage(
    [NSImage imageWithSystemSymbolName:name accessibilityDescription:nil], tint ?: NSColor.secondaryLabelColor);
  image.imageScaling = NSImageScaleProportionallyUpOrDown;
  image.accessibilityElement = NO;
  [parent addSubview:image];
  return image;
}

// Decorative fills resolve semantic colors at drawing time, including when the
// parent window switches appearance. Text and real Settings groups sit above.
@interface RadiusSettingsNuxDemoSurface : FlippedView
@property(nonatomic, strong) NSColor* fillColor;
@property(nonatomic, strong) NSColor* strokeColor;
@property(nonatomic) CGFloat cornerRadius;
@end

@implementation RadiusSettingsNuxDemoSurface
- (void)drawRect:(NSRect)dirtyRect {
  NSBezierPath* path = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 0.5, 0.5)
    xRadius:self.cornerRadius yRadius:self.cornerRadius];
  [self.fillColor ?: NSColor.clearColor setFill]; [path fill];
  if (self.strokeColor) { [self.strokeColor setStroke]; path.lineWidth = 1; [path stroke]; }
}
- (void)viewDidChangeEffectiveAppearance { [super viewDidChangeEffectiveAppearance]; self.needsDisplay = YES; }
@end

static RadiusSettingsNuxDemoSurface* RadiusNuxDemoSurface(NSView* parent, NSRect frame,
                                                        NSColor* fill, CGFloat radius) {
  RadiusSettingsNuxDemoSurface* surface = [[RadiusSettingsNuxDemoSurface alloc] initWithFrame:frame];
  surface.fillColor = fill; surface.cornerRadius = radius;
  [parent addSubview:surface];
  return surface;
}

// Reuse the Settings button renderer without making illustrative controls part
// of Tab traversal or the responder chain. The owner owns every real action.
@interface RadiusSettingsNuxDemoAction : RadiusSettingsActionButton
@end
@implementation RadiusSettingsNuxDemoAction
- (BOOL)acceptsFirstResponder { return NO; }
- (BOOL)canBecomeKeyView { return NO; }
- (NSView*)hitTest:(NSPoint)point { return nil; }
- (BOOL)isAccessibilityElement { return NO; }
@end

static RadiusSettingsNuxDemoAction* RadiusNuxDemoAction(NSView* parent, NSString* title, NSRect frame) {
  RadiusSettingsNuxDemoAction* button = [RadiusSettingsNuxDemoAction buttonWithTitle:title target:nil action:nil];
  button.frame = frame;
  button.font = [NSFont systemFontOfSize:11 weight:NSFontWeightMedium];
  button.onboardingStyle = YES;
  button.keyEquivalent = @"";
  button.showsReturnKeyBadge = NO;
  button.animateTitleChanges = NO;
  [parent addSubview:button];
  return button;
}


#import "settings_nux_folder_chooser.inc.mm"
#import "settings_nux_example_pages.inc.mm"

typedef void* (*RadiusNuxPreviewCreateFn)(double,double);
typedef void (*RadiusNuxPreviewUpdateFn)(void*,int32_t,const char*);
typedef int32_t (*RadiusNuxPreviewLookFn)(void*,const char*);
typedef void (*RadiusNuxPreviewWorkspaceFn)(void*,const char*);
typedef void (*RadiusNuxPreviewContentFrameFn)(void*,double*,double*,double*,double*);
typedef uint32_t (*RadiusNuxPreviewOutputVolumeFn)(float*);
static RadiusNuxPreviewOutputVolumeFn RadiusNuxPreviewOutputVolume;
static RadiusNuxPreviewCreateFn RadiusNuxPreviewCreate;
static RadiusNuxPreviewUpdateFn RadiusNuxPreviewUpdate;
static RadiusNuxPreviewLookFn RadiusNuxPreviewLook;
static RadiusNuxPreviewWorkspaceFn RadiusNuxPreviewWorkspace;
static RadiusNuxPreviewContentFrameFn RadiusNuxPreviewContentFrame;
static void RadiusNuxPreviewAnchor(void) {}
static NSString* RadiusNuxPreviewResourcePath(NSString* name) {
  Dl_info info = {};
  dladdr((const void*)&RadiusNuxPreviewAnchor, &info);
  NSString* imagePath = info.dli_fname ? [NSString stringWithUTF8String:info.dli_fname] : @"";
  NSString* explicitPath = NSProcessInfo.processInfo.environment[@"RADIUS_NUX_PREVIEW_LIBRARY"];
  NSString* root = [(explicitPath.length ? explicitPath : imagePath) stringByDeletingLastPathComponent];
  return [[root stringByAppendingPathComponent:@"RadiusNuxPreviewResources.bundle/Contents/Resources"]
    stringByAppendingPathComponent:name];
}
static BOOL RadiusNuxLoadExistingPreview(void) {
  static dispatch_once_t once;
  dispatch_once(&once,^{
    NSString* explicitPath=NSProcessInfo.processInfo.environment[@"RADIUS_NUX_PREVIEW_LIBRARY"];
    Dl_info info={};
    dladdr((const void*)&RadiusNuxPreviewAnchor,&info);
    NSString* imagePath=info.dli_fname ? [NSString stringWithUTF8String:info.dli_fname] : @"";
    NSString* path=explicitPath.length ? explicitPath :
      [[imagePath stringByDeletingLastPathComponent] stringByAppendingPathComponent:@"libradius-nux-preview.dylib"];
    // Never unload a Swift image while its Objective-C classes or views exist.
    void* handle=dlopen(path.fileSystemRepresentation,RTLD_NOW|RTLD_LOCAL);
    if(handle){
      RadiusNuxPreviewCreate=(RadiusNuxPreviewCreateFn)dlsym(handle,"RadiusNuxPrototypeCreate");
      RadiusNuxPreviewUpdate=(RadiusNuxPreviewUpdateFn)dlsym(handle,"RadiusNuxPrototypeUpdate");
      RadiusNuxPreviewLook=(RadiusNuxPreviewLookFn)dlsym(handle,"RadiusNuxPrototypeConfigureLook");
      RadiusNuxPreviewWorkspace=(RadiusNuxPreviewWorkspaceFn)dlsym(handle,"RadiusNuxPrototypeUpdateWorkspaceJSON");
      RadiusNuxPreviewContentFrame=(RadiusNuxPreviewContentFrameFn)dlsym(handle,"RadiusNuxPrototypeGetContentFrame");
      RadiusNuxPreviewOutputVolume = (RadiusNuxPreviewOutputVolumeFn)dlsym(handle, "RadiusNuxPrototypeGetOutputVolume");
    }else NSLog(@"[Radius NUX] Existing browser preview could not load: %s",dlerror());
  });
  return RadiusNuxPreviewCreate && RadiusNuxPreviewUpdate;
}

#import "settings_nux_terminal.inc.mm"

@interface RadiusSettingsNuxBrowserDemo : FlippedView <RadiusNuxTutorialPalette>
@property(nonatomic) NSInteger beat;
@property(nonatomic,strong) NSColor* accentColor;
@property(nonatomic) BOOL showsSampleContent;
@property(nonatomic,copy) NSDictionary* playbackFrame;
- (void)applyPlaybackFrame:(NSDictionary*)frame;
@property(nonatomic,copy) NSDictionary* spaceLook;
@property(nonatomic,copy) NSDictionary* workspace;
@property(nonatomic,copy) void (^onSelectWorkspace)(NSString*);
@property(nonatomic,strong,readonly) NSView* prototypeView;
@end

// Passive, timeline-driven navigation feedback. There is no independent
// animation clock: pausing the tutorial freezes both progress and the reveal.
@interface RadiusNuxSearchLoadingView : FlippedView
@property(nonatomic) double progress;
@end
@implementation RadiusNuxSearchLoadingView
- (BOOL)acceptsFirstResponder{return NO;}
- (NSView*)hitTest:(NSPoint)point{return nil;}
- (void)setProgress:(double)progress{_progress=progress;self.needsDisplay=YES;}
- (void)drawRect:(NSRect)dirty {
  BOOL dark=[self.effectiveAppearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua,NSAppearanceNameDarkAqua]]==NSAppearanceNameDarkAqua;
  [(dark?[NSColor colorWithSRGBRed:13/255.0 green:17/255.0 blue:23/255.0 alpha:1]:NSColor.whiteColor)setFill];
  NSRectFill(self.bounds);
  [[NSColor.controlAccentColor colorWithAlphaComponent:0.12]setFill];
  NSRectFill(NSMakeRect(0,0,NSWidth(self.bounds),2));
  [NSColor.controlAccentColor setFill];
  NSRectFill(NSMakeRect(0,0,NSWidth(self.bounds)*(0.08+0.92*self.progress),2));
}
@end

@interface RadiusNuxSpaceGestureView : FlippedView
@property(nonatomic) CGFloat progress;
@end
@implementation RadiusNuxSpaceGestureView
- (NSView*)hitTest:(NSPoint)point{return nil;}
- (BOOL)acceptsFirstResponder{return NO;}
- (void)setProgress:(CGFloat)value{_progress=value;self.needsDisplay=YES;}
- (void)drawRect:(NSRect)dirty {
  NSBezierPath* plate = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 1, 1) xRadius:13 yRadius:13];
  [[NSColor colorWithWhite:0.16 alpha:0.84] setFill];
  [plate fill];
  [[NSColor.whiteColor colorWithAlphaComponent:0.30] setStroke];
  [plate stroke];

  CGFloat middle = NSMidY(self.bounds);
  NSBezierPath* direction = [NSBezierPath bezierPath];
  [direction moveToPoint:NSMakePoint(128, middle)];
  [direction lineToPoint:NSMakePoint(56, middle)];
  [direction moveToPoint:NSMakePoint(62, middle - 5)];
  [direction lineToPoint:NSMakePoint(56, middle)];
  [direction lineToPoint:NSMakePoint(62, middle + 5)];
  direction.lineWidth = 1.5;
  direction.lineCapStyle = NSLineCapStyleRound;
  [[NSColor.whiteColor colorWithAlphaComponent:0.68] setStroke];
  [direction stroke];

  CGFloat p = self.progress, x = 128 - 100 * (p * p * (3 - 2 * p));
  for(NSUInteger finger=0;finger<2;finger++){
    NSRect contact = NSMakeRect(x, 11 + finger * 39, 27, 27);
    NSBezierPath* path = [NSBezierPath bezierPathWithOvalInRect:contact];
    [[NSColor.whiteColor colorWithAlphaComponent:0.30] setFill];
    [path fill];
    [[NSColor.whiteColor colorWithAlphaComponent:0.98] setStroke];
    path.lineWidth = 2;
    [path stroke];
  }
}
@end

@interface RadiusSettingsNuxBrowserDemo ()
@property(nonatomic,strong) FlippedView* demoCanvas;
@property(nonatomic,strong,readwrite) NSView* prototypeView;
@property(nonatomic) NSSize contentLayoutSize;
@property(nonatomic,strong) RadiusSettingsNuxTerminalView* terminalView;
@property(nonatomic,strong) RadiusSettingsNuxTerminalView* lowerTerminalView;
@property(nonatomic,strong) RadiusSettingsNuxTerminalView* rightTerminalView;
@property(nonatomic,strong) RadiusSettingsNuxChatView* chatView;
@property(nonatomic,strong) RadiusSettingsGroupView* projectPage;
@property(nonatomic,strong) RadiusSettingsGroupView* documentPage;
@property(nonatomic,strong) NSView* nativePickerOverlay;
@property(nonatomic) NSRect lastTerminalPaletteCard;
@property(nonatomic,strong) RadiusNuxSearchLoadingView* searchLoadingView;
@property(nonatomic,strong) RadiusNuxSpaceGestureView* spaceGestureView;
@property(nonatomic,strong) NSImage* outgoingSidebar;
@property(nonatomic,strong) NSView* sidebarSwipe;
- (void)updateSpaceGesture;
- (void)updateSearchLoading;
- (NSRect)browserContentFrame;
- (void)rebuildDemo;
- (void)buildProjectPage:(NSRect)frame compact:(BOOL)compact;
- (void)buildDocumentPage:(NSRect)frame;
- (void)buildOpenedProject;
- (void)buildProjectFolderPicker;
- (void)updateFolderEntrance;
- (void)buildOpenedTerminal;
- (void)buildAgentPanel:(NSRect)frame;
@end

@implementation RadiusSettingsNuxBrowserDemo
@synthesize beat=_beat,accentColor=_accentColor,showsSampleContent=_showsSampleContent;
- (instancetype)initWithFrame:(NSRect)frame {
  self=[super initWithFrame:frame];if(!self)return nil;
  _beat=0;_showsSampleContent=YES;
  _accentColor=[NSColor colorWithSRGBRed:0.49 green:0.69 blue:0.94 alpha:1];
  self.identifier=@"nux-browser-demo";self.accessibilityElement=YES;self.accessibilityRole=NSAccessibilityImageRole;
  self.accessibilityLabel=@"Radius tutorial preview";
  self.accessibilityHelp=@"The existing Radius Spaces preview, with local sample content.";
  self.demoCanvas=[[FlippedView alloc] initWithFrame:NSMakeRect(0,0,960,430)];
  self.demoCanvas.wantsLayer=YES;self.demoCanvas.layer.cornerRadius=14;self.demoCanvas.layer.masksToBounds=YES;
  [self addSubview:self.demoCanvas];
  if(RadiusNuxLoadExistingPreview()){
    self.prototypeView=(__bridge_transfer NSView*)RadiusNuxPreviewCreate(960,430);
    if(self.prototypeView)[self.demoCanvas addSubview:self.prototypeView];
    if([self.prototypeView respondsToSelector:NSSelectorFromString(@"nativePickerView")]){
      self.nativePickerOverlay=[self.prototypeView valueForKey:@"nativePickerView"];
      [self.demoCanvas addSubview:self.nativePickerOverlay];
    }
  }
  [NSWorkspace.sharedWorkspace.notificationCenter addObserver:self selector:@selector(demoAccessibilityOptionsChanged:) name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification object:nil];
  [self rebuildDemo];[self layout];return self;
}
- (void)dealloc {[NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];}
- (void)setOnSelectWorkspace:(void (^)(NSString*))handler {
  _onSelectWorkspace=[handler copy];
  [self.prototypeView setValue:handler forKey:@"onSelectWorkspace"];
  self.accessibilityRole=handler?NSAccessibilityGroupRole:NSAccessibilityImageRole;
}
- (NSView*)hitTest:(NSPoint)point {
  if(!self.onSelectWorkspace||self.showsSampleContent)return nil;
  return [self.prototypeView hitTest:[self.demoCanvas convertPoint:point fromView:self.superview]];
}
- (BOOL)acceptsFirstResponder{return NO;}
- (NSArray*)accessibilityChildren{return self.onSelectWorkspace?@[self.prototypeView]:@[];}
- (void)setBeat:(NSInteger)beat {
  NSInteger next=MAX(0,MIN(11,beat));if(next==_beat)return;_beat=next;
  [self.demoCanvas.layer removeAnimationForKey:@"transition"];
  [self rebuildDemo];NSAccessibilityPostNotification(self,NSAccessibilityValueChangedNotification);
}
- (void)applyPlaybackFrame:(NSDictionary*)frame {
  if([self.playbackFrame isEqual:frame])return;
  BOOL pageChanged=(!self.playbackFrame[@"showPage"]||[self.playbackFrame[@"showPage"]boolValue])!=(!frame[@"showPage"]||[frame[@"showPage"]boolValue]);
  BOOL spaceChanged=[self.playbackFrame[@"research"]boolValue]!=[frame[@"research"]boolValue];
  if(spaceChanged&&[frame[@"research"]boolValue]&&[frame[@"spaceSwipe"]doubleValue]<1){
    NSView* sidebar=[self.prototypeView valueForKey:@"sidebarView"];
    sidebar.alphaValue=1;
    NSRect rect=sidebar.bounds;
    NSBitmapImageRep* rep=[sidebar bitmapImageRepForCachingDisplayInRect:rect];
    [sidebar cacheDisplayInRect:rect toBitmapImageRep:rep];
    self.outgoingSidebar=[[NSImage alloc]initWithSize:rect.size];[self.outgoingSidebar addRepresentation:rep];
  }
  NSInteger previousBeat=self.beat;
  self.playbackFrame=frame;
  NSDictionary* input = @{@"picker" : frame[@"picker"], @"query" : frame[@"query"], @"selection" : frame[@"selection"], @"showPage" : frame[@"showPage"] ?: @YES, @"research" : frame[@"research"], @"projectOpen" : frame[@"projectOpen"] ?: @NO, @"commandHeld" : frame[@"commandHeld"] ?: @NO, @"caretVisible" : frame[@"caretVisible"] ?: @YES, @"projectEmphasis" : frame[@"projectEmphasis"] ?: @0};
  SEL selector=NSSelectorFromString(@"configureTutorialInput:");
  if([self.prototypeView respondsToSelector:selector])((void(*)(id,SEL,id))objc_msgSend)(self.prototypeView,selector,input);
  self.beat=[frame[@"visualBeat"]integerValue];
  if((pageChanged||spaceChanged)&&previousBeat==self.beat)[self rebuildDemo];
  if([frame[@"prepareTerminal"]boolValue]&&!self.terminalView&&self.window){
    self.terminalView=[[RadiusSettingsNuxTerminalView alloc]initWithFrame:[self browserContentFrame]];
    self.terminalView.appearance=self.effectiveAppearance;self.terminalView.alphaValue=0;
    [self addSubview:self.terminalView positioned:NSWindowBelow relativeTo:self.demoCanvas];
  }
  if(self.beat==9&&!self.rightTerminalView&&self.window){
    self.rightTerminalView=[[RadiusSettingsNuxTerminalView alloc]initWithFrame:self.terminalView.frame];
    self.rightTerminalView.appearance=self.effectiveAppearance;self.rightTerminalView.alphaValue=0;
    [self addSubview:self.rightTerminalView positioned:NSWindowBelow relativeTo:self.demoCanvas];
  }
  if(self.beat==10&&!self.lowerTerminalView&&self.window){
    self.lowerTerminalView=[[RadiusSettingsNuxTerminalView alloc]initWithFrame:self.terminalView.frame];
    self.lowerTerminalView.appearance=self.effectiveAppearance;self.lowerTerminalView.alphaValue=0;
    [self addSubview:self.lowerTerminalView positioned:NSWindowBelow relativeTo:self.demoCanvas];
  }
  if([frame[@"prepareChat"]boolValue]&&!self.chatView&&self.window){
    NSRect content=[self browserContentFrame];
    self.chatView=[[RadiusSettingsNuxChatView alloc]initWithFrame:NSMakeRect(0,0,NSWidth(content)/2,NSHeight(content))];
    self.chatView.draftText=@"";self.chatView.appearance=self.effectiveAppearance;self.chatView.alphaValue=0;
    [self addSubview:self.chatView positioned:NSWindowBelow relativeTo:self.demoCanvas];
  }
  if (self.beat == 3 || self.beat == 4) {
    [self.chatView applyPlaybackFrame:frame];
  }
  [self updateSearchLoading];
  [self updateSidebarSwipe];
  [self updateSpaceGesture];
  [self updateFolderEntrance];
  // The production picker covers the illustrative webpage, just as it covers
  // real web content in the app. Its native input/session stays unchanged.
  if(self.nativePickerOverlay&&self.demoCanvas.subviews.lastObject!=self.nativePickerOverlay)
    [self.demoCanvas addSubview:self.nativePickerOverlay positioned:NSWindowAbove relativeTo:nil];
}
- (void)setAccentColor:(NSColor*)color {
  if(!color || [_accentColor isEqual:color])return;_accentColor=color;
  [self.demoCanvas.layer removeAnimationForKey:@"transition"];[self rebuildDemo];
}
- (void)setShowsSampleContent:(BOOL)value {if(_showsSampleContent==value)return;_showsSampleContent=value;[self rebuildDemo];[self layout];}
- (void)setSpaceLook:(NSDictionary*)look {if([_spaceLook isEqual:look])return;_spaceLook=[look copy];[self rebuildDemo];}
- (void)setWorkspace:(NSDictionary*)workspace {
  if([_workspace isEqual:workspace])return;_workspace=[workspace copy];
  if(RadiusNuxPreviewWorkspace&&self.prototypeView){
    NSData* data=[NSJSONSerialization dataWithJSONObject:workspace?:@{@"spaces":@[]} options:0 error:nil];
    NSString* json=[[NSString alloc]initWithData:data encoding:NSUTF8StringEncoding];
    RadiusNuxPreviewWorkspace((__bridge void*)self.prototypeView,json.UTF8String);
  }
  self.accessibilityLabel=@"Your imported spaces";
  self.accessibilityHelp=@"Preview of your saved spaces with draft colors.";
  [self rebuildDemo];
}
- (void)setFrameSize:(NSSize)size {[super setFrameSize:size];[self layout];}
- (void)layout {
  [super layout];if(!self.demoCanvas)return;
  // Real chrome and tutorial content both reflow at native scale.
  self.demoCanvas.frame=self.bounds;
  self.demoCanvas.bounds=NSMakeRect(0,0,NSWidth(self.bounds),NSHeight(self.bounds));
  self.prototypeView.frame=self.demoCanvas.bounds;
  self.prototypeView.bounds=self.demoCanvas.bounds;
  if(!NSEqualSizes(self.contentLayoutSize,self.bounds.size)){
    self.contentLayoutSize=self.bounds.size;[self rebuildDemo];
  }
}
- (CGFloat)terminalCueTopInView:(NSView*)view {
  NSRect browser = [self convertRect:self.bounds toView:view];
  NSView* picker = self.nativePickerOverlay;
  BOOL open = picker.superview && !picker.hidden && [self.playbackFrame[@"picker"] isEqual:@"terminal"];
  if (open && [self.prototypeView respondsToSelector:NSSelectorFromString(@"tutorialPickerCardBounds")]) {
    NSValue* card = [self.prototypeView valueForKey:@"tutorialPickerCardBounds"];
    if (card && !NSIsEmptyRect(card.rectValue)) self.lastTerminalPaletteCard = [picker convertRect:card.rectValue toView:self];
  }
  CGFloat restingTop = NSMaxY(browser) - 89;
  if (NSIsEmptyRect(self.lastTerminalPaletteCard)) return restingTop;
  CGFloat below = NSMaxY([self convertRect:self.lastTerminalPaletteCard toView:view]) + 8;
  // Keep the cue at the same position during the handoff. If the window is
  // resized with the palette closed, keep the entire cue inside the browser.
  return open ? below : MIN(below, NSMaxY(browser) - 80);
}

- (NSRect)browserContentFrame {
  double x=0,y=0,w=0,h=0;
  if(self.prototypeView&&RadiusNuxPreviewContentFrame)
    RadiusNuxPreviewContentFrame((__bridge void*)self.prototypeView,&x,&y,&w,&h);
  return NSMakeRect(x,y,w,h);
}
- (void)viewDidChangeEffectiveAppearance {[super viewDidChangeEffectiveAppearance];[self rebuildDemo];}
- (void)viewDidHide {[super viewDidHide];[self.demoCanvas.layer removeAnimationForKey:@"transition"];}
- (void)demoAccessibilityOptionsChanged:(NSNotification*)note {
  if(NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion)[self.demoCanvas.layer removeAnimationForKey:@"transition"];
  [self rebuildDemo];
}
- (void)updateSearchLoading {
  if(!self.showsSampleContent||![self.playbackFrame[@"searchLoading"]boolValue]||NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion){
    [self.searchLoadingView removeFromSuperview];self.searchLoadingView=nil;return;
  }
  if(!self.searchLoadingView){
    self.searchLoadingView=[[RadiusNuxSearchLoadingView alloc]initWithFrame:NSZeroRect];
    self.searchLoadingView.wantsLayer=YES;self.searchLoadingView.layer.cornerRadius=8;self.searchLoadingView.layer.masksToBounds=YES;
    self.searchLoadingView.identifier=@"nux-search-loading";
  }
  self.searchLoadingView.frame=[self browserContentFrame];
  self.searchLoadingView.progress=[self.playbackFrame[@"loadingProgress"]doubleValue];
  self.searchLoadingView.alphaValue=[self.playbackFrame[@"loadingOpacity"]doubleValue];
  [self.demoCanvas addSubview:self.searchLoadingView positioned:NSWindowAbove relativeTo:nil];
}
- (void)updateSpaceGesture {
  if(!self.showsSampleContent||![self.playbackFrame[@"spaceGesture"]boolValue]||NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion){
    [self.spaceGestureView removeFromSuperview];self.spaceGestureView=nil;return;
  }
  if(!self.spaceGestureView){
    self.spaceGestureView=[[RadiusNuxSpaceGestureView alloc]initWithFrame:NSZeroRect];
    self.spaceGestureView.identifier=@"nux-space-swipe-gesture";
  }
  self.spaceGestureView.frame = NSMakeRect(24, MAX(80, NSHeight(self.demoCanvas.bounds) - 180), 184, 88);
  self.spaceGestureView.progress=[self.playbackFrame[@"spaceGestureProgress"]doubleValue];
  [self.demoCanvas addSubview:self.spaceGestureView positioned:NSWindowAbove relativeTo:nil];
}
- (void)updateSidebarSwipe {
  double progress=self.playbackFrame[@"spaceSwipe"]?[self.playbackFrame[@"spaceSwipe"]doubleValue]:1;
  NSView* sidebar=[self.prototypeView valueForKey:@"sidebarView"];
  BOOL reduced=NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  SEL chromeSelector=NSSelectorFromString(@"applyTutorialChromeProgress:");
  if([self.prototypeView respondsToSelector:chromeSelector])
    ((void(*)(id,SEL,double))objc_msgSend)(self.prototypeView,chromeSelector,reduced?1:progress);
  if(progress>=1||![self.playbackFrame[@"research"]boolValue]||NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion){
    sidebar.alphaValue=1;
    [self.sidebarSwipe removeFromSuperview];self.sidebarSwipe=nil;self.outgoingSidebar=nil;return;
  }
  if(!self.outgoingSidebar)return;
  CGFloat width=NSMinX([self browserContentFrame])-6,height=NSHeight(self.bounds);
  if(!self.sidebarSwipe){
    FlippedView* strip=[[FlippedView alloc]initWithFrame:NSMakeRect(0,0,width,height)];
    strip.wantsLayer=YES;strip.layer.masksToBounds=YES;strip.identifier=@"nux-sidebar-swipe";
    NSRect rect=strip.bounds;
    sidebar.alphaValue=1;
    NSBitmapImageRep* rep=[sidebar bitmapImageRepForCachingDisplayInRect:sidebar.bounds];
    [sidebar cacheDisplayInRect:sidebar.bounds toBitmapImageRep:rep];
    NSImage* incoming=[[NSImage alloc]initWithSize:rect.size];[incoming addRepresentation:rep];
    for(NSImage* image in @[self.outgoingSidebar,incoming]){
      NSImageView* view=[[NSImageView alloc]initWithFrame:rect];view.image=image;view.imageScaling=NSImageScaleAxesIndependently;[strip addSubview:view];
    }
    self.sidebarSwipe=strip;
  }
  // Only controls slide. The shared prototype backdrop paints both the sidebar
  // and outer browser frame, so no baked-in color seam moves across the UI.
  sidebar.alphaValue=0;
  // Same strip direction as native SpacePageHost: the next space enters from
  // the right while Engineering follows the fingers to the left.
  CGFloat eased=progress*progress*(3-2*progress);
  for(NSUInteger i=0;i<self.sidebarSwipe.subviews.count;i++)
    self.sidebarSwipe.subviews[i].frame=NSMakeRect((i-eased)*width,0,width,height);
  [self.demoCanvas addSubview:self.sidebarSwipe positioned:NSWindowAbove relativeTo:nil];
}
- (void)rebuildDemo {
  if(!self.demoCanvas)return;
  if((self.beat!=8&&self.beat!=9&&![self.playbackFrame[@"prepareTerminal"]boolValue])||!self.showsSampleContent){[self.terminalView removeFromSuperview];self.terminalView=nil;}
  if((self.beat!=3&&self.beat!=4&&self.beat!=9&&![self.playbackFrame[@"prepareChat"]boolValue])||!self.showsSampleContent){[self.chatView removeFromSuperview];self.chatView=nil;}
  // A retained preview may be ready offstage; it must not cover a previous
  // beat when going Back. Only the active beat owns its visible attachment.
  if(self.beat!=3&&self.beat!=4&&self.chatView){self.chatView.alphaValue=0;[self addSubview:self.chatView positioned:NSWindowBelow relativeTo:self.demoCanvas];}
  if(self.beat!=9&&self.beat!=10&&self.beat!=11&&self.terminalView){self.terminalView.alphaValue=0;[self addSubview:self.terminalView positioned:NSWindowBelow relativeTo:self.demoCanvas];}
  if((self.beat!=11||!self.showsSampleContent)&&self.lowerTerminalView){self.lowerTerminalView.alphaValue=0;[self addSubview:self.lowerTerminalView positioned:NSWindowBelow relativeTo:self.demoCanvas];}
  if(((self.beat!=10&&self.beat!=11)||!self.showsSampleContent)&&self.rightTerminalView){self.rightTerminalView.alphaValue=0;[self addSubview:self.rightTerminalView positioned:NSWindowBelow relativeTo:self.demoCanvas];}
  BOOL showPage=!self.playbackFrame[@"showPage"]||[self.playbackFrame[@"showPage"]boolValue];
  BOOL research=[self.playbackFrame[@"research"]boolValue];
  BOOL projectVisible=self.showsSampleContent&&showPage&&!research&&(self.beat<=4||self.beat==6||self.beat==7);
  if(!projectVisible){[self.projectPage removeFromSuperview];self.projectPage=nil;}
  if(self.beat!=1&&!research){[self.documentPage removeFromSuperview];self.documentPage=nil;}
  for(NSView* child in self.demoCanvas.subviews.copy)if(child!=self.prototypeView&&child!=self.terminalView&&child!=self.rightTerminalView&&child!=self.lowerTerminalView&&child!=self.chatView&&child!=self.projectPage&&child!=self.documentPage&&child!=self.nativePickerOverlay)[child removeFromSuperview];
  if(!self.prototypeView){
    RadiusNuxDemoLabel(self.demoCanvas,@"Browser preview unavailable",NSMakeRect(240,195,480,32),18,NSFontWeightMedium,YES);
    return; // No replacement chrome: build failures stay visible and testable.
  }
  NSColor* rgb=[self.accentColor colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
  NSString* hex=[NSString stringWithFormat:@"#%02X%02X%02X",(unsigned)lround(rgb.redComponent*255),(unsigned)lround(rgb.greenComponent*255),(unsigned)lround(rgb.blueComponent*255)];
  RadiusNuxPreviewUpdate((__bridge void*)self.prototypeView,(int32_t)self.beat,hex.UTF8String);
  if(RadiusNuxPreviewLook){NSData* data=self.spaceLook?[NSJSONSerialization dataWithJSONObject:self.spaceLook options:0 error:nil]:nil;
    NSString* json=data?[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]:nil;
    RadiusNuxPreviewLook((__bridge void*)self.prototypeView,json.UTF8String);}
  NSArray* descriptions=@[@"Pins and spaces",@"Two pages in a split",@"Search tabs and the web",@"Agent request",@"Agent result",@"Add a project",@"Choose its folder",@"Project opened",@"Choose a terminal",@"Terminal opened",@"Terminal to the right",@"Terminal below"];
  self.accessibilityValue=self.workspace?@"Your saved spaces. Color changes are a draft until Continue.":[descriptions[self.beat] stringByAppendingString:@". Sample data in the existing Radius browser preview."];
  [self updateSearchLoading];
  if(!self.showsSampleContent)return;
  if(!showPage)return;
  NSRect content=[self browserContentFrame];
  // Prepare only the next local fixture while the preceding idea is readable.
  // No browser, conversation, agent, PTY, or live data is started by these hosts.
  if(self.window&&self.beat==2&&!self.chatView){
    self.chatView=[[RadiusSettingsNuxChatView alloc] initWithFrame:NSMakeRect(0,0,NSWidth(content)/2,NSHeight(content))];
    self.chatView.draftText=[self.playbackFrame[@"draft"]isKindOfClass:NSString.class]?self.playbackFrame[@"draft"]:nil;
    self.chatView.appearance=self.effectiveAppearance;
    // WebKit needs a window-attached host for its rendering lifecycle.
    self.chatView.alphaValue=0;
    [self addSubview:self.chatView positioned:NSWindowBelow relativeTo:self.demoCanvas];
  }
  if(self.window&&self.beat==8&&!self.terminalView){
    self.terminalView=[[RadiusSettingsNuxTerminalView alloc] initWithFrame:content];
    self.terminalView.appearance=self.effectiveAppearance;
    self.terminalView.alphaValue=0;
    [self addSubview:self.terminalView positioned:NSWindowBelow relativeTo:self.demoCanvas];
  }
  [self.effectiveAppearance performAsCurrentDrawingAppearance:^{
    if(research){[self buildDocumentPage:content];return;
    }else if(self.beat==2){[self buildProjectPage:content compact:NO];return;
    }else if(self.beat==5||self.beat==8){
      return; // The existing production omnibox owns the complete picker UI.
    }else if(self.beat==6){[self buildProjectPage:content compact:NO];[self buildProjectFolderPicker];
    }else if(self.beat==7){[self buildProjectPage:content compact:NO];
    }else if(self.beat==9){[self buildOpenedTerminal];
    }else if(self.beat==10||self.beat==11){
      NSArray<NSValue*>* panes=[self.prototypeView valueForKey:@"splitContentFrames"];
      if(panes.count>=2){
        if(!self.terminalView)self.terminalView=[[RadiusSettingsNuxTerminalView alloc]initWithFrame:panes[0].rectValue];
        self.terminalView.appearance=self.effectiveAppearance;self.terminalView.frame=panes[0].rectValue;self.terminalView.alphaValue=1;
        if(self.terminalView.superview!=self.demoCanvas)[self.demoCanvas addSubview:self.terminalView];
        if(!self.rightTerminalView)self.rightTerminalView=[[RadiusSettingsNuxTerminalView alloc]initWithFrame:panes[1].rectValue];
        self.rightTerminalView.appearance=self.effectiveAppearance;self.rightTerminalView.frame=panes[1].rectValue;self.rightTerminalView.alphaValue=1;
        if(self.rightTerminalView.superview!=self.demoCanvas)[self.demoCanvas addSubview:self.rightTerminalView];
        if(panes.count==3){
          if(!self.lowerTerminalView)self.lowerTerminalView=[[RadiusSettingsNuxTerminalView alloc]initWithFrame:panes[2].rectValue];
          self.lowerTerminalView.appearance=self.effectiveAppearance;self.lowerTerminalView.frame=panes[2].rectValue;self.lowerTerminalView.alphaValue=1;
          if(self.lowerTerminalView.superview!=self.demoCanvas)[self.demoCanvas addSubview:self.lowerTerminalView];
        }
      }
    }else if(self.beat==1||self.beat==3||self.beat==4){
      NSArray<NSValue*>* panes=[self.prototypeView respondsToSelector:NSSelectorFromString(@"splitContentFrames")]?[self.prototypeView valueForKey:@"splitContentFrames"]:@[];
      if(panes.count==2){
        [self buildProjectPage:panes[0].rectValue compact:YES];
        if(self.beat==1)[self buildDocumentPage:panes[1].rectValue];
        else [self buildAgentPanel:panes[1].rectValue];
      }
    }else {
      [self buildProjectPage:content compact:NO];
    }
  }];
  [self updateSearchLoading];
  [self updateSpaceGesture];
  if(self.nativePickerOverlay&&self.demoCanvas.subviews.lastObject!=self.nativePickerOverlay)
    [self.demoCanvas addSubview:self.nativePickerOverlay positioned:NSWindowAbove relativeTo:nil];
}
- (void)buildProjectPage:(NSRect)frame compact:(BOOL)compact {
  if(!self.projectPage){
    RadiusNuxExamplePage* page=[[RadiusNuxExamplePage alloc]initWithFrame:frame documentation:NO];
    page.identifier=@"nux-demo-project";
    // Use the transparent vector brand mark shared with sign-in, not the
    // small opaque favicon intended for browser tabs/search results.
    page.content.githubIcon=RadiusNuxGithubBrandImage(NSColor.labelColor);
    self.projectPage=page;[self.demoCanvas addSubview:page];
  }
  [(RadiusNuxExamplePage*)self.projectPage fitViewport:frame entering:NO];
}

- (void)buildDocumentPage:(NSRect)frame {
  BOOL entering=!self.documentPage;
  if(entering){
    RadiusNuxExamplePage* page=[[RadiusNuxExamplePage alloc]initWithFrame:frame documentation:YES];
    page.identifier=@"nux-demo-document";self.documentPage=page;[self.demoCanvas addSubview:page];
  }
  BOOL launchPlan=[self.playbackFrame[@"research"]boolValue];
  ((RadiusNuxExamplePage*)self.documentPage).content.launchPlan=launchPlan;
  ((RadiusNuxExamplePage*)self.documentPage).content.needsDisplay=YES;
  self.documentPage.identifier=launchPlan?@"nux-demo-gtm-plan":@"nux-demo-document";
  self.documentPage.accessibilityLabel=launchPlan?@"Notion GTM launch plan. Radius for teams. Launch messaging, campaigns, and coordination.":@"Documentation";
  [(RadiusNuxExamplePage*)self.documentPage fitViewport:frame entering:entering&&![self.playbackFrame[@"research"]boolValue]];
}

- (void)buildOpenedProject {
  // Opening a project creates its native group and New Tab. It never opens a
  // fabricated README. The Swift host owns the real project/new-tab presentation.
}
- (void)buildProjectFolderPicker {
  RadiusSettingsNuxDemoSurface* scrim=RadiusNuxDemoSurface(self.demoCanvas,self.demoCanvas.bounds,RadiusOnboardingScrimColor(),14);
  scrim.identifier=@"nux-project-folder-picker";
  // Reflow actual native UI; never downscale the text with a bitmap.
  NSSize size=NSMakeSize(MIN(RadiusNuxFolderChooserWidth,MAX(0,NSWidth(scrim.bounds)-48)),MIN(344,MAX(0,NSHeight(scrim.bounds)-40)));
  NSRect frame=NSMakeRect((NSWidth(scrim.bounds)-size.width)/2,(NSHeight(scrim.bounds)-size.height)/2,size.width,size.height);
  [scrim addSubview:[[RadiusNuxFolderChooser alloc]initWithFrame:frame]];
  [self updateFolderEntrance];
}
- (void)updateFolderEntrance {
  for(NSView* scrim in self.demoCanvas.subviews){
    if(![scrim.identifier isEqual:@"nux-project-folder-picker"])continue;
    double fraction=self.playbackFrame[@"folderEntrance"]?[self.playbackFrame[@"folderEntrance"]doubleValue]:1;
    if(NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion)fraction=1;
    double eased=1-pow(1-MAX(0,MIN(1,fraction)),3);
    scrim.alphaValue=eased;
    for(NSView* picker in scrim.subviews){
      if(![picker isKindOfClass:RadiusNuxFolderChooser.class])continue;
      NSRect frame=picker.frame;
      frame.origin.y=(NSHeight(scrim.bounds)-NSHeight(frame))/2+8*(1-eased);
      picker.frame=frame;
      [(RadiusNuxFolderChooser*)picker showPointerTravel:[self.playbackFrame[@"folderPointerTravel"] doubleValue]
                                           clickProgress:[self.playbackFrame[@"folderPointerClick"] doubleValue]];
    }
  }
}
- (void)buildOpenedTerminal {
  NSRect frame=[self browserContentFrame];
  if(!self.terminalView)self.terminalView=[[RadiusSettingsNuxTerminalView alloc] initWithFrame:frame];
  self.terminalView.appearance=self.effectiveAppearance;
  self.terminalView.alphaValue=1;
  self.terminalView.frame=frame;
  if(self.terminalView.superview!=self.demoCanvas)[self.demoCanvas addSubview:self.terminalView];
}

- (void)buildAgentPanel:(NSRect)frame {
  if(!self.chatView)self.chatView=[[RadiusSettingsNuxChatView alloc] initWithFrame:frame];
  if(self.playbackFrame)[self.chatView applyPlaybackFrame:self.playbackFrame];
  self.chatView.appearance=self.effectiveAppearance;
  self.chatView.alphaValue=1;
  if(!self.playbackFrame)self.chatView.showsResult=self.beat==4;
  self.chatView.identifier=self.beat==3?@"nux-demo-agent-working":@"nux-demo-agent-result";
  self.chatView.frame=frame;
  if(self.chatView.superview!=self.demoCanvas)[self.demoCanvas addSubview:self.chatView];
}
@end
