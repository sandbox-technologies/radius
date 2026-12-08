// Radius-owned native Settings controls.
// Native controls keep their target/action, keyboard and accessibility contracts.
static const CGFloat RadiusSettingsControlHeight = 28;
static const CGFloat RadiusSettingsMenuInset = 6;
static const CGFloat RadiusSettingsMenuRowHeight = 28;
static const CGFloat RadiusSettingsMenuCaptionRowHeight = 44;
static const CGFloat RadiusSettingsSectionGap = 32;
static const CGFloat RadiusSettingsStackGap = 10;

// Manual NSImage drawing does not apply NSButton's template tint. Resolve the
// symbol palette at paint time so navigation and menu affordances follow the
// current appearance, including a theme change while the window is open.
static NSImage* RadiusSettingsControlImage(NSImage* image, NSColor* color) {
  if (!image.isTemplate) return image;
  NSImage* tinted = [image imageWithSymbolConfiguration:
    [NSImageSymbolConfiguration configurationWithPaletteColors:@[color]]];
  if (!tinted) return image;
  [tinted setTemplate:NO];
  return tinted;
}

// These controls paint their own background, title and icons. A borderless
// NSButtonCell otherwise hit-tests only its native content, leaving painted
// padding inert. Share the full-rectangle contract with navigation buttons and
// retain AppKit's mouse-up/cancel, keyboard and accessibility action tracking.
@interface RadiusSettingsActionButtonCell : NSButtonCell
@end
@implementation RadiusSettingsActionButtonCell
- (NSCellHitResult)hitTestForEvent:(NSEvent*)event inRect:(NSRect)frame ofView:(NSView*)view {
  NSPoint point=[view convertPoint:event.locationInWindow fromView:nil];
  return self.enabled && NSMouseInRect(point,frame,view.isFlipped)
    ? NSCellHitContentArea | NSCellHitTrackableArea : NSCellHitNone;
}
@end

@interface RadiusSettingsActionButton : NSButton
@property(nonatomic) BOOL prominent;
@property(nonatomic) BOOL menuIndicator;
@property(nonatomic) BOOL plain;
// Opt-in text-only actions retain focus rings without a filled hover/press bezel.
@property(nonatomic) BOOL backgroundless;
@property(nonatomic) BOOL compactInlineBackground;
@property(nonatomic) BOOL glassPill;
@property(nonatomic) BOOL hovered;
@property(nonatomic, strong) RadiusSettingsHoverTracker* hoverTracker;
// Opt-in presentation shared by NUX pages and their confirmation cards.
// Ordinary Settings actions retain their existing sizing and drawing.
@property(nonatomic) BOOL onboardingStyle;
@property(nonatomic) BOOL showsReturnKeyBadge;
@property(nonatomic) BOOL animateTitleChanges;
@property(nonatomic,copy) NSString* stationaryTitlePrefix;
// A selector may reserve its widest CTA so only text moves during selection.
// Footer layout still constrains the control when the window is narrower.
@property(nonatomic) CGFloat minimumActionWidth;
- (CGFloat)preferredActionWidth;
- (BOOL)hasReturnKeyBadge;
- (NSRect)returnKeyBadgeRect;
- (NSRect)actionTitleRect;
- (NSRect)actionImageRect;
- (NSRect)actionBackgroundRect;
- (BOOL)allowsTitleChangeMotion;
@end

@interface RadiusSettingsActionButton ()
@property(nonatomic, strong) NSImage* titleTransitionSnapshot;
@property(nonatomic, strong) NSTimer* titleTransitionTimer;
@property(nonatomic) CFTimeInterval titleTransitionStartedAt;
- (void)finishTitleTransition;
- (void)advanceTitleTransitionAtTime:(CFTimeInterval)now;
- (void)drawActionTitleInRect:(NSRect)rect ink:(NSColor*)ink atTime:(CFTimeInterval)now;
@end
@implementation RadiusSettingsActionButton
+ (Class)cellClass { return RadiusSettingsActionButtonCell.class; }
- (BOOL)mouseDownCanMoveWindow { return NO; }
- (BOOL)acceptsFirstMouse:(NSEvent*)event { return YES; }
- (NSView*)hitTest:(NSPoint)point {
  if(self.isHiddenOrHasHiddenAncestor||self.alphaValue<=0.01)return nil;
  NSPoint local=self.superview?[self convertPoint:point fromView:self.superview]:point;
  // All painted parts and decorative descendants have one action owner.
  // Disabled buttons still block click-through; their cell rejects tracking.
  return NSPointInRect(local,self.bounds)?self:nil;
}
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (self) { self.bordered = NO; self.font = [NSFont systemFontOfSize:13]; }
  return self;
}
- (void)sizeToFit {
  self.frame = NSMakeRect(self.frame.origin.x, self.frame.origin.y, [self preferredActionWidth], RadiusSettingsControlHeight);
}
- (CGFloat)preferredActionWidth {
  CGFloat width = ceil([self.title sizeWithAttributes:@{NSFontAttributeName:self.font ?: [NSFont systemFontOfSize:13]}].width);
  return MAX(MAX(28,self.minimumActionWidth), width + (self.onboardingStyle ? 28 : 24) + (self.image ? 22 : 0) +
    ([self hasReturnKeyBadge] ? 28 : 0) + (self.onboardingStyle && self.menuIndicator ? 20 : 0));
}
- (BOOL)hasReturnKeyBadge {
  return self.onboardingStyle && self.showsReturnKeyBadge &&
    ([self.keyEquivalent isEqualToString:@"\r"] || [self.keyEquivalent isEqualToString:@"\003"]);
}
- (NSRect)returnKeyBadgeRect {
  if (![self hasReturnKeyBadge]) return NSZeroRect;
  return NSMakeRect(NSMaxX(self.bounds) - 10 - (self.menuIndicator ? 20 : 0) - 18,
    floor(NSMidY(self.bounds) - 10), 18, 20);
}
- (NSRect)actionTitleRect {
  CGFloat left = NSMinX(self.bounds) + 14 + (self.image ? 22 : 0);
  CGFloat right = NSMaxX(self.bounds) - 14 - ([self hasReturnKeyBadge] ? 28 : 0) - (self.menuIndicator ? 20 : 0);
  return NSMakeRect(left, NSMinY(self.bounds) + 4, MAX(0, right - left), MAX(0, NSHeight(self.bounds) - 8));
}
- (NSRect)actionBackgroundRect {
  // Inline links retain their full hit target; only their painted feedback is
  // inset to six-point horizontal padding and a compact 24-point height.
  if (self.glassPill) return NSInsetRect(self.bounds, 0.5, 0.5);
  return self.compactInlineBackground ? NSInsetRect(self.bounds,8,4) : self.bounds;
}
- (NSRect)actionImageRect {
  if (!self.image) return NSZeroRect;
  NSSize intrinsic = self.image.size;
  CGFloat scale = MIN(16/MAX(1,intrinsic.width),16/MAX(1,intrinsic.height));
  NSSize fitted = NSMakeSize(intrinsic.width*scale,intrinsic.height*scale);
  BOOL iconOnly = self.title.length == 0 && !self.menuIndicator && ![self hasReturnKeyBadge];
  CGFloat centerX = iconOnly ? NSMidX([self actionBackgroundRect]) : NSMinX(self.bounds)+14+8;
  return NSMakeRect(centerX-fitted.width/2, NSMidY(self.bounds)-fitted.height/2, fitted.width, fitted.height);
}
- (NSColor*)actionTitleInk {
  BOOL dark = SettingsViewUsesDarkAppearance(self);
  NSColor* ink = !self.onboardingStyle && self.prominent && self.enabled ?
    (dark ? NSColor.blackColor : NSColor.whiteColor) : self.contentTintColor ?: NSColor.labelColor;
  return self.enabled ? ink : [ink colorWithAlphaComponent:0.4];
}
- (BOOL)allowsTitleChangeMotion {
  return self.animateTitleChanges && self.window.visible && !self.hiddenOrHasHiddenAncestor &&
    !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
}
- (void)invalidateOnboardingLayout {
  [self invalidateIntrinsicContentSize];
  for (NSView* ancestor = self.superview; ancestor; ancestor = ancestor.superview) {
    if ([ancestor.identifier isEqualToString:@"settings-onboarding-page"]) { ancestor.needsLayout = YES; break; }
  }
  self.needsDisplay = YES;
}
- (void)setOnboardingStyle:(BOOL)onboardingStyle {
  if (_onboardingStyle == onboardingStyle) return;
  _onboardingStyle = onboardingStyle; [self finishTitleTransition]; [self invalidateOnboardingLayout];
  self.focusRingType = onboardingStyle ? NSFocusRingTypeNone : NSFocusRingTypeDefault;
}
- (void)setShowsReturnKeyBadge:(BOOL)showsReturnKeyBadge {
  _showsReturnKeyBadge = showsReturnKeyBadge; [self invalidateOnboardingLayout];
}
- (void)setMinimumActionWidth:(CGFloat)minimumActionWidth {
  _minimumActionWidth = MAX(0,minimumActionWidth); [self invalidateOnboardingLayout];
}
- (void)setKeyEquivalent:(NSString*)keyEquivalent {
  [super setKeyEquivalent:keyEquivalent];
  if (self.onboardingStyle) [self invalidateOnboardingLayout];
}
- (void)setAnimateTitleChanges:(BOOL)animate {
  if (_animateTitleChanges == animate) return;
  _animateTitleChanges = animate;
  NSNotificationCenter* center = NSWorkspace.sharedWorkspace.notificationCenter;
  if (animate) [center addObserver:self selector:@selector(titleMotionPreferenceChanged:)
    name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification object:nil];
  else {
    [center removeObserver:self name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification object:nil];
    [self finishTitleTransition];
  }
}
- (void)titleMotionPreferenceChanged:(NSNotification*)notification {
  if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) [self finishTitleTransition];
}
- (void)finishTitleTransition {
  [self.titleTransitionTimer invalidate]; self.titleTransitionTimer = nil;
  self.titleTransitionSnapshot = nil; self.titleTransitionStartedAt = 0;
  self.needsDisplay = YES;
}
- (void)advanceTitleTransitionAtTime:(CFTimeInterval)now {
  if (![self allowsTitleChangeMotion] || now - self.titleTransitionStartedAt >= RadiusInteractionDuration)
    [self finishTitleTransition];
  else self.needsDisplay = YES;
}
- (void)setTitle:(NSString*)title {
  NSString* previous = self.title ?: @"";
  NSString* next = title ?: @"";
  if ([previous isEqualToString:next]) return;
  CFTimeInterval now = CACurrentMediaTime();
  NSRect clip = [self actionTitleRect];
  BOOL previousHasPrefix=self.stationaryTitlePrefix.length&&[previous hasPrefix:self.stationaryTitlePrefix];
  BOOL nextHasPrefix=self.stationaryTitlePrefix.length&&[next hasPrefix:self.stationaryTitlePrefix];
  NSRect fullTitleRect=clip;
  if(previousHasPrefix&&nextHasPrefix){
    CGFloat prefixWidth=ceil([self.stationaryTitlePrefix sizeWithAttributes:@{NSFontAttributeName:self.font}].width);
    clip.origin.x+=prefixWidth;clip.size.width=MAX(0,clip.size.width-prefixWidth);
  }
  NSImage* snapshot = nil;
  if ([self allowsTitleChangeMotion] && previousHasPrefix==nextHasPrefix && previous.length && next.length && !NSIsEmptyRect(clip)) {
    // Capture only the currently visible title, including an interrupted blend.
    // Retargeting keeps one bounded snapshot rather than stacking old labels.
    snapshot = [[NSImage alloc] initWithSize:clip.size];
    [snapshot lockFocusFlipped:self.isFlipped];
    NSAffineTransform* transform = [NSAffineTransform transform];
    [transform translateXBy:-clip.origin.x yBy:-clip.origin.y]; [transform concat];
    [self.effectiveAppearance performAsCurrentDrawingAppearance:^{
      NSRectClip(clip);
      [self drawActionTitleInRect:fullTitleRect ink:[self actionTitleInk] atTime:now];
    }];
    [snapshot unlockFocus];
  }
  [self finishTitleTransition];
  BOOL followsTitle = [self.accessibilityLabel isEqualToString:previous];
  [super setTitle:next];
  if (followsTitle) self.accessibilityLabel = next;
  if (snapshot) {
    self.titleTransitionSnapshot = snapshot; self.titleTransitionStartedAt = now;
    __weak RadiusSettingsActionButton* weakSelf = self;
    self.titleTransitionTimer = [NSTimer timerWithTimeInterval:1.0/120 repeats:YES block:^(NSTimer* timer) {
      RadiusSettingsActionButton* owner = weakSelf;
      if (!owner) { [timer invalidate]; return; }
      [owner advanceTitleTransitionAtTime:CACurrentMediaTime()];
    }];
    [NSRunLoop.mainRunLoop addTimer:self.titleTransitionTimer forMode:NSRunLoopCommonModes];
    [NSRunLoop.mainRunLoop addTimer:self.titleTransitionTimer forMode:NSModalPanelRunLoopMode];
  }
  if (self.onboardingStyle) [self invalidateOnboardingLayout];
  self.needsDisplay = YES;
}
- (void)drawActionTitleInRect:(NSRect)rect ink:(NSColor*)ink atTime:(CFTimeInterval)now {
  if (NSIsEmptyRect(rect)) return;
  NSString* title=self.title;
  BOOL hasPrefix=self.stationaryTitlePrefix.length&&[title hasPrefix:self.stationaryTitlePrefix];
  if(hasPrefix){
    NSDictionary* fixedAttributes=@{NSFontAttributeName:self.font,NSForegroundColorAttributeName:ink};
    NSSize size=[self.stationaryTitlePrefix sizeWithAttributes:fixedAttributes];
    [NSGraphicsContext saveGraphicsState];NSRectClip(rect);
    [self.stationaryTitlePrefix drawAtPoint:NSMakePoint(rect.origin.x,floor(NSMidY(rect)-ceil(size.height)/2)) withAttributes:fixedAttributes];
    [NSGraphicsContext restoreGraphicsState];
    CGFloat width=ceil(size.width);rect.origin.x+=width;rect.size.width=MAX(0,rect.size.width-width);
    title=[title substringFromIndex:self.stationaryTitlePrefix.length];
  }
  CGFloat progress = self.titleTransitionSnapshot ? MIN(1, MAX(0, (now - self.titleTransitionStartedAt) / RadiusInteractionDuration)) : 1;
  CGFloat eased = 1 - pow(1 - progress, 3);
  CGFloat up = self.isFlipped ? -6 : 6;
  [NSGraphicsContext saveGraphicsState]; NSRectClip(rect);
  if (self.titleTransitionSnapshot && progress < 1) {
    NSSize size = self.titleTransitionSnapshot.size;
    NSRect outgoing = NSMakeRect(NSMidX(rect)-size.width/2, NSMidY(rect)-size.height/2 + up*eased, size.width, size.height);
    [self.titleTransitionSnapshot drawInRect:outgoing fromRect:NSZeroRect operation:NSCompositingOperationSourceOver
      fraction:1-eased respectFlipped:YES hints:nil];
  }
  NSMutableParagraphStyle* paragraph = [NSMutableParagraphStyle new];
  paragraph.alignment = hasPrefix?NSTextAlignmentLeft:NSTextAlignmentCenter; paragraph.lineBreakMode = NSLineBreakByTruncatingTail;
  NSFont* font = self.font ?: [NSFont systemFontOfSize:13];
  NSDictionary* attributes = @{NSFontAttributeName:font, NSForegroundColorAttributeName:[ink colorWithAlphaComponent:ink.alphaComponent*eased],
    NSParagraphStyleAttributeName:paragraph};
  CGFloat height = ceil([title sizeWithAttributes:attributes].height);
  NSRect incoming = NSMakeRect(rect.origin.x, floor(NSMidY(rect)-height/2) - up*(1-eased), rect.size.width, height);
  [title drawInRect:incoming withAttributes:attributes];
  [NSGraphicsContext restoreGraphicsState];
}
- (void)drawReturnKeyBadgeWithInk:(NSColor*)ink {
  NSRect rect = [self returnKeyBadgeRect]; if (NSIsEmptyRect(rect)) return;
  [[ink colorWithAlphaComponent:self.enabled ? 0.08 : 0.04] setFill];
  [[NSBezierPath bezierPathWithRoundedRect:rect xRadius:4 yRadius:4] fill];
  // A drawn Return key, not text appended to the localized action title.
  CGFloat x = NSMidX(rect), y = NSMidY(rect), up = self.isFlipped ? -1 : 1;
  NSBezierPath* glyph = [NSBezierPath bezierPath];
  [glyph moveToPoint:NSMakePoint(x+5, y+4*up)];
  [glyph lineToPoint:NSMakePoint(x+5, y-2*up)];
  [glyph lineToPoint:NSMakePoint(x-5, y-2*up)];
  [glyph moveToPoint:NSMakePoint(x-2, y+1*up)];
  [glyph lineToPoint:NSMakePoint(x-5, y-2*up)];
  [glyph lineToPoint:NSMakePoint(x-2, y-5*up)];
  glyph.lineWidth = 1.15; glyph.lineCapStyle = NSLineCapStyleRound; glyph.lineJoinStyle = NSLineJoinStyleRound;
  [[ink colorWithAlphaComponent:ink.alphaComponent*0.65] setStroke]; [glyph stroke];
}
- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (!self.hoverTracker) {
    self.hoverTracker = [[RadiusSettingsHoverTracker alloc] init]; self.hoverTracker.view = self;
    __weak RadiusSettingsActionButton* weakSelf = self;
    self.hoverTracker.onChange = ^(BOOL hovered) {
      RadiusSettingsActionButton* owner = weakSelf;
      if (owner.hovered != hovered) { owner.hovered = hovered; owner.needsDisplay = YES; }
    };
  }
  [self.hoverTracker update];
}
- (void)viewDidMoveToWindow {
  [super viewDidMoveToWindow]; [self updateTrackingAreas];
  if (!self.window) [self finishTitleTransition];
}
- (void)viewDidMoveToSuperview { [super viewDidMoveToSuperview]; [self updateTrackingAreas]; }
- (void)mouseEntered:(NSEvent*)event { [self.hoverTracker refresh]; }
- (void)mouseExited:(NSEvent*)event { [self.hoverTracker mouseExited:event]; }
- (void)setEnabled:(BOOL)enabled {
  [super setEnabled:enabled];
  // A color +/- action can disable its own button before AppKit sends exit.
  if (!enabled) { self.hovered = NO; [self highlight:NO]; [self finishTitleTransition]; }
  [self.hoverTracker refresh];
  self.needsDisplay = YES;
}
- (void)setHidden:(BOOL)hidden { [super setHidden:hidden]; if (hidden) [self finishTitleTransition]; }
- (void)mouseDown:(NSEvent*)event {
  BOOL trace=getenv("RADIUS_DEBUG_NUX_INPUT")!=nullptr;
  if(trace){
    NSPoint local=[self convertPoint:event.locationInWindow fromView:nil];
    fprintf(stderr,"[nux-input] button-down class=%s action=%s enabled=%d point=%.1f,%.1f size=%.1f,%.1f cell=%s\n",
      NSStringFromClass(self.class).UTF8String,sel_getName(self.action),self.enabled,
      local.x,local.y,NSWidth(self.bounds),NSHeight(self.bounds),NSStringFromClass(self.cell.class).UTF8String);
  }
  @try { [super mouseDown:event]; }
  @finally {
    // Tracking can consume exit events or resize the popup during the action.
    [self highlight:NO];
    [self.hoverTracker refresh];
    self.needsDisplay = YES;
    if(trace)fprintf(stderr,"[nux-input] button-tracking-ended class=%s action=%s enabled=%d\n",
      NSStringFromClass(self.class).UTF8String,sel_getName(self.action),self.enabled);
  }
}
- (BOOL)sendAction:(SEL)action to:(id)target {
  BOOL dispatched=[super sendAction:action to:target];
  if(getenv("RADIUS_DEBUG_NUX_INPUT"))fprintf(stderr,"[nux-input] button-action class=%s action=%s dispatched=%d\n",
    NSStringFromClass(self.class).UTF8String,sel_getName(action),dispatched);
  return dispatched;
}
- (BOOL)becomeFirstResponder {
  BOOL accepted = [super becomeFirstResponder]; self.needsDisplay = YES; return accepted;
}
- (BOOL)resignFirstResponder {
  BOOL resigned = [super resignFirstResponder]; self.needsDisplay = YES; return resigned;
}
- (void)drawRect:(NSRect)dirtyRect {
  BOOL dark = SettingsViewUsesDarkAppearance(self);
  BOOL pressed = self.enabled && self.highlighted;
  BOOL hovered = self.enabled && self.hovered;
  CGFloat alpha = pressed ? 0.14 : hovered ? 0.10 : 0.06;
  if (self.glassPill) alpha = pressed ? 0.10 : 0.05;
  BOOL prominent = self.prominent && self.enabled && !self.onboardingStyle;
  NSColor* fill = prominent ? (dark ? NSColor.whiteColor : HexColor(0x171717)) : [NSColor.labelColor colorWithAlphaComponent:alpha];
  if (!self.backgroundless && (!self.plain || pressed || hovered || self.state == NSControlStateValueOn)) {
    [fill setFill];
    NSRect background = [self actionBackgroundRect];
    CGFloat radius = self.glassPill ? NSHeight(background) / 2 : self.compactInlineBackground ? 5
                                                                                              : 8;
    [[NSBezierPath bezierPathWithRoundedRect:background xRadius:radius yRadius:radius] fill];
  }
  NSColor* ink = prominent ? (dark ? NSColor.blackColor : NSColor.whiteColor) : self.contentTintColor ?: NSColor.labelColor;
  if (!self.enabled) ink = [ink colorWithAlphaComponent:0.4];
  if (self.onboardingStyle) {
    if (self.enabled && self.window.isKeyWindow && self.window.firstResponder == self) {
      NSRect focusBounds = NSInsetRect(self.bounds, 1, 1);
      CGFloat radius = self.glassPill ? NSHeight(focusBounds) / 2 : 7;
      NSBezierPath* focus = [NSBezierPath bezierPathWithRoundedRect:focusBounds xRadius:radius yRadius:radius];
      [[NSColor.labelColor colorWithAlphaComponent:0.28] setStroke]; focus.lineWidth=1; [focus stroke];
    }
    NSRect titleRect = [self actionTitleRect];
    if (self.image) {
      NSImage* image = RadiusSettingsControlImage(self.image,ink);
      NSRect rect = [self actionImageRect];
      [image drawInRect:rect fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:(self.enabled || self.image.isTemplate) ? 1 : 0.4 respectFlipped:YES hints:nil];
    }
    [self drawActionTitleInRect:titleRect ink:ink atTime:CACurrentMediaTime()];
    [self drawReturnKeyBadgeWithInk:ink];
    if (self.menuIndicator) {
      NSImage* arrow = RadiusSettingsControlImage([NSImage imageWithSystemSymbolName:@"chevron.down" accessibilityDescription:nil],ink);
      [arrow drawInRect:NSMakeRect(NSMaxX(self.bounds)-17,NSMidY(self.bounds)-2,7,4)
        fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:self.enabled ? .55 : .3 respectFlipped:YES hints:nil];
    }
    return;
  }
  NSDictionary* attributes = @{NSFontAttributeName:self.font ?: [NSFont systemFontOfSize:13], NSForegroundColorAttributeName:ink};
  NSSize size = [self.title sizeWithAttributes:attributes];
  CGFloat imageWidth = self.image ? 16 : 0;
  CGFloat combined = size.width + (imageWidth ? imageWidth + (size.width > 0 ? 6 : 0) : 0);
  CGFloat x = floor((self.bounds.size.width - (self.menuIndicator ? 20 : 0) - combined) / 2);
  if (self.image) {
    NSImage* image = RadiusSettingsControlImage(self.image,ink);
    NSSize intrinsic = image.size;
    CGFloat scale = MIN(16/MAX(1,intrinsic.width),16/MAX(1,intrinsic.height));
    NSSize fitted = NSMakeSize(intrinsic.width*scale,intrinsic.height*scale);
    NSRect rect = NSMakeRect(x+(16-fitted.width)/2,(self.bounds.size.height-fitted.height)/2,fitted.width,fitted.height);
    [image drawInRect:rect fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:(self.enabled || self.image.isTemplate) ? 1 : 0.4 respectFlipped:YES hints:nil];
    x += 22;
  }
  [self.title drawAtPoint:NSMakePoint(x, floor((self.bounds.size.height - size.height) / 2)) withAttributes:attributes];
  if (self.menuIndicator) {
    NSImage* arrow = RadiusSettingsControlImage([NSImage imageWithSystemSymbolName:@"chevron.down" accessibilityDescription:nil],ink);
    [arrow drawInRect:NSMakeRect(self.bounds.size.width-17,(self.bounds.size.height-4)/2,7,4)
      fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:self.enabled ? .55 : .3 respectFlipped:YES hints:nil];
  }
}
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance]; [self finishTitleTransition]; self.needsDisplay = YES;
}
- (void)dealloc {
  [self.titleTransitionTimer invalidate];
  [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];
}
@end

// Navigation chevrons have their own small geometry. Drawing an SF Symbol
// into the generic square icon slot stretched it into an oversized arrow.
@interface RadiusSettingsNavigationButton : RadiusSettingsActionButton
@property(nonatomic) BOOL pointsForward;
@end
@implementation RadiusSettingsNavigationButton
- (void)drawRect:(NSRect)dirtyRect {
  if (self.enabled && (self.hovered || self.highlighted)) {
    [[NSColor.labelColor colorWithAlphaComponent:self.highlighted ? 0.08 : 0.04] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds,2,3) xRadius:14 yRadius:14] fill];
  }
  NSColor* ink = self.enabled ? NSColor.secondaryLabelColor : [NSColor.labelColor colorWithAlphaComponent:0.20];
  [ink setStroke];
  CGFloat x = floor(NSMidX(self.bounds)) + 0.5, y = floor(NSMidY(self.bounds)) + 0.5;
  CGFloat direction = self.pointsForward ? 1 : -1;
  NSBezierPath* chevron = [NSBezierPath bezierPath];
  [chevron moveToPoint:NSMakePoint(x-direction*3,y-6)];
  [chevron lineToPoint:NSMakePoint(x+direction*3,y)];
  [chevron lineToPoint:NSMakePoint(x-direction*3,y+6)];
  chevron.lineWidth = 1.25; chevron.lineCapStyle = NSLineCapStyleRound; chevron.lineJoinStyle = NSLineJoinStyleRound; [chevron stroke];
}
@end

@interface RadiusSettingsNavigationControl : NSView
@property(nonatomic, strong) RadiusSettingsActionButton* back;
@property(nonatomic, strong) RadiusSettingsActionButton* forward;
@end
@implementation RadiusSettingsNavigationControl

- (void)viewWillMoveToSuperview:(NSView*)newSuperview {
  RadiusSettingsRemoveControlBackdrop(self);
  [super viewWillMoveToSuperview:newSuperview];
}
- (void)viewDidMoveToSuperview { [super viewDidMoveToSuperview]; RadiusSettingsUpdateControlBackdrop(self, 19); }
- (void)setFrame:(NSRect)frame { [super setFrame:frame]; RadiusSettingsUpdateControlBackdrop(self, 19); }
- (void)setFrameSize:(NSSize)size { [super setFrameSize:size]; RadiusSettingsUpdateControlBackdrop(self, 19); }
- (void)setFrameOrigin:(NSPoint)origin { [super setFrameOrigin:origin]; RadiusSettingsUpdateControlBackdrop(self, 19); }
- (void)setHidden:(BOOL)hidden { [super setHidden:hidden]; RadiusSettingsControlBackdrop(self).hidden = hidden; }
- (instancetype)initWithFrame:(NSRect)frame {
  self=[super initWithFrame:frame];if(!self)return nil;
  self.back=[RadiusSettingsNavigationButton buttonWithTitle:@"" target:nil action:nil];
  self.forward=[RadiusSettingsNavigationButton buttonWithTitle:@"" target:nil action:nil];
  NSArray* controls=@[self.back,self.forward];
  for(NSUInteger i=0;i<controls.count;i++){
    RadiusSettingsActionButton* button=controls[i];button.plain=YES;
    ((RadiusSettingsNavigationButton*)button).pointsForward = i != 0;
    button.accessibilityLabel=i?@"Forward":@"Back";button.frame=NSMakeRect(2+i*36,2,36,34);[self addSubview:button];
  }
  return self;
}
- (void)drawRect:(NSRect)dirtyRect {
  if (!RadiusSettingsControlBackdrop(self)) {
    NSBezierPath* path=[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds,0.5,0.5) xRadius:19 yRadius:19];
    [[NSColor.textBackgroundColor colorWithAlphaComponent:0.35]setFill];[path fill];
    [[NSColor.labelColor colorWithAlphaComponent:0.12]setStroke];path.lineWidth=0.5;[path stroke];
  }
  [[NSColor.labelColor colorWithAlphaComponent:0.10]setFill];NSRectFill(NSMakeRect(38,12,0.5,14));
}
@end

@interface RadiusSettingsTextFieldCell : NSTextFieldCell
@end
@implementation RadiusSettingsTextFieldCell
- (NSRect)drawingRectForBounds:(NSRect)bounds {
  return NSMakeRect(bounds.origin.x + 10, bounds.origin.y + floor((bounds.size.height - 18) / 2), MAX(1, bounds.size.width - 20), 18);
}
- (void)selectWithFrame:(NSRect)frame inView:(NSView*)view editor:(NSText*)editor delegate:(id)delegate start:(NSInteger)start length:(NSInteger)length {
  [super selectWithFrame:[self drawingRectForBounds:frame] inView:view editor:editor delegate:delegate start:start length:length];
}
@end
@interface RadiusSettingsTextField : NSTextField
@end
// The secure NUX field host shares this paint primitive while retaining its
// native secure editor/reveal behavior. Never duplicate a second light-only skin.
static void RadiusSettingsDrawTextFieldBackground(NSView* view, BOOL hovered, BOOL focused) {
  NSBezierPath* path = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(view.bounds,0.5,0.5) xRadius:8 yRadius:8];
  [[NSColor.labelColor colorWithAlphaComponent:hovered ? 0.06 : 0.04] setFill]; [path fill];
  if (focused || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast) {
    [(focused ? NSColor.keyboardFocusIndicatorColor : NSColor.separatorColor) setStroke];
    path.lineWidth = focused ? 2 : 1; [path stroke];
  }
}
@implementation RadiusSettingsTextField
+ (Class)cellClass { return RadiusSettingsTextFieldCell.class; }
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (self) {
    self.bordered = NO; self.bezeled = NO; self.drawsBackground = NO;
    self.font = [NSFont systemFontOfSize:13];
    self.cell.usesSingleLineMode = YES; self.cell.scrollable = YES;
    self.focusRingType = NSFocusRingTypeExterior;
  }
  return self;
}
- (void)drawRect:(NSRect)dirtyRect {
  RadiusSettingsDrawTextFieldBackground(self,NO,NO);
  [super drawRect:dirtyRect];
}
- (void)drawFocusRingMask { [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:8 yRadius:8] fill]; }
- (NSRect)focusRingMaskBounds { return self.bounds; }
@end

// Compact inline identity editor used inside a settings row.
@interface RadiusSettingsInlineTextField : NSTextField
@end
@implementation RadiusSettingsInlineTextField
+ (Class)cellClass { return RadiusSettingsTextFieldCell.class; }
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame]; if (!self) return nil;
  self.bezeled = NO; self.bordered = NO; self.drawsBackground = NO;
  self.font = [NSFont systemFontOfSize:13]; self.cell.usesSingleLineMode = YES; self.cell.scrollable = YES;
  return self;
}
- (void)drawRect:(NSRect)rect {
  NSBezierPath* border = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds,0.5,0.5) xRadius:6 yRadius:6];
  [NSColor.controlBackgroundColor setFill]; [border fill];
  [[NSColor.labelColor colorWithAlphaComponent:0.12] setStroke]; border.lineWidth = 0.5; [border stroke];
  [super drawRect:rect];
}
- (void)drawFocusRingMask { [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:6 yRadius:6] fill]; }
- (NSRect)focusRingMaskBounds { return self.bounds; }
@end

// Intro blocks are shared by feature pages, empty states and the component
// catalogue. Artwork remains Radius's existing symbols and favicon treatment.
static CGFloat RadiusSettingsIntro(NSView* parent, NSString* title, NSString* caption, NSString* paneId, NSString* symbol, NSString* agentLogoId = nil) {
  CGFloat width = parent.bounds.size.width;
  RadiusSettingsIconView* icon = [[RadiusSettingsIconView alloc] initWithFrame:NSMakeRect(floor((width - 56) / 2), 24, 56, 56) paneId:paneId symbol:symbol];
  icon.agentLogoId = agentLogoId;
  [parent addSubview:icon];
  NSTextField* heading = [NSTextField labelWithString:title];
  heading.font = [NSFont systemFontOfSize:22 weight:NSFontWeightBold];
  heading.alignment = NSTextAlignmentCenter;
  heading.frame = NSMakeRect(20, 92, width - 40, 28);
  if (@available(macOS 26.0, *)) heading.accessibilityRole = NSAccessibilityHeadingRole;
  [parent addSubview:heading];
  NSTextField* detail = [NSTextField wrappingLabelWithString:caption ?: @""];
  detail.font = [NSFont systemFontOfSize:13];
  detail.textColor = NSColor.secondaryLabelColor;
  detail.alignment = NSTextAlignmentCenter;
  detail.frame = NSMakeRect(40, 123, width - 80, 38);
  [parent addSubview:detail];
  return 177;
}

// Menu search is an inset editor, separate from the sidebar glass capsule.
@interface RadiusSettingsMenuSearchField : NSTextField
@end
@implementation RadiusSettingsMenuSearchField
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (!self) return nil;
  self.bezeled = NO; self.bordered = NO; self.drawsBackground = NO;
  self.focusRingType = NSFocusRingTypeNone; self.font = [NSFont systemFontOfSize:13];
  self.placeholderString = @"Search…"; self.cell.scrollable = YES; self.cell.usesSingleLineMode = YES;
  self.accessibilitySubrole = NSAccessibilitySearchFieldSubrole;
  return self;
}
@end

static NSRect RadiusSettingsAnchoredPanelFrame(NSRect anchor, NSSize size, NSRect screen, NSRectEdge edge) {
  NSRect safe = NSInsetRect(screen, 8, 8);
  size.width = MIN(size.width, safe.size.width); size.height = MIN(size.height, safe.size.height);
  NSPoint origin = NSMakePoint(NSMaxX(anchor)-size.width, NSMinY(anchor)-size.height-4);
  if (edge == NSMaxYEdge) origin.y = NSMaxY(anchor)+4;
  if (edge == NSMinXEdge) origin = NSMakePoint(NSMinX(anchor)-size.width-4,NSMaxY(anchor)-size.height);
  if (edge == NSMaxXEdge) origin = NSMakePoint(NSMaxX(anchor)+4,NSMaxY(anchor)-size.height);
  origin.x = MAX(NSMinX(safe), MIN(origin.x, NSMaxX(safe)-size.width));
  origin.y = MAX(NSMinY(safe), MIN(origin.y, NSMaxY(safe)-size.height));
  return (NSRect){origin,size};
}

@class RadiusSettingsPopUpButton;
@interface RadiusSettingsMenuPanel : NSPanel
@property(nonatomic, weak) RadiusSettingsPopUpButton* owner;
@end
@interface RadiusSettingsMenuRow : RadiusSettingsActionButton
@property(nonatomic, strong) NSMenuItem* item;
@property(nonatomic) BOOL selected;
@property(nonatomic) BOOL activeChoice;
@property(nonatomic, copy) void (^onHighlight)(RadiusSettingsMenuRow* row);
@end
@implementation RadiusSettingsMenuRow
- (BOOL)isFlipped { return YES; }
- (void)setHovered:(BOOL)hovered {
  if (self.hovered == hovered) return;
  [super setHovered:hovered];
  // The shared tracker owns enter/exit events and scroll reconciliation.
  if (self.onHighlight) self.onHighlight(hovered && self.enabled ? self : nil);
}
- (void)drawRect:(NSRect)dirtyRect {
  if (self.enabled && (self.activeChoice || self.highlighted)) {
    BOOL dark = SettingsViewUsesDarkAppearance(self);
    [[NSColor.labelColor colorWithAlphaComponent:self.highlighted ? 0.14 : dark ? 0.12 : 0.065] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:7 yRadius:7] fill];
  }
  CGFloat x = self.item.image ? 34 : 10;
  NSColor* ink = self.enabled ? NSColor.labelColor : NSColor.tertiaryLabelColor;
  if (self.item.image) {
    NSImage* image = RadiusSettingsControlImage(self.item.image,ink);
    NSSize size = image.size; CGFloat scale = MIN(18/MAX(1,size.width),18/MAX(1,size.height));
    NSRect rect = NSMakeRect(8+(18-size.width*scale)/2,(self.bounds.size.height-size.height*scale)/2,size.width*scale,size.height*scale);
    [image drawInRect:rect fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:self.enabled ? 1 : 0.4 respectFlipped:YES hints:nil];
  }
  NSString* caption = self.item.toolTip ?: @"";
  CGFloat y = caption.length ? 6 : floor((self.bounds.size.height - 16) / 2);
  NSMutableParagraphStyle* paragraph = [[NSMutableParagraphStyle alloc] init]; paragraph.lineBreakMode = NSLineBreakByTruncatingTail;
  NSDictionary* attributes = @{NSFontAttributeName:[NSFont systemFontOfSize:13],NSForegroundColorAttributeName:ink,NSParagraphStyleAttributeName:paragraph};
  [self.item.title drawInRect:NSMakeRect(x,y,self.bounds.size.width-x-28,17) withAttributes:attributes];
  if (caption.length) [caption drawInRect:NSMakeRect(x,y+17,self.bounds.size.width-x-28,16) withAttributes:@{NSFontAttributeName:[NSFont systemFontOfSize:11],NSForegroundColorAttributeName:self.enabled ? NSColor.secondaryLabelColor : NSColor.tertiaryLabelColor,NSParagraphStyleAttributeName:paragraph}];
  // Draw these at their natural proportions; fitting SF Symbols into square
  // slots made the previous checkmark and disclosure look weak and stretched.
  if (self.item.submenu || self.selected) {
    NSBezierPath* mark = [NSBezierPath bezierPath];
    CGFloat cx = self.bounds.size.width-14, cy = NSMidY(self.bounds);
    if (self.item.submenu) {
      [mark moveToPoint:NSMakePoint(cx-2,cy-3.5)]; [mark lineToPoint:NSMakePoint(cx+1.5,cy)]; [mark lineToPoint:NSMakePoint(cx-2,cy+3.5)];
    } else {
      [mark moveToPoint:NSMakePoint(cx-4,cy)]; [mark lineToPoint:NSMakePoint(cx-1,cy+3)]; [mark lineToPoint:NSMakePoint(cx+4,cy-3)];
    }
    mark.lineWidth = 1.25; mark.lineCapStyle = NSLineCapStyleRound; mark.lineJoinStyle = NSLineJoinStyleRound;
    [(self.enabled ? NSColor.secondaryLabelColor : NSColor.tertiaryLabelColor) setStroke]; [mark stroke];
  }
}
@end

@interface RadiusSettingsPopUpButton : NSPopUpButton <NSWindowDelegate, NSTextFieldDelegate>
@property(nonatomic, strong) RadiusSettingsMenuPanel* choicePanel;
@property(nonatomic, strong) NSArray<RadiusSettingsMenuRow*>* choiceRows;
@property(nonatomic, strong) NSMenu* displayedMenu;
@property(nonatomic, strong) NSMutableArray<NSMenu*>* parentMenus;
@property(nonatomic, strong) id clickMonitor;
@property(nonatomic, strong) id keyMonitor;
@property(nonatomic, strong) id outsideMonitor;
@property(nonatomic, strong) id closeObserver;
@property(nonatomic, strong) RadiusSettingsMenuSearchField* menuSearch;
@property(nonatomic, strong) NSMutableArray* anchorObservers;
@property(nonatomic, weak) NSResponder* previousResponder;
@property(nonatomic) BOOL choseAnchorEdge;
@property(nonatomic) NSRectEdge anchorEdge;
@property(nonatomic, strong) NSVisualEffectView* menuSurface;
@property(nonatomic, strong) NSScrollView* menuScroll;
@property(nonatomic) NSInteger highlightedChoice;
@property(nonatomic) BOOL menuOnly;
- (void)dismissChoices;
- (void)showChoices;
- (void)chooseRow:(RadiusSettingsMenuRow*)row;
- (void)moveChoice:(NSInteger)direction;
- (void)highlightChoiceRow:(RadiusSettingsMenuRow*)row;
- (void)highlightChoiceAtPointer;
@end
@implementation RadiusSettingsMenuPanel
- (BOOL)canBecomeKeyWindow { return self.owner.menuSearch != nil; }
- (BOOL)canBecomeMainWindow { return NO; }
- (void)keyDown:(NSEvent*)event {
  if (event.keyCode == 53) { [self.owner dismissChoices]; return; }
  if (event.keyCode == 125 || event.keyCode == 126) { [self.owner moveChoice:event.keyCode == 125 ? 1 : -1]; return; }
  if (event.keyCode == 36 || event.keyCode == 49) {
    NSInteger index = self.owner.highlightedChoice;
    if (index >= 0 && index < (NSInteger)self.owner.choiceRows.count) [self.owner chooseRow:self.owner.choiceRows[index]];
    return;
  }
  [super keyDown:event];
}
@end

@implementation RadiusSettingsPopUpButton
- (void)setMenuOnly:(BOOL)menuOnly {
  _menuOnly = menuOnly;
  // NSPopUpButton otherwise writes an On state onto its first menu item,
  // including action-only menus whose items had no selected state.
  ((NSPopUpButtonCell*)self.cell).altersStateOfSelectedItem = !menuOnly;
}
- (NSView*)hitTest:(NSPoint)point { return self.menuOnly ? nil : [super hitTest:point]; }
- (void)drawRect:(NSRect)dirtyRect {
  if (self.menuOnly) return;
  NSMenuItem* item = self.selectedItem;
  NSString* title = item.title ?: self.title;
  NSFont* font = self.font ?: [NSFont systemFontOfSize:13];
  NSColor* ink = self.enabled ? NSColor.labelColor : NSColor.tertiaryLabelColor;
  NSMutableParagraphStyle* paragraph = [[NSMutableParagraphStyle alloc] init];
  paragraph.alignment = NSTextAlignmentRight; paragraph.lineBreakMode = NSLineBreakByTruncatingTail;
  CGFloat textWidth = MIN(self.bounds.size.width - 22 - (item.image ? 24 : 0), ceil([title sizeWithAttributes:@{NSFontAttributeName:font}].width));
  CGFloat x = self.bounds.size.width - 20 - textWidth;
  [title drawInRect:NSMakeRect(x, floor((self.bounds.size.height - 17) / 2), textWidth, 17) withAttributes:@{NSFontAttributeName:font, NSForegroundColorAttributeName:ink, NSParagraphStyleAttributeName:paragraph}];
  if (item.image) {
    // Menu icons include a non-square spacing canvas. Fit that canvas without
    // stretching the artwork when drawing the selected value.
    NSSize size = item.image.size;
    CGFloat scale = MIN(20.0 / MAX(1.0, size.width), 20.0 / MAX(1.0, size.height));
    NSSize fitted = NSMakeSize(size.width * scale, size.height * scale);
    NSRect rect = NSMakeRect(MAX(0, x - 24) + (20.0 - fitted.width) / 2.0,
                             (self.bounds.size.height - fitted.height) / 2.0,
                             fitted.width, fitted.height);
    [item.image drawInRect:rect fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:self.enabled ? 1 : 0.4 respectFlipped:YES hints:nil];
  }
  NSImage* chevron = RadiusSettingsControlImage([NSImage imageWithSystemSymbolName:@"chevron.down" accessibilityDescription:nil], ink);
  [chevron drawInRect:NSMakeRect(self.bounds.size.width - 12, (self.bounds.size.height - 7) / 2, 7, 7) fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:0.5 respectFlipped:YES hints:nil];
}
- (void)mouseDown:(NSEvent*)event { [self showChoices]; }
- (void)performClick:(id)sender { [self showChoices]; }
- (BOOL)accessibilityPerformPress { [self showChoices]; return self.enabled; }
- (void)keyDown:(NSEvent*)event {
  if (event.keyCode == 36 || event.keyCode == 49 || event.keyCode == 125 || event.keyCode == 126) [self showChoices];
  else [super keyDown:event];
}
- (void)viewWillMoveToWindow:(NSWindow*)window { if (!window) [self dismissChoices]; [super viewWillMoveToWindow:window]; }
- (void)viewDidChangeEffectiveAppearance { [super viewDidChangeEffectiveAppearance]; self.needsDisplay = YES; }
- (void)windowDidResignKey:(NSNotification*)notification { [self dismissChoices]; }
- (void)dismissChoices {
  if (self.keyMonitor) [NSEvent removeMonitor:self.keyMonitor];
  self.keyMonitor = nil;
  if (self.clickMonitor) [NSEvent removeMonitor:self.clickMonitor];
  if (self.outsideMonitor) [NSEvent removeMonitor:self.outsideMonitor];
  if (self.closeObserver) [NSNotificationCenter.defaultCenter removeObserver:self.closeObserver];
  for (id observer in self.anchorObservers) [NSNotificationCenter.defaultCenter removeObserver:observer];
  self.anchorObservers = nil;
  self.clickMonitor = nil; self.outsideMonitor = nil; self.closeObserver = nil;
  RadiusSettingsMenuPanel* panel = self.choicePanel;
  BOOL restoreFocus = panel.isKeyWindow && NSApp.active;
  NSWindow* parent = panel.parentWindow;
  self.choicePanel = nil;
  panel.delegate = nil; panel.owner = nil;
  [panel.parentWindow removeChildWindow:panel];
  [panel orderOut:nil];
  if (restoreFocus && parent.visible) { [parent makeKeyWindow]; if (self.previousResponder) [parent makeFirstResponder:self.previousResponder]; }
  self.previousResponder = nil;
  self.choiceRows = nil; self.menuSearch = nil; self.menuSurface = nil; self.menuScroll = nil;
}
- (void)dealloc {
  if (_keyMonitor) [NSEvent removeMonitor:_keyMonitor];
  if (_clickMonitor) [NSEvent removeMonitor:_clickMonitor];
  if (_outsideMonitor) [NSEvent removeMonitor:_outsideMonitor];
  if (_closeObserver) [NSNotificationCenter.defaultCenter removeObserver:_closeObserver];
  for (id observer in _anchorObservers) [NSNotificationCenter.defaultCenter removeObserver:observer];
  _choicePanel.delegate = nil;
  [_choicePanel orderOut:nil];
}
- (void)showChoices {
  if (!self.enabled || !self.window || self.numberOfItems == 0) return;
  if (self.choicePanel) { [self dismissChoices]; return; }
  self.previousResponder = self.window.firstResponder; self.choseAnchorEdge = NO;
  self.displayedMenu = self.menu;
  self.parentMenus = [NSMutableArray array];
  RadiusSettingsMenuPanel* panel = [[RadiusSettingsMenuPanel alloc] initWithContentRect:NSMakeRect(0, 0, 240, 100) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  self.choicePanel = panel;
  panel.owner = self; panel.delegate = self; panel.releasedWhenClosed = NO;
  panel.opaque = NO; panel.backgroundColor = NSColor.clearColor; panel.hasShadow = YES;
  panel.appearance = self.effectiveAppearance; panel.level = NSPopUpMenuWindowLevel;
  [self rebuildChoices:@""];
  [self.window addChildWindow:panel ordered:NSWindowAbove];
  if (self.menuSearch) {
    [panel makeKeyAndOrderFront:nil];
    [panel makeFirstResponder:self.menuSearch];
  } else {
    // Value menus behave like native menus: the settings window stays active.
    [panel orderFront:nil];
  }
  __weak RadiusSettingsPopUpButton* weakSelf = self;
  self.keyMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent*(NSEvent* event) {
    RadiusSettingsPopUpButton* owner = weakSelf;
    if (!owner.choicePanel || owner.choicePanel.isKeyWindow || event.window != owner.window) return event;
    if (!(event.modifierFlags & NSEventModifierFlagCommand) &&
        (event.keyCode == 53 || event.keyCode == 125 || event.keyCode == 126 || event.keyCode == 36 || event.keyCode == 49)) {
      [owner.choicePanel keyDown:event]; return nil;
    }
    [owner dismissChoices]; return event;
  }];
  self.clickMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown handler:^NSEvent*(NSEvent* event) {
    if (event.window != weakSelf.choicePanel) [weakSelf dismissChoices];
    return event;
  }];
  self.outsideMonitor = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown handler:^(NSEvent* event) { [weakSelf dismissChoices]; }];
  self.closeObserver = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification object:self.window queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification* note) { [weakSelf dismissChoices]; }];
  self.anchorObservers = [NSMutableArray array];
  for (NSNotificationName name in @[NSWindowDidMoveNotification,NSWindowDidResizeNotification]) {
    [self.anchorObservers addObject:[NSNotificationCenter.defaultCenter addObserverForName:name object:self.window queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification* note) { [weakSelf positionChoices]; }]];
  }
  [self.anchorObservers addObject:[NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidResignActiveNotification object:NSApp queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification* note) { [weakSelf dismissChoices]; }]];
}
- (void)rebuildChoices:(NSString*)query {
  NSPanel* panel = self.choicePanel;
  if (!panel) return;
  NSUInteger visibleChoices = 0;
  for (NSMenuItem* item in self.displayedMenu.itemArray) if (!item.hidden && !item.separatorItem) visibleChoices++;
  BOOL searchable = visibleChoices >= 7;
  CGFloat width = searchable ? 260 : 176;
  for (NSMenuItem* item in self.displayedMenu.itemArray) {
    CGFloat titleWidth = [item.title sizeWithAttributes:@{NSFontAttributeName:[NSFont systemFontOfSize:13]}].width;
    CGFloat captionWidth = [item.toolTip ?: @"" sizeWithAttributes:@{NSFontAttributeName:[NSFont systemFontOfSize:11]}].width;
    width = MAX(width, MIN(420, MAX(titleWidth,captionWidth) + (item.image ? 80 : 56)));
  }
  width = MIN(width, self.window.screen.visibleFrame.size.width - 16);
  FlippedView* document = [[FlippedView alloc] initWithFrame:NSMakeRect(0, 0, width, 0)];
  NSMutableArray* rows = [NSMutableArray array];
  CGFloat y = RadiusSettingsMenuInset;
  if (self.parentMenus.count) {
    RadiusSettingsActionButton* back = [RadiusSettingsActionButton buttonWithTitle:@"‹ Back" target:self action:@selector(backMenu:)];
    back.plain = YES; back.frame = NSMakeRect(RadiusSettingsMenuInset,y,width-2*RadiusSettingsMenuInset,28); [document addSubview:back]; y += 28;
  }
  for (NSMenuItem* item in self.displayedMenu.itemArray) {
    if (item.hidden) continue;
    if (query.length && ![[NSString stringWithFormat:@"%@ %@",item.title,item.toolTip ?: @""] localizedStandardContainsString:query]) continue;
    if (item.separatorItem) {
      if (y > RadiusSettingsMenuInset) { [document addSubview:[[RadiusSettingsDividerView alloc] initWithFrame:NSMakeRect(10, y + 3, width - 20, 0.5)]]; y += 7; }
      continue;
    }
    CGFloat height = item.toolTip.length ? RadiusSettingsMenuCaptionRowHeight : RadiusSettingsMenuRowHeight;
    RadiusSettingsMenuRow* row = [[RadiusSettingsMenuRow alloc] initWithFrame:NSMakeRect(RadiusSettingsMenuInset,y,width-2*RadiusSettingsMenuInset,height)];
    row.item = item; row.enabled = item.enabled; row.target = self; row.action = @selector(chooseRow:);
    row.title = item.title; row.accessibilityLabel = item.title; row.accessibilityHelp = item.toolTip;
    row.selected = (!self.menuOnly && item == self.selectedItem) || item.state == NSControlStateValueOn;
    if (row.selected) row.accessibilityValue = @"Selected";
    __weak RadiusSettingsPopUpButton* weakSelf = self;
    row.onHighlight = ^(RadiusSettingsMenuRow* hovered) { [weakSelf highlightChoiceAtPointer]; };
    [document addSubview:row]; [rows addObject:row]; y += height;
  }
  if (rows.count == 0) {
    NSTextField* empty = [NSTextField labelWithString:@"No matching options"];
    empty.textColor = NSColor.secondaryLabelColor; empty.frame = NSMakeRect(12, y + 8, width - 24, 18);
    [document addSubview:empty]; y += 36;
  }
  y += RadiusSettingsMenuInset;
  document.frame = NSMakeRect(0, 0, width, y);
  CGFloat searchHeight = searchable ? 36 : 0;
  CGFloat height = MIN(MIN(360, self.window.screen.visibleFrame.size.height - 16), y + searchHeight);
  // Keep the field editor attached while filtering. Replacing contentView on
  // every keystroke loses marked text, selection and keyboard focus.
  NSVisualEffectView* surface = self.menuSurface;
  if (!surface) surface = RadiusSettingsPopupMaterial(NSZeroRect);
  surface.frame = NSMakeRect(0, 0, width, height);
  NSScrollView* scroll = self.menuScroll;
  if (!scroll) scroll = [[RadiusSettingsOverlayScrollView alloc] initWithFrame:NSZeroRect];
  scroll.frame = NSMakeRect(0, 0, width, height - searchHeight);
  scroll.drawsBackground = NO; scroll.hasVerticalScroller = YES; scroll.autohidesScrollers = YES;
  scroll.documentView = document; if (scroll.superview != surface) [surface addSubview:scroll];
  RadiusSettingsMenuSearchField* search = self.menuSearch;
  if (searchable) {
    if (!search) search = [[RadiusSettingsMenuSearchField alloc] initWithFrame:NSZeroRect];
    search.frame = NSMakeRect(10, height - 27, width - 20, 20);
    search.delegate = self; if (![search.stringValue isEqual:query]) search.stringValue = query; search.accessibilityLabel = @"Filter options";
    if (search.superview != surface) [surface addSubview:search];
  } else {
    [search removeFromSuperview];
  }
  self.menuSearch = searchable ? search : nil;
  self.menuSurface = surface; self.menuScroll = scroll;
  if (panel.contentView != surface) panel.contentView = surface;
  self.choiceRows = rows;
  self.highlightedChoice = -1;
  for (NSInteger i = 0; i < (NSInteger)rows.count; i++) if ([rows[i] selected]) self.highlightedChoice = i;
  if (self.highlightedChoice >= 0 && self.choiceRows[self.highlightedChoice].enabled) self.choiceRows[self.highlightedChoice].activeChoice = YES;
  [panel setContentSize:NSMakeSize(width,height)];
  [panel invalidateShadow];
  [self positionChoices];
  if (self.highlightedChoice >= 0) [self.choiceRows[self.highlightedChoice] scrollRectToVisible:self.choiceRows[self.highlightedChoice].bounds];
}
- (void)positionChoices {
  if (!self.choicePanel || !self.window) return;
  NSRect anchor = [self.window convertRectToScreen:[self convertRect:self.bounds toView:nil]];
  NSRect screen = self.window.screen.visibleFrame;
  // Compact value menus replace the current value in place. Searchable,
  // captioned and action menus remain anchored below their control.
  RadiusSettingsMenuRow* selected = nil;
  BOOL compact = !self.menuOnly && !self.menuSearch && self.parentMenus.count == 0;
  for (RadiusSettingsMenuRow* row in self.choiceRows) {
    if (row.item.toolTip.length || row.item.submenu) compact = NO;
    if (row.selected) selected = row;
  }
  if (compact && selected) {
    NSSize size = self.choicePanel.frame.size;
    NSRect safe = NSInsetRect(screen,8,8);
    NSFont* font = self.font ?: [NSFont systemFontOfSize:13];
    CGFloat titleWidth = MIN(self.bounds.size.width-22-(selected.item.image ? 24 : 0),
      ceil([selected.item.title sizeWithAttributes:@{NSFontAttributeName:font}].width));
    CGFloat valueX = NSMaxX(anchor)-20-titleWidth;
    CGFloat rowTextX = NSMinX(selected.frame)+(selected.item.image ? 34 : 10);
    NSPoint origin = NSMakePoint(valueX-rowTextX,NSMidY(anchor)-size.height+NSMidY(selected.frame));
    origin.x = MAX(NSMinX(safe),MIN(origin.x,NSMaxX(safe)-size.width));
    origin.y = MAX(NSMinY(safe),MIN(origin.y,NSMaxY(safe)-size.height));
    [self.choicePanel setFrame:(NSRect){origin,size} display:YES];
    return;
  }
  if (!self.choseAnchorEdge) {
    self.anchorEdge = NSMinYEdge;
    if (NSMinY(anchor)-self.choicePanel.frame.size.height-4 < NSMinY(screen)+8) self.anchorEdge = NSMaxYEdge;
    self.choseAnchorEdge = YES;
  }
  [self.choicePanel setFrame:RadiusSettingsAnchoredPanelFrame(anchor,self.choicePanel.frame.size,screen,self.anchorEdge) display:YES];
}
- (void)controlTextDidChange:(NSNotification*)notification { [self rebuildChoices:self.menuSearch.stringValue]; }
- (BOOL)control:(NSControl*)control textView:(NSTextView*)textView doCommandBySelector:(SEL)selector {
  if (selector == @selector(cancelOperation:)) { [self dismissChoices]; return YES; }
  if (selector == @selector(moveDown:) || selector == @selector(moveUp:)) { [self moveChoice:selector == @selector(moveDown:) ? 1 : -1]; return YES; }
  if (selector == @selector(insertNewline:)) {
    if (self.highlightedChoice >= 0) [self chooseRow:self.choiceRows[self.highlightedChoice]];
    return YES;
  }
  return NO;
}
- (void)highlightChoiceRow:(RadiusSettingsMenuRow*)row {
  NSUInteger index = row ? [self.choiceRows indexOfObjectIdenticalTo:row] : NSNotFound;
  self.highlightedChoice = index == NSNotFound ? -1 : (NSInteger)index;
  for (RadiusSettingsMenuRow* candidate in self.choiceRows) {
    candidate.activeChoice = candidate == row && candidate.enabled;
    candidate.needsDisplay = YES;
  }
}
- (void)highlightChoiceAtPointer {
  RadiusSettingsMenuPanel* panel = self.choicePanel;
  if (panel.isKeyWindow || (panel.visible && panel.parentWindow.isKeyWindow)) {
    for (RadiusSettingsMenuRow* row in self.choiceRows) {
      NSPoint point = [row convertPoint:panel.mouseLocationOutsideOfEventStream fromView:nil];
      if (row.enabled && !row.isHiddenOrHasHiddenAncestor && NSPointInRect(point,NSIntersectionRect(row.bounds,row.visibleRect))) {
        [self highlightChoiceRow:row]; return;
      }
    }
  }
  [self highlightChoiceRow:nil];
}
- (void)moveChoice:(NSInteger)direction {
  NSInteger count = self.choiceRows.count;
  if (!count) return;
  NSInteger next = self.highlightedChoice;
  if (next < 0) next = direction > 0 ? -1 : 0;
  for (NSInteger step = 0; step < count; step++) {
    next = (next + direction + count) % count;
    if (self.choiceRows[next].enabled) break;
  }
  self.highlightedChoice = next;
  [self highlightChoiceRow:self.choiceRows[next].enabled ? self.choiceRows[next] : nil];
  [self.choiceRows[next] scrollRectToVisible:self.choiceRows[next].bounds];
}
- (void)backMenu:(id)sender { self.displayedMenu = self.parentMenus.lastObject; [self.parentMenus removeLastObject]; [self rebuildChoices:@""]; }
- (void)chooseRow:(RadiusSettingsMenuRow*)row {
  if (!row.enabled) return;
  NSMenuItem* item = row.item;
  if (item.submenu) { [self.parentMenus addObject:self.displayedMenu]; self.displayedMenu = item.submenu; [self rebuildChoices:@""]; return; }
  BOOL rootItem = [self.menu.itemArray containsObject:item];
  [self dismissChoices];
  if (rootItem && self.action) { [self selectItem:item]; [self sendAction:self.action to:self.target]; }
  else if (item.action) [NSApp sendAction:item.action to:item.target from:item];
  self.needsDisplay = YES;
}
@end

static char kRadiusSettingsMenuPresenter;
static void RadiusSettingsPresentMenu(NSMenu* menu, NSView* anchor) {
  RadiusSettingsPopUpButton* previous = objc_getAssociatedObject(anchor, &kRadiusSettingsMenuPresenter);
  [previous dismissChoices]; [previous removeFromSuperview];
  RadiusSettingsPopUpButton* presenter = [[RadiusSettingsPopUpButton alloc] initWithFrame:anchor.bounds pullsDown:NO];
  presenter.menuOnly = YES; presenter.menu = menu;
  [anchor addSubview:presenter];
  objc_setAssociatedObject(anchor, &kRadiusSettingsMenuPresenter, presenter, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  [presenter showChoices];
}

@class RadiusSettingsPopover;
@interface RadiusSettingsPopoverWindow : NSPanel
@property(nonatomic, weak) RadiusSettingsPopover* owner;
@end
// NSPopover-compatible ownership for custom content (color swatches, help).
// It uses the same arrowless, rounded panel surface as settings menus.
@interface RadiusSettingsPopover : NSPopover <NSWindowDelegate>
@property(nonatomic, strong) RadiusSettingsPopoverWindow* panel;
@property(nonatomic, weak) NSView* anchor;
@property(nonatomic) NSRect anchorRect;
@property(nonatomic, strong) id localMonitor;
@property(nonatomic, strong) id globalMonitor;
@property(nonatomic, strong) id parentCloseObserver;
@property(nonatomic, strong) NSMutableArray* anchorObservers;
@property(nonatomic, weak) NSResponder* previousResponder;
@property(nonatomic) NSRectEdge anchorEdge;
@property(nonatomic, copy) void (^onClose)(void);
@end
@implementation RadiusSettingsPopoverWindow
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }
- (void)keyDown:(NSEvent*)event { if (event.keyCode == 53) [self.owner performClose:nil]; else [super keyDown:event]; }
@end
@implementation RadiusSettingsPopover
- (BOOL)isShown { return self.panel != nil; }
- (void)setContentSize:(NSSize)size {
  [super setContentSize:size];
  if (self.panel) {
    [self.panel setContentSize:size];
    // NSPopover can resize its controller's view before our custom panel does.
    // Reconcile that view after panel autoresizing so the height delta is not
    // applied twice, leaving controls outside the visible popup.
    self.contentViewController.view.frame = self.panel.contentView.bounds;
    [self positionPanel];
    [self.panel invalidateShadow];
  }
}
- (NSRect)positioningRect { return self.anchorRect; }
- (void)setPositioningRect:(NSRect)rect { self.anchorRect = rect; [self positionPanel]; }
- (void)positionPanel {
  if (!self.anchor.window || !self.panel) return;
  NSRect anchor = [self.anchor.window convertRectToScreen:[self.anchor convertRect:self.anchorRect toView:nil]];
  NSRect screen = self.anchor.window.screen.visibleFrame;
  [self.panel setFrame:RadiusSettingsAnchoredPanelFrame(anchor,self.panel.frame.size,screen,self.anchorEdge) display:YES];
}
- (void)showRelativeToRect:(NSRect)rect ofView:(NSView*)view preferredEdge:(NSRectEdge)edge {
  [self performClose:nil]; if (!view.window) return;
  self.anchor = view; self.anchorRect = rect; self.anchorEdge = edge;
  self.previousResponder = view.window.firstResponder;
  NSSize size = self.contentSize;
  RadiusSettingsPopoverWindow* panel = [[RadiusSettingsPopoverWindow alloc] initWithContentRect:NSMakeRect(0,0,size.width,size.height) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  self.panel = panel; panel.owner = self; panel.delegate = self; panel.releasedWhenClosed = NO;
  panel.opaque = NO; panel.backgroundColor = NSColor.clearColor; panel.hasShadow = YES;
  panel.level = NSPopUpMenuWindowLevel; panel.appearance = view.effectiveAppearance;
  NSVisualEffectView* surface = RadiusSettingsPopupMaterial(NSMakeRect(0,0,size.width,size.height));
  NSView* content = self.contentViewController.view; content.frame = surface.bounds; content.autoresizingMask = NSViewWidthSizable|NSViewHeightSizable;
  [surface addSubview:content]; panel.contentView = surface;
  NSRect screenAnchor = [view.window convertRectToScreen:[view convertRect:rect toView:nil]];
  NSRect screen = view.window.screen.visibleFrame;
  if (edge == NSMinYEdge && NSMinY(screenAnchor)-size.height-4 < NSMinY(screen)+8) self.anchorEdge = NSMaxYEdge;
  else if (edge == NSMaxYEdge && NSMaxY(screenAnchor)+size.height+4 > NSMaxY(screen)-8) self.anchorEdge = NSMinYEdge;
  else if (edge == NSMinXEdge && NSMinX(screenAnchor)-size.width-4 < NSMinX(screen)+8) self.anchorEdge = NSMaxXEdge;
  else if (edge == NSMaxXEdge && NSMaxX(screenAnchor)+size.width+4 > NSMaxX(screen)-8) self.anchorEdge = NSMinXEdge;
  [self positionPanel]; [view.window addChildWindow:panel ordered:NSWindowAbove]; [panel makeKeyAndOrderFront:nil];
  __weak RadiusSettingsPopover* weakSelf = self;
  self.localMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown|NSEventMaskRightMouseDown handler:^NSEvent*(NSEvent* event) {
    NSWindow* window = event.window;
    while (window && window != weakSelf.panel) window = window.parentWindow;
    if (!window) [weakSelf performClose:nil]; return event;
  }];
  self.globalMonitor = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown|NSEventMaskRightMouseDown handler:^(NSEvent* event) { [weakSelf performClose:nil]; }];
  self.parentCloseObserver = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification object:view.window queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification* note) { [weakSelf performClose:nil]; }];
  self.anchorObservers = [NSMutableArray array];
  for (NSNotificationName name in @[NSWindowDidMoveNotification,NSWindowDidResizeNotification]) {
    [self.anchorObservers addObject:[NSNotificationCenter.defaultCenter addObserverForName:name object:view.window queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification* note) { [weakSelf positionPanel]; }]];
  }
}
- (void)windowDidResignKey:(NSNotification*)notification {
  __weak RadiusSettingsPopover* weakSelf = self;
  dispatch_async(dispatch_get_main_queue(), ^{
    NSWindow* key = NSApp.keyWindow;
    while (key && key != weakSelf.panel) key = key.parentWindow;
    if (!key) [weakSelf performClose:nil];
  });
}
- (void)close { [self performClose:nil]; }
- (void)performClose:(id)sender {
  if (!self.panel) return;
  RadiusSettingsPopoverWindow* panel = self.panel; self.panel = nil;
  BOOL restoreFocus = panel.isKeyWindow && NSApp.active;
  NSWindow* parent = panel.parentWindow; panel.delegate = nil;
  if (self.localMonitor) [NSEvent removeMonitor:self.localMonitor];
  if (self.globalMonitor) [NSEvent removeMonitor:self.globalMonitor];
  if (self.parentCloseObserver) [NSNotificationCenter.defaultCenter removeObserver:self.parentCloseObserver];
  for (id observer in self.anchorObservers) [NSNotificationCenter.defaultCenter removeObserver:observer];
  self.anchorObservers = nil;
  self.localMonitor = nil; self.globalMonitor = nil; self.parentCloseObserver = nil;
  for (NSWindow* child in panel.childWindows.copy) {
    if ([child.delegate respondsToSelector:@selector(dismissChoices)]) [(id)child.delegate dismissChoices];
    else { [panel removeChildWindow:child]; [child orderOut:nil]; }
  }
  panel.owner = nil; [panel.parentWindow removeChildWindow:panel]; [panel orderOut:nil];
  if (restoreFocus && parent.visible) { [parent makeKeyWindow]; if (self.previousResponder) [parent makeFirstResponder:self.previousResponder]; }
  self.previousResponder = nil;
  if (self.onClose) self.onClose();
  if ([self.delegate respondsToSelector:@selector(popoverDidClose:)]) [self.delegate popoverDidClose:[NSNotification notificationWithName:NSPopoverDidCloseNotification object:self]];
}
- (void)dealloc {
  if (_localMonitor) [NSEvent removeMonitor:_localMonitor];
  if (_globalMonitor) [NSEvent removeMonitor:_globalMonitor];
  if (_parentCloseObserver) [NSNotificationCenter.defaultCenter removeObserver:_parentCloseObserver];
  for (id observer in _anchorObservers) [NSNotificationCenter.defaultCenter removeObserver:observer];
  _panel.delegate = nil; [_panel.parentWindow removeChildWindow:_panel]; [_panel orderOut:nil];
}
@end

@interface RadiusSettingsDisclosureButton : RadiusSettingsActionButton
@property(nonatomic) BOOL hidesDisclosureIndicator;
// Embedded preview actions share their selection row's interaction surface.
@property(nonatomic) BOOL usesParentInteractionBackground;
@property(nonatomic, copy) NSString* iconPaneId;
@property(nonatomic, copy) NSString* detail;
@property(nonatomic, copy) NSString* symbol;
@property(nonatomic, strong) RadiusSettingsIconView* artwork;
@end
@implementation RadiusSettingsDisclosureButton
- (NSView*)hitTest:(NSPoint)point {
  return self.usesParentInteractionBackground ? nil : [super hitTest:point];
}
- (BOOL)acceptsFirstResponder {
  return !self.usesParentInteractionBackground && [super acceptsFirstResponder];
}
- (BOOL)canBecomeKeyView {
  return !self.usesParentInteractionBackground && [super canBecomeKeyView];
}
- (BOOL)isAccessibilityElement {
  return !self.usesParentInteractionBackground && [super isAccessibilityElement];
}
- (void)setUsesParentInteractionBackground:(BOOL)usesParent {
  _usesParentInteractionBackground=usesParent;
  [self updateTrackingAreas];self.needsDisplay=YES;self.superview.needsDisplay=YES;
}
- (void)updateTrackingAreas {
  if (!self.usesParentInteractionBackground) { [super updateTrackingAreas]; return; }
  // The enclosing row tracks its entire rectangle, including this preview
  // action. A second tracker can retain hover after the row receives its exit.
  if(self.hoverTracker.area)[self removeTrackingArea:self.hoverTracker.area];
  self.hoverTracker=nil;
  [super setHovered:NO];
}
- (void)setHovered:(BOOL)hovered {
  [super setHovered:self.usesParentInteractionBackground?NO:hovered];
  if(self.usesParentInteractionBackground)self.superview.needsDisplay=YES;
}
- (void)highlight:(BOOL)highlighted {
  [super highlight:highlighted];
  if(self.usesParentInteractionBackground)self.superview.needsDisplay=YES;
}
- (void)setHidesDisclosureIndicator:(BOOL)hidden {
  _hidesDisclosureIndicator=hidden; self.needsDisplay=YES;
}
- (BOOL)isFlipped { return YES; }
- (void)rightMouseDown:(NSEvent*)event {
  if ([self.superview isKindOfClass:ProfileListRowView.class]) [self.superview rightMouseDown:event];
  else [super rightMouseDown:event];
}
- (void)setSymbol:(NSString*)symbol {
  _symbol = [symbol copy]; [self.artwork removeFromSuperview]; self.artwork = nil;
  if (symbol.length) {
    self.artwork = [[RadiusSettingsIconView alloc] initWithFrame:NSMakeRect(10,(self.bounds.size.height-28)/2,28,28) paneId:self.iconPaneId ?: @"profiles" symbol:symbol];
    [self addSubview:self.artwork];
  }
  self.needsDisplay = YES;
}
- (void)layout { [super layout]; self.artwork.frame = NSMakeRect(10,(self.bounds.size.height-28)/2,28,28); }
- (void)drawRect:(NSRect)dirtyRect {
  if (!self.usesParentInteractionBackground && (self.hovered || self.highlighted)) {
    [[NSColor.labelColor colorWithAlphaComponent:self.highlighted ? 0.10 : 0.04] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:8 yRadius:8] fill];
  }
  CGFloat x = self.symbol.length ? 48 : 10;
  CGFloat y = self.detail.length ? (self.bounds.size.height - 34) / 2 : (self.bounds.size.height - 16) / 2;
  CGFloat trailingInset=self.hidesDisclosureIndicator?10:28;
  [self.title drawInRect:NSMakeRect(x, y, self.bounds.size.width - x - trailingInset, 17) withAttributes:@{NSFontAttributeName:[NSFont systemFontOfSize:13],NSForegroundColorAttributeName:self.enabled ? NSColor.labelColor : NSColor.tertiaryLabelColor}];
  if (self.detail.length) [self.detail drawInRect:NSMakeRect(x, y + 18, self.bounds.size.width - x - trailingInset, 16) withAttributes:@{NSFontAttributeName:[NSFont systemFontOfSize:12],NSForegroundColorAttributeName:NSColor.secondaryLabelColor}];
  if(self.hidesDisclosureIndicator)return;
  NSImage* arrow = RadiusSettingsControlImage([NSImage imageWithSystemSymbolName:@"chevron.right" accessibilityDescription:nil], NSColor.labelColor);
  [arrow drawInRect:NSMakeRect(self.bounds.size.width - 20, (self.bounds.size.height - 10) / 2, 6, 10) fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:0.35 respectFlipped:YES hints:nil];
}
@end

@interface RadiusSettingsChoiceRow : RadiusSettingsActionButton
@property(nonatomic, copy) NSString* detail;
@end
@implementation RadiusSettingsChoiceRow
- (BOOL)isFlipped { return YES; }
- (void)drawRect:(NSRect)dirtyRect {
  if (self.hovered || self.highlighted) {
    [[NSColor.labelColor colorWithAlphaComponent:0.05] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:8 yRadius:8] fill];
  }
  NSRect ring = NSMakeRect(12,(self.bounds.size.height-16)/2,16,16);
  [[NSColor.labelColor colorWithAlphaComponent:0.25] setStroke];
  [[NSBezierPath bezierPathWithOvalInRect:NSInsetRect(ring,0.5,0.5)] stroke];
  if (self.state == NSControlStateValueOn) {
    [NSColor.labelColor setFill]; [[NSBezierPath bezierPathWithOvalInRect:NSInsetRect(ring,4,4)] fill];
  }
  CGFloat y = (self.bounds.size.height-(self.detail.length ? 34 : 17))/2;
  [self.title drawInRect:NSMakeRect(38,y,self.bounds.size.width-48,17) withAttributes:@{NSFontAttributeName:[NSFont systemFontOfSize:13],NSForegroundColorAttributeName:NSColor.labelColor}];
  if (self.detail.length) [self.detail drawInRect:NSMakeRect(38,y+18,self.bounds.size.width-48,16) withAttributes:@{NSFontAttributeName:[NSFont systemFontOfSize:12],NSForegroundColorAttributeName:NSColor.secondaryLabelColor}];
}
@end

// Full-row import selection uses the same quiet, trailing checkmark as the wizard.
static const CGFloat RadiusImportChoiceTextInset = 10;
// Reserve the checkmark plus its trailing inset and text gap in both layouts.
static const CGFloat RadiusImportChoiceTextTrailingReserve = 38;
@interface RadiusSettingsImportChoiceRow : RadiusSettingsChoiceRow
@property(nonatomic) BOOL edgeToEdgeHighlight;
@property(nonatomic) BOOL wrapsDetail;
+ (CGFloat)textWidthForRowWidth:(CGFloat)width;
+ (NSDictionary*)detailDrawingAttributes;
+ (CGFloat)detailHeightForText:(NSString*)text rowWidth:(CGFloat)width;
- (NSRect)detailDrawingRect;
@end
@implementation RadiusSettingsImportChoiceRow
+ (CGFloat)textWidthForRowWidth:(CGFloat)width {
  return MAX(0, width - RadiusImportChoiceTextInset - RadiusImportChoiceTextTrailingReserve);
}
+ (NSDictionary*)detailDrawingAttributes {
  NSMutableParagraphStyle* paragraph = [NSMutableParagraphStyle new];
  paragraph.lineBreakMode = NSLineBreakByWordWrapping;
  return @{NSFontAttributeName:[NSFont systemFontOfSize:12],
    NSForegroundColorAttributeName:NSColor.secondaryLabelColor, NSParagraphStyleAttributeName:paragraph};
}
+ (CGFloat)detailHeightForText:(NSString*)text rowWidth:(CGFloat)width {
  return MAX(15, ceil([text boundingRectWithSize:NSMakeSize([self textWidthForRowWidth:width], CGFLOAT_MAX)
    options:NSStringDrawingUsesLineFragmentOrigin attributes:[self detailDrawingAttributes] context:nil].size.height));
}
- (NSRect)detailDrawingRect {
  // Settings has already measured the caption and grown the row. Use that
  // height so a long source name cannot clip the preview counts that follow it.
  CGFloat width = [self.class textWidthForRowWidth:NSWidth(self.bounds)];
  if (!self.wrapsDetail) return NSMakeRect(RadiusImportChoiceTextInset, (self.bounds.size.height-34)/2+18, width, 16);
  return NSMakeRect(RadiusImportChoiceTextInset, 28, width, MAX(16, self.bounds.size.height-38));
}
- (BOOL)hasInteractionFeedback {
  if(!self.enabled)return NO;
  if(self.hovered||self.highlighted)return YES;
  for(NSView* view in self.subviews) {
    if(![view isKindOfClass:RadiusSettingsDisclosureButton.class]||view.hidden)continue;
    RadiusSettingsDisclosureButton* button=(id)view;
    if(button.usesParentInteractionBackground&&button.enabled&&button.highlighted)return YES;
  }
  return NO;
}
- (void)drawRect:(NSRect)dirtyRect {
  if ([self hasInteractionFeedback]) {
    [[NSColor.labelColor colorWithAlphaComponent:0.05] setFill];
    if(self.edgeToEdgeHighlight)NSRectFill(self.bounds);
    else [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:8 yRadius:8] fill];
  }
  CGFloat y = self.detail.length && self.wrapsDetail ? 10 : (self.bounds.size.height-(self.detail.length ? 34 : 17))/2;
  NSColor* color = self.enabled ? NSColor.labelColor : NSColor.disabledControlTextColor;
  [self.title drawInRect:NSMakeRect(RadiusImportChoiceTextInset,y,[self.class textWidthForRowWidth:NSWidth(self.bounds)],17) withAttributes:@{NSFontAttributeName:[NSFont systemFontOfSize:13],NSForegroundColorAttributeName:color}];
  if (self.detail.length) {
    [self.detail drawWithRect:[self detailDrawingRect] options:NSStringDrawingUsesLineFragmentOrigin
      attributes:[self.class detailDrawingAttributes] context:nil];
  }
  if (self.state == NSControlStateValueOn) {
    // Use resolved ink so AppKit's cached symbol does not retain the other theme's palette.
    NSColor* ink = [NSColor colorWithWhite:SettingsViewUsesDarkAppearance(self) ? 0.68 : 0.40 alpha:1];
    NSImage* mark = RadiusSettingsControlImage([NSImage imageWithSystemSymbolName:@"checkmark" accessibilityDescription:nil], ink);
    [mark drawInRect:NSMakeRect(self.bounds.size.width-(self.edgeToEdgeHighlight?34:26),(self.bounds.size.height-14)/2,14,14)];
  }
}
@end

@interface RadiusSettingsSliderCell : NSSliderCell
@end
@implementation RadiusSettingsSliderCell
- (void)drawBarInside:(NSRect)rect flipped:(BOOL)flipped {
  NSRect track = NSMakeRect(NSMinX(rect),NSMidY(rect)-2,rect.size.width,4);
  [[NSColor.labelColor colorWithAlphaComponent:self.enabled ? 0.10 : 0.05] setFill];
  [[NSBezierPath bezierPathWithRoundedRect:track xRadius:2 yRadius:2] fill];
  CGFloat fraction = self.maxValue > self.minValue ? (self.doubleValue-self.minValue)/(self.maxValue-self.minValue) : 0;
  track.size.width *= MAX(0,MIN(1,fraction));
  [[NSColor.labelColor colorWithAlphaComponent:self.enabled ? 0.14 : 0.04] setFill];
  [[NSBezierPath bezierPathWithRoundedRect:track xRadius:2 yRadius:2] fill];
}
@end
@interface RadiusSettingsSlider : NSSlider
@property(nonatomic, weak) NSTextField* valueLabel;
@property(nonatomic, copy) NSString* valueSuffix;
@property(nonatomic) NSInteger valuePrecision;
- (void)updateValueLabel;
@end
@implementation RadiusSettingsSlider
+ (Class)cellClass { return RadiusSettingsSliderCell.class; }
- (void)setDoubleValue:(double)value { [super setDoubleValue:value]; [self updateValueLabel]; }
- (void)updateValueLabel { self.valueLabel.stringValue = [NSString stringWithFormat:@"%.*f%@",(int)MAX(0,MIN(4,self.valuePrecision)),self.doubleValue,self.valueSuffix ?: @""]; }
@end

@interface RadiusSettingsValueStepper : NSControl
@property(nonatomic) double minimum;
@property(nonatomic) double maximum;
@property(nonatomic) double step;
@property(nonatomic) double numericValue;
@property(nonatomic, copy) NSString* valueSuffix;
@property(nonatomic) NSInteger valuePrecision;
@property(nonatomic, strong) NSButton* decrease;
@property(nonatomic, strong) NSButton* increase;
@property(nonatomic, strong) NSTextField* valueLabel;
- (void)updateButtons;
@end
@implementation RadiusSettingsValueStepper
- (BOOL)isAccessibilityElement { return NO; }
- (NSArray*)accessibilityChildren { return self.decrease ? NSAccessibilityUnignoredChildren(@[self.decrease,self.valueLabel,self.increase]) : @[]; }
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame]; if (!self) return nil;
  self.minimum = 0; self.maximum = 100; self.step = 1;
  self.decrease = [NSButton buttonWithTitle:@"A" target:self action:@selector(decrement:)];
  self.increase = [NSButton buttonWithTitle:@"A" target:self action:@selector(increment:)];
  self.decrease.font = [NSFont systemFontOfSize:10 weight:NSFontWeightMedium];
  self.increase.font = [NSFont systemFontOfSize:15 weight:NSFontWeightMedium];
  self.decrease.accessibilityLabel = @"Smaller text"; self.increase.accessibilityLabel = @"Larger text";
  for (NSButton* button in @[self.decrease,self.increase]) {
    button.bordered = NO; button.wantsLayer = YES; button.layer.cornerRadius = 14;
    [self addSubview:button];
  }
  self.valueLabel = [NSTextField labelWithString:@""];
  self.valueLabel.font = [NSFont systemFontOfSize:13]; self.valueLabel.textColor = NSColor.secondaryLabelColor;
  self.valueLabel.alignment = NSTextAlignmentCenter; [self addSubview:self.valueLabel];
  [self updateButtons]; return self;
}
- (void)layout {
  [super layout]; CGFloat y = (self.bounds.size.height-28)/2;
  self.decrease.frame = NSMakeRect(0,y,28,28); self.increase.frame = NSMakeRect(self.bounds.size.width-28,y,28,28);
  self.valueLabel.frame = NSMakeRect(32,y+5,self.bounds.size.width-64,18);
}
- (double)doubleValue { return self.numericValue; }
- (void)setDoubleValue:(double)value { self.numericValue = MAX(self.minimum,MIN(self.maximum,value)); [self updateButtons]; }
- (void)setEnabled:(BOOL)enabled { [super setEnabled:enabled]; [self updateButtons]; }
- (void)updateButtons {
  self.decrease.enabled = self.enabled && self.numericValue > self.minimum;
  self.increase.enabled = self.enabled && self.numericValue < self.maximum;
  [self.effectiveAppearance performAsCurrentDrawingAppearance:^{
    for (NSButton* button in @[self.decrease,self.increase]) button.layer.backgroundColor = [NSColor.labelColor colorWithAlphaComponent:0.06].CGColor;
  }];
  self.valueLabel.stringValue = [NSString stringWithFormat:@"%.*f%@",(int)MAX(0,MIN(4,self.valuePrecision)),self.numericValue,self.valueSuffix ?: @""];
}
- (void)changeValue:(double)delta {
  if (!self.enabled) return;
  double previous = self.doubleValue; self.doubleValue += delta;
  if (previous != self.doubleValue) [self sendAction:self.action to:self.target];
}
- (void)decrement:(id)sender { [self changeValue:-self.step]; }
- (void)increment:(id)sender { [self changeValue:self.step]; }
- (void)viewDidChangeEffectiveAppearance { [super viewDidChangeEffectiveAppearance]; [self updateButtons]; }
@end

// Full-tile selection is shared by illustrated choices (layout, reading presets).
@interface RadiusSettingsPreviewChoice : RadiusSettingsActionButton
@property(nonatomic, strong) NSImage* previewImage;
@property(nonatomic, copy) NSString* badge;
@end
@implementation RadiusSettingsPreviewChoice
- (BOOL)isFlipped { return YES; }
- (void)drawRect:(NSRect)dirtyRect {
  NSRect tile = NSInsetRect(self.bounds,1.5,1.5);
  [[NSColor.controlBackgroundColor colorWithAlphaComponent:self.hovered ? 1 : 0.8] setFill];
  NSBezierPath* outline = [NSBezierPath bezierPathWithRoundedRect:tile xRadius:12 yRadius:12]; [outline fill];
  [(self.state == NSControlStateValueOn ? NSColor.labelColor : [NSColor.labelColor colorWithAlphaComponent:0.10]) setStroke];
  outline.lineWidth = self.state == NSControlStateValueOn ? 2.5 : 0.5; [outline stroke];
  NSRect preview = NSMakeRect((self.bounds.size.width-160)/2,14,160,self.bounds.size.height-52);
  if (self.previewImage) {
    NSSize imageSize = self.previewImage.size;
    CGFloat scale = MIN(preview.size.width/MAX(1,imageSize.width),preview.size.height/MAX(1,imageSize.height));
    NSSize size = NSMakeSize(imageSize.width*scale,imageSize.height*scale);
    NSRect frame = NSMakeRect(NSMidX(preview)-size.width/2,NSMidY(preview)-size.height/2,size.width,size.height);
    [self.previewImage drawInRect:frame fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:self.enabled ? 1 : 0.45 respectFlipped:YES hints:nil];
  }
  NSDictionary* attributes = @{NSFontAttributeName:[NSFont systemFontOfSize:13],NSForegroundColorAttributeName:self.enabled ? NSColor.labelColor : NSColor.secondaryLabelColor};
  NSSize textSize = [self.title sizeWithAttributes:attributes];
  [self.title drawAtPoint:NSMakePoint((self.bounds.size.width-textSize.width)/2,self.bounds.size.height-28) withAttributes:attributes];
  if (self.badge.length) {
    NSDictionary* badgeAttributes = @{NSFontAttributeName:[NSFont systemFontOfSize:11 weight:NSFontWeightMedium],NSForegroundColorAttributeName:NSColor.whiteColor};
    NSSize badgeSize = [self.badge sizeWithAttributes:badgeAttributes];
    NSRect badgeRect = NSMakeRect(self.bounds.size.width-badgeSize.width-24,10,badgeSize.width+14,20);
    [NSColor.blackColor setFill]; [[NSBezierPath bezierPathWithRoundedRect:badgeRect xRadius:10 yRadius:10] fill];
    [self.badge drawAtPoint:NSMakePoint(badgeRect.origin.x+7,badgeRect.origin.y+3) withAttributes:badgeAttributes];
  }
}
@end

@interface RadiusSettingsTextEditor : RadiusSettingsOverlayScrollView
@property(nonatomic, strong) NSTextView* editor;
@end
@implementation RadiusSettingsTextEditor
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (!self) return nil;
  self.wantsLayer = YES; self.layer.cornerRadius = 8; self.layer.masksToBounds = YES;
  self.drawsBackground = YES; self.backgroundColor = [NSColor.labelColor colorWithAlphaComponent:0.04];
  self.hasVerticalScroller = YES; self.autohidesScrollers = YES; self.scrollerStyle = NSScrollerStyleOverlay;
  self.editor = [[NSTextView alloc] initWithFrame:NSMakeRect(0,0,frame.size.width,frame.size.height)];
  self.editor.font = [NSFont systemFontOfSize:13]; self.editor.richText = NO; self.editor.drawsBackground = NO;
  self.editor.textContainerInset = NSMakeSize(6,8); self.editor.verticallyResizable = YES;
  self.editor.autoresizingMask = NSViewWidthSizable; self.editor.textContainer.widthTracksTextView = YES;
  self.documentView = self.editor;
  return self;
}
@end

static NSTextField* RadiusSettingsNote(NSString* text, NSRect frame) {
  NSTextField* note = [NSTextField wrappingLabelWithString:text ?: @""];
  note.font = [NSFont systemFontOfSize:12]; note.textColor = NSColor.secondaryLabelColor;
  note.frame = frame; return note;
}

// The question host is a centered floating card, including a veil over the
// entire settings window. Keep this host independent of the form it contains.
@interface RadiusSettingsCardPanel : NSPanel
@property(nonatomic, strong) NSPanel* veil;
@property(nonatomic, strong) NSMutableArray* parentObservers;
@property(nonatomic, weak) NSWindow* hostWindow;
@property(nonatomic, weak) NSResponder* hostPreviousResponder;
- (void)presentInWindow:(NSWindow*)parent;
- (void)dismissCard;
@end
@implementation RadiusSettingsCardPanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }
- (void)positionCard {
  NSRect parent = self.hostWindow.frame;
  [self.veil setFrame:parent display:YES];
  [self setFrameOrigin:NSMakePoint(NSMidX(parent)-self.frame.size.width/2,NSMidY(parent)-self.frame.size.height/2)];
}
- (void)presentInWindow:(NSWindow*)parent {
  [self dismissCard]; self.hostWindow = parent; self.hostPreviousResponder = parent.firstResponder;
  self.styleMask = NSWindowStyleMaskBorderless; self.opaque = NO;
  self.backgroundColor = NSColor.clearColor; self.hasShadow = YES;
  self.appearance = parent.effectiveAppearance;
  self.contentView.wantsLayer = YES;
  self.contentView.layer.backgroundColor = NSColor.windowBackgroundColor.CGColor;
  self.contentView.layer.cornerRadius = 18; self.contentView.layer.masksToBounds = YES;
  self.veil = [[NSPanel alloc] initWithContentRect:parent.frame styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  self.veil.releasedWhenClosed = NO; self.veil.opaque = NO; self.veil.backgroundColor = NSColor.clearColor;
  self.veil.contentView.wantsLayer = YES; self.veil.contentView.layer.cornerRadius = 12;
  self.veil.contentView.layer.backgroundColor = [NSColor.blackColor colorWithAlphaComponent:0.12].CGColor;
  [parent addChildWindow:self.veil ordered:NSWindowAbove];
  [self.veil addChildWindow:self ordered:NSWindowAbove];
  [self positionCard]; [self.veil orderFront:nil]; [self makeKeyAndOrderFront:nil];
  __weak RadiusSettingsCardPanel* weakSelf = self;
  self.parentObservers = [NSMutableArray array];
  for (NSNotificationName name in @[NSWindowDidMoveNotification,NSWindowDidResizeNotification,NSWindowWillCloseNotification]) {
    id observer = [NSNotificationCenter.defaultCenter addObserverForName:name object:parent queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification* note) {
      if ([note.name isEqual:NSWindowWillCloseNotification]) [weakSelf dismissCard]; else [weakSelf positionCard];
    }];
    [self.parentObservers addObject:observer];
  }
}
- (void)dismissCard {
  BOOL restoreFocus = self.isKeyWindow && NSApp.active && self.hostWindow.visible;
  for (id observer in self.parentObservers) [NSNotificationCenter.defaultCenter removeObserver:observer];
  self.parentObservers = nil;
  [self.parentWindow removeChildWindow:self]; [self orderOut:nil];
  [self.veil.parentWindow removeChildWindow:self.veil]; [self.veil orderOut:nil]; self.veil = nil;
  if (restoreFocus) { [self.hostWindow makeKeyWindow]; if (self.hostPreviousResponder) [self.hostWindow makeFirstResponder:self.hostPreviousResponder]; }
  self.hostWindow = nil; self.hostPreviousResponder = nil;
}
- (void)dealloc {
  for (id observer in _parentObservers) [NSNotificationCenter.defaultCenter removeObserver:observer];
  [_veil.parentWindow removeChildWindow:_veil]; [_veil orderOut:nil];
}
@end

@interface RadiusSettingsQuestionPanel : RadiusSettingsCardPanel
@property(nonatomic, strong) RadiusSettingsTextField* input;
@property(nonatomic, copy) void (^completion)(NSString* value);
- (instancetype)initWithTitle:(NSString*)title message:(NSString*)message placeholder:(NSString*)placeholder confirm:(NSString*)confirm;
@end
@implementation RadiusSettingsQuestionPanel
- (instancetype)initWithTitle:(NSString*)title message:(NSString*)message placeholder:(NSString*)placeholder confirm:(NSString*)confirm {
  CGFloat height = placeholder.length ? 220 : 176;
  self = [super initWithContentRect:NSMakeRect(0,0,400,height) styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskFullSizeContentView backing:NSBackingStoreBuffered defer:NO];
  if (!self) return nil;
  self.titleVisibility = NSWindowTitleHidden; self.titlebarAppearsTransparent = YES;
  self.releasedWhenClosed = NO; self.movable = NO;
  FlippedView* content = [[FlippedView alloc] initWithFrame:NSMakeRect(0,0,400,height)];
  self.contentView = content;
  NSTextField* heading = [NSTextField labelWithString:title];
  heading.font = [NSFont systemFontOfSize:17 weight:NSFontWeightSemibold]; heading.frame = NSMakeRect(24,24,352,24);
  [content addSubview:heading];
  [content addSubview:RadiusSettingsNote(message, NSMakeRect(24,56,352,36))];
  self.input = [[RadiusSettingsTextField alloc] initWithFrame:NSMakeRect(24,100,352,32)];
  self.input.placeholderString = placeholder; self.input.accessibilityLabel = placeholder;
  if (placeholder.length) [content addSubview:self.input];
  RadiusSettingsActionButton* cancel = [RadiusSettingsActionButton buttonWithTitle:@"Cancel" target:self action:@selector(cancelQuestion:)];
  cancel.frame = NSMakeRect(198,height-56,80,28); cancel.keyEquivalent = @"\e"; [content addSubview:cancel];
  RadiusSettingsActionButton* accept = [RadiusSettingsActionButton buttonWithTitle:confirm target:self action:@selector(acceptQuestion:)];
  accept.prominent = YES; accept.frame = NSMakeRect(286,height-56,90,28); accept.keyEquivalent = @"\r"; [content addSubview:accept];
  self.initialFirstResponder = placeholder.length ? (NSView*)self.input : (NSView*)cancel;
  return self;
}
- (void)cancelQuestion:(id)sender { [self dismissCard]; }
- (void)acceptQuestion:(id)sender {
  NSString* value = self.input.stringValue;
  [self dismissCard];
  if (self.completion) self.completion(value);
}
@end

// Form sheets share the normal row renderer. Header starts at (30, 22),
// groups at (20, 46), and the footer has 20-point margins (Fonts reference).
@interface RadiusSettingsFormSheet : NSPanel
@property(nonatomic, strong) FlippedView* body;
- (instancetype)initWithTitle:(NSString*)title size:(NSSize)size;
- (void)presentInWindow:(NSWindow*)parent;
@end
@implementation RadiusSettingsFormSheet
- (instancetype)initWithTitle:(NSString*)title size:(NSSize)size {
  self = [super initWithContentRect:NSMakeRect(0,0,size.width,size.height) styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskFullSizeContentView backing:NSBackingStoreBuffered defer:NO];
  if (!self) return nil;
  self.titleVisibility = NSWindowTitleHidden; self.titlebarAppearsTransparent = YES; self.releasedWhenClosed = NO;
  FlippedView* content = [[FlippedView alloc] initWithFrame:NSMakeRect(0,0,size.width,size.height)]; self.contentView = content;
  NSTextField* heading = [NSTextField labelWithString:title]; heading.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
  heading.frame = NSMakeRect(30,22,size.width-60,18); [content addSubview:heading];
  NSScrollView* scroll = [[RadiusSettingsOverlayScrollView alloc] initWithFrame:NSMakeRect(0,26,size.width,size.height-82)];
  scroll.drawsBackground = NO; scroll.hasVerticalScroller = YES; scroll.autohidesScrollers = YES; scroll.scrollerStyle = NSScrollerStyleOverlay;
  self.body = [[FlippedView alloc] initWithFrame:NSMakeRect(0,0,size.width,size.height-82)]; scroll.documentView = self.body; [content addSubview:scroll];
  RadiusSettingsActionButton* done = [RadiusSettingsActionButton buttonWithTitle:@"Done  ↩" target:self action:@selector(finish:)];
  done.prominent = YES; done.keyEquivalent = @"\r"; done.frame = NSMakeRect(size.width-94,size.height-48,74,28); [content addSubview:done];
  return self;
}
- (void)presentInWindow:(NSWindow*)parent { self.appearance = parent.effectiveAppearance; [parent beginSheet:self completionHandler:nil]; }
- (void)finish:(id)sender { [self.sheetParent endSheet:self]; [self orderOut:nil]; }
- (void)cancelOperation:(id)sender { [self finish:sender]; }
@end
