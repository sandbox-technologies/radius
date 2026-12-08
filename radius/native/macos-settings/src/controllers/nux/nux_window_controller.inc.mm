static NSTextField* RadiusNuxLabel(NSString* string, NSRect frame, NSFont* font, NSColor* color, NSTextAlignment alignment) {
  NSTextField* label = [NSTextField labelWithString:string ?: @""];
  label.frame = frame;
  label.font = font;
  label.textColor = color;
  label.alignment = alignment;
  label.lineBreakMode = NSLineBreakByWordWrapping;
  return label;
}

static void RadiusNuxApplyLightAppearance(NSWindow* window) {
  NSAppearance* lightAppearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
  window.appearance = lightAppearance;
  window.contentView.appearance = lightAppearance;
}

static CGFloat RadiusNuxDegreesToRadians(CGFloat degrees) {
  return degrees * (CGFloat)M_PI / 180.0;
}

static const CGFloat RadiusNuxLargeCardCornerRadius = 16.0;
static const CGFloat RadiusNuxCardCornerRadius = 12.0;
static const CGFloat RadiusNuxRowCardCornerRadius = 8.0;
static const CGFloat RadiusNuxAuthFormWidth = 344.0;
static const NSTimeInterval RadiusNuxIntroBeatDuration = 1.55;
static const NSTimeInterval RadiusNuxInitialAnimationCompletionDelay = 1.10;
static const CFTimeInterval RadiusNuxIntroPixelateOutDuration = 0.22;
static const CFTimeInterval RadiusNuxIntroPixelateInDuration = 0.30;
static const CGFloat RadiusNuxIntroPixelatePeakScale = 10.0;
static const CGFloat RadiusNuxIntroPixelatePeakOpacity = 0.62;
static NSString* const RadiusNuxIntroPixelateFilterName = @"nuxIntroPixelate";
static NSString* const RadiusNuxIntroPixelateScaleKeyPath = @"filters.nuxIntroPixelate.inputScale";

static NSAttributedString* RadiusNuxIntroHeadlineAtIndex(NSUInteger index) {
  switch (index) {
    case 0:
      return RadiusNuxLandingHeadline(@"A new way to ", @"work", 36.0, NSColor.whiteColor);
    case 1:
      return RadiusNuxLandingHeadline(@"Everything you need, just ", @"one tab away", 36.0, NSColor.whiteColor);
    default:
      return RadiusNuxLandingHeadline(@"Your browser is now your ", @"IDE", 36.0, NSColor.whiteColor);
  }
}

static BOOL RadiusNuxInstallIntroPixelateFilter(NSTextField* headline, CGFloat scale) {
  if (!headline) return NO;
  CIFilter* filter = [CIFilter filterWithName:@"CIPixellate"];
  if (!filter) return NO;

  [filter setDefaults];
  filter.name = RadiusNuxIntroPixelateFilterName;
  [filter setValue:@(scale) forKey:kCIInputScaleKey];
  [filter setValue:[CIVector vectorWithX:NSMidX(headline.bounds) Y:NSMidY(headline.bounds)] forKey:kCIInputCenterKey];

  headline.wantsLayer = YES;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  headline.layer.filters = @[ filter ];
  [headline.layer setValue:@(scale) forKeyPath:RadiusNuxIntroPixelateScaleKeyPath];
  [CATransaction commit];
  return YES;
}

static void RadiusNuxClearIntroPixelateFilter(NSTextField* headline) {
  if (!headline.layer) return;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  headline.layer.filters = @[];
  [CATransaction commit];
}

#import "nux_unboxing.inc.mm"

typedef struct {
  NSRect titleFrame;
  NSRect hintFrame;
  NSRect emailFrame;
  NSRect passwordFrame;
  NSRect confirmFrame;
  NSRect submitFrame;
  NSRect dividerLeftFrame;
  NSRect dividerLabelFrame;
  NSRect dividerRightFrame;
  NSRect googleFrame;
  NSRect githubFrame;
  NSRect switchPromptFrame;
  NSRect switchButtonFrame;
  NSRect errorFrame;
} RadiusNuxAuthLayoutMetrics;

static NSString* RadiusNuxAuthTitleText(BOOL signupMode) {
  return signupMode ? @"Create an account" : @"Sign in";
}

static NSString* RadiusNuxAuthSubmitText(BOOL signupMode, BOOL busy) {
  if (busy) return signupMode ? @"Creating account..." : @"Signing in...";
  return signupMode ? @"Create an account" : @"Sign in";
}

static NSString* RadiusNuxAuthVerificationSubmitText(BOOL busy) {
  return busy ? @"Verifying..." : @"Verify email";
}

static NSString* RadiusNuxAuthSwitchPromptText(BOOL signupMode) {
  return signupMode ? @"Already have an account?" : @"Don't have an account?";
}

static NSString* RadiusNuxAuthSwitchActionText(BOOL signupMode) {
  return signupMode ? @"Sign in" : @"Create an account";
}

static NSString* RadiusNuxAuthVerificationBackText(BOOL signupMode) {
  return signupMode ? @"Back to create account" : @"Back to sign in";
}

static BOOL RadiusNuxAuthIsVerificationStep(NSString* authStep) {
  return [authStep isEqualToString:@"verify-email"];
}

static RadiusNuxAuthLayoutMetrics RadiusNuxAuthLayoutForPane(NSRect paneBounds, BOOL signupMode) {
  RadiusNuxAuthLayoutMetrics metrics = {};

  CGFloat formX = floor((NSWidth(paneBounds) - RadiusNuxAuthFormWidth) / 2.0);
  CGFloat y = floor((NSHeight(paneBounds) - (signupMode ? 428.0 : 360.0)) / 2.0);

  metrics.titleFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, 34.0);
  y += 54.0;

  metrics.emailFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, 56.0);
  y += 68.0;

  metrics.passwordFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, 56.0);
  y += 68.0;

  metrics.confirmFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, signupMode ? 56.0 : 0.0);
  if (signupMode) y += 68.0;

  metrics.submitFrame = NSMakeRect(formX, y + 4.0, RadiusNuxAuthFormWidth, 40.0);
  y += 52.0;

  // Fixed slot between the submit button and the OR divider so errors never
  // shift the social buttons or switch row when they appear. Four lines at
  // 13pt — the account-exists message with a long email needs the room.
  metrics.errorFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, 64.0);
  y += 72.0;

  CGFloat dividerLabelWidth = 28.0;
  CGFloat dividerGap = 12.0;
  CGFloat dividerLineWidth = floor((RadiusNuxAuthFormWidth - dividerLabelWidth - dividerGap * 2.0) / 2.0);
  metrics.dividerLeftFrame = NSMakeRect(formX, y + 8.0, dividerLineWidth, 1.0);
  metrics.dividerLabelFrame = NSMakeRect(formX + dividerLineWidth + dividerGap, y, dividerLabelWidth, 16.0);
  metrics.dividerRightFrame = NSMakeRect(formX + dividerLineWidth + dividerGap + dividerLabelWidth + dividerGap, y + 8.0, dividerLineWidth, 1.0);
  y += 28.0;

  metrics.googleFrame = NSMakeRect(formX, y, (RadiusNuxAuthFormWidth - 10.0) / 2.0, 40.0);
  metrics.githubFrame = NSMakeRect(formX + (RadiusNuxAuthFormWidth + 10.0) / 2.0, y, (RadiusNuxAuthFormWidth - 10.0) / 2.0, 40.0);
  y += 56.0;

  NSFont* switchFont = RadiusNuxSansFont(14.0, NSFontWeightRegular);
  NSDictionary* switchAttributes = @{NSFontAttributeName : switchFont};
  NSString* promptText = RadiusNuxAuthSwitchPromptText(signupMode);
  NSString* actionText = RadiusNuxAuthSwitchActionText(signupMode);
  CGFloat promptWidth = ceil([promptText sizeWithAttributes:switchAttributes].width) + 8.0;
  CGFloat actionWidth = ceil([actionText sizeWithAttributes:switchAttributes].width) + 4.0;
  CGFloat switchTotalWidth = promptWidth + 4.0 + actionWidth;
  CGFloat switchX = formX + floor((RadiusNuxAuthFormWidth - switchTotalWidth) / 2.0);
  metrics.switchPromptFrame = NSMakeRect(switchX, y, promptWidth, 20.0);
  metrics.switchButtonFrame = NSMakeRect(switchX + promptWidth + 4.0, y - 1.0, actionWidth + 2.0, 22.0);

  return metrics;
}

static RadiusNuxAuthLayoutMetrics RadiusNuxAuthVerificationLayoutForPane(NSRect paneBounds) {
  RadiusNuxAuthLayoutMetrics metrics = {};

  CGFloat formX = floor((NSWidth(paneBounds) - RadiusNuxAuthFormWidth) / 2.0);
  CGFloat y = floor((NSHeight(paneBounds) - 256.0) / 2.0);

  metrics.titleFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, 34.0);
  y += 48.0;

  metrics.hintFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, 48.0);
  y += 64.0;

  metrics.emailFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, 56.0);
  y += 72.0;

  metrics.submitFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, 40.0);
  y += 54.0;

  metrics.switchButtonFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, 24.0);
  y += 36.0;

  metrics.errorFrame = NSMakeRect(formX, y, RadiusNuxAuthFormWidth, 58.0);
  return metrics;
}

static NSSize RadiusNuxImagePixelSize(NSImage* image) {
  if (!image) return NSZeroSize;
  CGImageRef cgImage = [image CGImageForProposedRect:NULL context:nil hints:nil];
  if (cgImage) {
    return NSMakeSize((CGFloat)CGImageGetWidth(cgImage), (CGFloat)CGImageGetHeight(cgImage));
  }
  return image.size;
}

static NSRect RadiusNuxAspectFitRect(NSSize imageSize, NSRect containerRect) {
  if (imageSize.width <= 0.0 || imageSize.height <= 0.0 || NSWidth(containerRect) <= 0.0 || NSHeight(containerRect) <= 0.0) {
    return containerRect;
  }

  CGFloat imageAspect = imageSize.width / imageSize.height;
  CGFloat containerAspect = NSWidth(containerRect) / NSHeight(containerRect);
  CGFloat width = NSWidth(containerRect);
  CGFloat height = NSHeight(containerRect);
  if (imageAspect > containerAspect) {
    height = width / imageAspect;
  } else {
    width = height * imageAspect;
  }

  return NSMakeRect(NSMidX(containerRect) - width / 2.0, NSMidY(containerRect) - height / 2.0, width, height);
}

static NSRect RadiusNuxIntegralRect(NSRect rect) {
  return NSMakeRect(floor(NSMinX(rect)), floor(NSMinY(rect)), ceil(NSWidth(rect)), ceil(NSHeight(rect)));
}

static NSRect RadiusNuxCenteredIntegralRect(NSRect bounds, CGFloat width, CGFloat height) {
  return RadiusNuxIntegralRect(NSMakeRect(NSMidX(bounds) - width / 2.0,
    NSMidY(bounds) - height / 2.0,
    width,
    height));
}

static NSRect RadiusNuxImageFrameForVisibleAnchor(NSSize imageSize, NSRect visibleBounds, NSRect targetVisibleRect) {
  if (imageSize.width <= 0.0 || imageSize.height <= 0.0 || NSWidth(visibleBounds) <= 0.0 || NSWidth(targetVisibleRect) <= 0.0) {
    return targetVisibleRect;
  }

  CGFloat scale = NSWidth(targetVisibleRect) / NSWidth(visibleBounds);
  CGFloat x = NSMidX(targetVisibleRect) - NSMidX(visibleBounds) * scale;
  CGFloat y = NSMaxY(targetVisibleRect) - NSMaxY(visibleBounds) * scale;
  return NSMakeRect(x, y, imageSize.width * scale, imageSize.height * scale);
}

static NSRect RadiusNuxWelcomeClosedLetterContainerFrame(NSRect bounds) {
  return NSMakeRect(NSMidX(bounds) - 285.0, 195.0, 570.0, 322.0);
}

static NSRect RadiusNuxWelcomeClosedLetterFrame(NSRect bounds, NSImage* letter) {
  return RadiusNuxAspectFitRect(RadiusNuxImagePixelSize(letter), RadiusNuxWelcomeClosedLetterContainerFrame(bounds));
}

static NSRect RadiusNuxOpenCardHintFrameForLetterFrame(NSRect letterFrame) {
  const CGFloat hintWidth = 360.0;
  const CGFloat hintHeight = 44.0;
  const CGFloat hintGap = 16.0;
  return NSMakeRect(floor(NSMidX(letterFrame) - hintWidth / 2.0),
    floor(NSMinY(letterFrame) - hintHeight - hintGap),
    hintWidth,
    hintHeight);
}

static NSRect RadiusNuxCardOpeningVisibleBounds(NSString* framePath, NSImage* image) {
  (void)framePath;
  NSSize imageSize = RadiusNuxImagePixelSize(image);
  return NSMakeRect(0.0, 0.0, imageSize.width, imageSize.height);
}

static NSRect RadiusNuxWelcomePreviewLetterFrame(NSRect bounds, NSImage* letter, NSString* previewFramePath, NSImage* previewFrame) {
  NSRect closedLetterFrame = RadiusNuxWelcomeClosedLetterFrame(bounds, letter);
  if (!previewFrame) return closedLetterFrame;

  NSRect targetEnvelopeRect = closedLetterFrame;
  return RadiusNuxImageFrameForVisibleAnchor(RadiusNuxImagePixelSize(previewFrame),
    RadiusNuxCardOpeningVisibleBounds(previewFramePath, previewFrame),
    targetEnvelopeRect);
}

static NSRect RadiusNuxAuthEnvelopeFrame(NSRect bounds, NSImage* letter) {
  NSSize letterSize = RadiusNuxImagePixelSize(letter);
  CGFloat envelopeWidth = MIN(MAX(NSWidth(bounds) * 0.5, 340.0), 680.0);
  CGFloat envelopeHeight = letterSize.width > 0.0 ? envelopeWidth * (letterSize.height / letterSize.width) : envelopeWidth * 0.72;
  CGFloat envelopeX = floor(NSWidth(bounds) * 0.78 - envelopeWidth / 2.0);
  CGFloat envelopeY = floor(NSHeight(bounds) * 0.5 - envelopeHeight * 0.48);
  NSRect envelopeFrame = NSMakeRect(envelopeX, envelopeY, envelopeWidth, envelopeHeight);
  return envelopeFrame;
}

@interface RadiusNuxWelcomeLetterView : NSImageView
@property(nonatomic, strong) NSTrackingArea* trackingArea;
@property(nonatomic, strong) NSImage* closedImage;
@property(nonatomic, strong) NSImage* hoverImage;
@property(nonatomic, assign) NSRect closedFrame;
@property(nonatomic, assign) NSRect hoverFrame;
@property(nonatomic, weak) id clickTarget;
@property(nonatomic, assign) SEL clickAction;
@property(nonatomic, assign) BOOL previewOpen;
- (instancetype)initWithFrame:(NSRect)frame
                   hoverFrame:(NSRect)hoverFrame
                  closedImage:(NSImage*)closedImage
                   hoverImage:(NSImage*)hoverImage
                       target:(id)target
                       action:(SEL)action;
- (void)setPreviewOpen:(BOOL)previewOpen;
@end

@implementation RadiusNuxWelcomeLetterView

- (void)setClickTarget:(id)clickTarget {
  _clickTarget = clickTarget;
  [self.window invalidateCursorRectsForView:self];
}

- (void)setClickAction:(SEL)clickAction {
  _clickAction = clickAction;
  [self.window invalidateCursorRectsForView:self];
}

- (BOOL)acceptsFirstMouse:(NSEvent*)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (instancetype)initWithFrame:(NSRect)frame
                   hoverFrame:(NSRect)hoverFrame
                  closedImage:(NSImage*)closedImage
                   hoverImage:(NSImage*)hoverImage
                       target:(id)target
                       action:(SEL)action {
  self = [super initWithFrame:frame];
  if (self) {
    self.closedFrame = frame;
    self.hoverFrame = hoverFrame;
    self.closedImage = closedImage;
    self.hoverImage = hoverImage;
    self.clickTarget = target;
    self.clickAction = action;
    self.image = closedImage;
    self.imageScaling = NSImageScaleAxesIndependently;
    self.wantsLayer = YES;
    self.layer.minificationFilter = kCAFilterTrilinear;
    self.layer.magnificationFilter = kCAFilterLinear;
    self.layer.allowsEdgeAntialiasing = YES;
  }
  return self;
}

- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (self.trackingArea) {
    [self removeTrackingArea:self.trackingArea];
  }
  self.trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds
                                                   options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
                                                     owner:self
                                                  userInfo:nil];
  [self addTrackingArea:self.trackingArea];
}

- (void)resetCursorRects {
  [super resetCursorRects];
  if (self.clickTarget && self.clickAction) {
    [self addCursorRect:self.bounds cursor:NSCursor.pointingHandCursor];
  }
}

- (void)mouseEntered:(NSEvent*)event {
  (void)event;
  [self setPreviewOpen:YES];
}

- (void)mouseExited:(NSEvent*)event {
  (void)event;
  [self setPreviewOpen:NO];
}

- (void)mouseDown:(NSEvent*)event {
  (void)event;
  if (self.clickTarget && self.clickAction) {
    [NSApp sendAction:self.clickAction to:self.clickTarget from:self];
  }
}

- (void)setPreviewOpen:(BOOL)previewOpen {
  BOOL nextPreviewOpen = previewOpen && self.hoverImage != nil;

  if (!nextPreviewOpen && !_previewOpen && self.hoverImage == nil) {
    self.image = self.closedImage;
    self.layer.opacity = 0.98;
    self.needsDisplay = YES;
    return;
  }

  _previewOpen = nextPreviewOpen;
  self.frame = _previewOpen ? self.hoverFrame : self.closedFrame;
  self.image = _previewOpen ? self.hoverImage : self.closedImage;
  self.layer.opacity = _previewOpen ? 1.0 : 0.98;
  self.needsDisplay = YES;
}

@end

@interface RadiusNuxOpenCardHintButton : NSButton
@property(nonatomic, strong) NSTrackingArea* trackingArea;
@property(nonatomic, weak) RadiusNuxWelcomeLetterView* previewView;
@end

@implementation RadiusNuxOpenCardHintButton

- (BOOL)isFlipped {
  return YES;
}

- (BOOL)acceptsFirstMouse:(NSEvent*)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (instancetype)initWithFrame:(NSRect)frame target:(id)target action:(SEL)action {
  self = [super initWithFrame:frame];
  if (self) {
    self.target = target;
    self.action = action;
    self.bordered = NO;
    self.title = @"";
    self.focusRingType = NSFocusRingTypeNone;
    self.wantsLayer = YES;
    self.layer.opacity = 0.92;
  }
  return self;
}

- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (self.trackingArea) {
    [self removeTrackingArea:self.trackingArea];
  }
  self.trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds
                                                   options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
                                                     owner:self
                                                  userInfo:nil];
  [self addTrackingArea:self.trackingArea];
}

- (void)resetCursorRects {
  [super resetCursorRects];
  [self addCursorRect:self.bounds cursor:NSCursor.pointingHandCursor];
}

- (void)mouseEntered:(NSEvent*)event {
  (void)event;
  [self.previewView setPreviewOpen:YES];
}

- (void)mouseExited:(NSEvent*)event {
  (void)event;
  [self.previewView setPreviewOpen:NO];
}

- (void)drawRect:(NSRect)dirtyRect {
  (void)dirtyRect;

  NSString* text = @"CLICK TO OPEN";
  NSMutableParagraphStyle* style = [[NSMutableParagraphStyle alloc] init];
  style.alignment = NSTextAlignmentCenter;
  NSDictionary* attributes = @{
    NSFontAttributeName : RadiusNuxDisplayFont(28.0, NSFontWeightSemibold),
    NSForegroundColorAttributeName : NSColor.whiteColor,
    NSParagraphStyleAttributeName : style,
  };
  [text drawInRect:NSMakeRect(0.0, 0.0, NSWidth(self.bounds), 40.0) withAttributes:attributes];
}

@end

@interface RadiusNuxDismissibleScrimView : ModalScrimView
@property(nonatomic, weak) id dismissalTarget;
@property(nonatomic, assign) SEL dismissalAction;
@end

@implementation RadiusNuxDismissibleScrimView

- (void)mouseDown:(NSEvent*)event {
  (void)event;
  if (!self.dismissalTarget || !self.dismissalAction) return;
  [NSApp sendAction:self.dismissalAction to:self.dismissalTarget from:self];
}

@end

@interface RadiusNuxDestructiveActionButton : NSButton
@property(nonatomic, strong) NSTrackingArea* trackingArea;
@property(nonatomic, assign) BOOL hoveringAction;
- (instancetype)initWithFrame:(NSRect)frame
                        title:(NSString*)title
                       target:(id)target
                       action:(SEL)action;
@end

@implementation RadiusNuxDestructiveActionButton

- (BOOL)acceptsFirstMouse:(NSEvent*)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (instancetype)initWithFrame:(NSRect)frame
                        title:(NSString*)title
                       target:(id)target
                       action:(SEL)action {
  self = [super initWithFrame:frame];
  if (self) {
    self.title = title ?: @"";
    self.target = target;
    self.action = action;
    self.bordered = NO;
    self.focusRingType = NSFocusRingTypeNone;
    self.font = RadiusNuxSansFont(15.0, NSFontWeightRegular);
    self.wantsLayer = YES;
    self.layer.cornerRadius = 8.0;
    [self setButtonType:NSButtonTypeMomentaryChange];
    [self updateAppearance];
  }
  return self;
}

- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (self.trackingArea) {
    [self removeTrackingArea:self.trackingArea];
  }
  self.trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds
                                                   options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
                                                     owner:self
                                                  userInfo:nil];
  [self addTrackingArea:self.trackingArea];
}

- (void)resetCursorRects {
  [super resetCursorRects];
  [self addCursorRect:self.bounds cursor:NSCursor.pointingHandCursor];
}

- (void)mouseEntered:(NSEvent*)event {
  (void)event;
  self.hoveringAction = YES;
  [self updateAppearance];
}

- (void)mouseExited:(NSEvent*)event {
  (void)event;
  self.hoveringAction = NO;
  [self updateAppearance];
}

- (void)setHighlighted:(BOOL)highlighted {
  [super setHighlighted:highlighted];
  [self updateAppearance];
}

- (void)updateAppearance {
  NSColor* backgroundColor = HexColor(0xFDEBEC);
  NSColor* titleColor = HexColor(0xC43C47);
  if (self.highlighted) {
    backgroundColor = HexColor(0xA92F39);
    titleColor = NSColor.whiteColor;
  } else if (self.hoveringAction) {
    backgroundColor = HexColor(0xC43C47);
    titleColor = NSColor.whiteColor;
  }

  self.layer.backgroundColor = backgroundColor.CGColor;
  self.contentTintColor = titleColor;
  SettingsApplyButtonTitleColor(self, titleColor);
}

@end

@interface RadiusNuxNavigationArrowButton : NSButton
@property(nonatomic, strong) NSTrackingArea* trackingArea;
@property(nonatomic, strong) NSImage* arrowImage;
@property(nonatomic, assign) BOOL hoveringArrow;
@property(nonatomic, assign) BOOL pointsBackward;
- (instancetype)initWithFrame:(NSRect)frame
                   arrowImage:(NSImage*)arrowImage
               pointsBackward:(BOOL)pointsBackward
                       target:(id)target
                       action:(SEL)action;
@end

@implementation RadiusNuxNavigationArrowButton

- (BOOL)isFlipped {
  return YES;
}

- (BOOL)acceptsFirstMouse:(NSEvent*)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (instancetype)initWithFrame:(NSRect)frame
                   arrowImage:(NSImage*)arrowImage
               pointsBackward:(BOOL)pointsBackward
                       target:(id)target
                       action:(SEL)action {
  self = [super initWithFrame:frame];
  if (self) {
    self.arrowImage = arrowImage;
    self.pointsBackward = pointsBackward;
    self.target = target;
    self.action = action;
    self.bordered = NO;
    self.title = @"";
    self.toolTip = pointsBackward ? @"Back" : @"Next";
    self.focusRingType = NSFocusRingTypeNone;
    self.wantsLayer = YES;
    [self setButtonType:NSButtonTypeMomentaryChange];
    [self setAccessibilityLabel:(pointsBackward ? @"Back" : @"Next")];
  }
  return self;
}

- (void)setEnabled:(BOOL)enabled {
  [super setEnabled:enabled];
  if (!enabled) {
    self.hoveringArrow = NO;
  }
  self.needsDisplay = YES;
  [self.window invalidateCursorRectsForView:self];
}

- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (self.trackingArea) {
    [self removeTrackingArea:self.trackingArea];
  }
  self.trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds
                                                   options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
                                                     owner:self
                                                  userInfo:nil];
  [self addTrackingArea:self.trackingArea];
}

- (void)resetCursorRects {
  [super resetCursorRects];
  [self addCursorRect:self.bounds cursor:(self.enabled ? NSCursor.pointingHandCursor : NSCursor.arrowCursor)];
}

- (void)mouseEntered:(NSEvent*)event {
  (void)event;
  if (!self.enabled) return;
  self.hoveringArrow = YES;
  self.needsDisplay = YES;
}

- (void)mouseExited:(NSEvent*)event {
  (void)event;
  self.hoveringArrow = NO;
  self.needsDisplay = YES;
}

- (void)drawRect:(NSRect)dirtyRect {
  (void)dirtyRect;
  if (!self.arrowImage) return;

  NSRect bounds = self.bounds;
  NSRect imageRect = RadiusNuxAspectFitRect(RadiusNuxImagePixelSize(self.arrowImage), NSInsetRect(bounds, 18.0, 3.0));
  CGFloat pressOffset = self.highlighted ? 1.0 : 0.0;
  imageRect.origin.y += pressOffset;

  NSShadow* shadow = [[NSShadow alloc] init];
  shadow.shadowColor = [[NSColor blackColor] colorWithAlphaComponent:(self.enabled ? (self.hoveringArrow ? 0.36 : 0.24) : 0.12)];
  shadow.shadowOffset = NSMakeSize(0.0, -2.0);
  shadow.shadowBlurRadius = (self.enabled ? (self.hoveringArrow ? 10.0 : 7.0) : 5.0);
  CGFloat fraction = self.enabled ? (self.highlighted ? 0.82 : (self.hoveringArrow ? 1.0 : 0.92)) : 0.28;

  [NSGraphicsContext saveGraphicsState];
  [shadow set];
  if (self.pointsBackward) {
    NSAffineTransform* transform = [NSAffineTransform transform];
    [transform translateXBy:NSMidX(imageRect) yBy:NSMidY(imageRect)];
    [transform scaleXBy:-1.0 yBy:1.0];
    [transform translateXBy:-NSMidX(imageRect) yBy:-NSMidY(imageRect)];
    [transform concat];
  }
  [self.arrowImage drawInRect:imageRect
                     fromRect:NSMakeRect(0.0, 0.0, self.arrowImage.size.width, self.arrowImage.size.height)
                    operation:NSCompositingOperationSourceOver
                     fraction:fraction
               respectFlipped:YES
                        hints:@{NSImageHintInterpolation : @(NSImageInterpolationHigh)}];
  [NSGraphicsContext restoreGraphicsState];
}

@end

static NSColor* RadiusNuxSubscriptionLogoPlateColor(NSString* logoId) {
  if ([logoId isEqualToString:@"claude"]) {
    return HexColor(0xFFE0CF);
  }
  if ([logoId isEqualToString:@"github-copilot"]) {
    return HexColor(0xDDEBFF);
  }
  return HexColor(0xE2E6FF);
}

static void RadiusNuxDrawAgentLogo(NSString* logoId, NSRect plateRect) {
  NSString* normalizedLogoId = logoId ?: @"codex";
  NSBezierPath* plate = [NSBezierPath bezierPathWithRoundedRect:plateRect xRadius:14.0 yRadius:14.0];
  [RadiusNuxSubscriptionLogoPlateColor(normalizedLogoId) setFill];
  [plate fill];
  [[[NSColor whiteColor] colorWithAlphaComponent:0.72] setStroke];
  plate.lineWidth = 1.0;
  [plate stroke];

  NSImage* image = AgentLogoImage(normalizedLogoId);
  if (!image) return;

  NSRect logoRect = NSInsetRect(plateRect, 12.0, 12.0);
  NSSize imageSize = image.size;
  if (imageSize.width <= 0.0 || imageSize.height <= 0.0) {
    imageSize = NSMakeSize(24.0, 24.0);
  }
  logoRect = RadiusNuxAspectFitRect(imageSize, logoRect);
  [image drawInRect:logoRect
           fromRect:NSMakeRect(0.0, 0.0, imageSize.width, imageSize.height)
          operation:NSCompositingOperationSourceOver
           fraction:1.0
     respectFlipped:YES
              hints:@{NSImageHintInterpolation : @(NSImageInterpolationHigh)}];
}

static NSArray<NSDictionary<NSString*, NSString*>*>* RadiusNuxLegacyProviderLookupRows(void) {
  return @[
    @{@"provider" : @"codex-cli", @"logo" : @"codex", @"label" : @"Codex", @"subtitle" : @"Account"},
    @{@"provider" : @"claude-oauth", @"logo" : @"claude", @"label" : @"Claude", @"subtitle" : @"Account"},
    @{@"provider" : @"openai-codex", @"logo" : @"codex", @"label" : @"Codex", @"subtitle" : @"Subscription"},
    @{@"provider" : @"github-copilot", @"logo" : @"github-copilot", @"label" : @"Copilot", @"subtitle" : @"Subscription"},
    @{@"provider" : @"anthropic", @"logo" : @"anthropic", @"label" : @"Anthropic", @"subtitle" : @"API key"},
    @{@"provider" : @"openai", @"logo" : @"openai", @"label" : @"OpenAI", @"subtitle" : @"API key"},
    @{@"provider" : @"deepseek", @"logo" : @"deepseek", @"label" : @"DeepSeek", @"subtitle" : @"API key"},
    @{@"provider" : @"google", @"logo" : @"gemini", @"label" : @"Gemini", @"subtitle" : @"API key"},
    @{@"provider" : @"mistral", @"logo" : @"mistral", @"label" : @"Mistral", @"subtitle" : @"API key"},
    @{@"provider" : @"xai", @"logo" : @"xai", @"label" : @"xAI", @"subtitle" : @"API key"},
    @{@"provider" : @"openrouter", @"logo" : @"openrouter", @"label" : @"OpenRouter", @"subtitle" : @"API key"},
    @{@"provider" : @"vercel-ai-gateway", @"logo" : @"vercel", @"label" : @"Vercel", @"subtitle" : @"API key"},
    @{@"provider" : @"zai", @"logo" : @"zai", @"label" : @"ZAI", @"subtitle" : @"API key"},
    @{@"provider" : @"kimi-coding", @"logo" : @"kimi", @"label" : @"Kimi", @"subtitle" : @"API key"},
    @{@"provider" : @"moonshotai", @"logo" : @"moonshot", @"label" : @"Moonshot", @"subtitle" : @"API key"},
    @{@"provider" : @"minimax", @"logo" : @"minimax", @"label" : @"MiniMax", @"subtitle" : @"API key"},
  ];
}

static NSArray<NSDictionary<NSString*, NSString*>*>* RadiusNuxProviderLookupRows(void) {
  return RadiusNuxLegacyProviderLookupRows();
}

static NSString* RadiusNuxProviderLabelForId(NSString* providerId) {
  NSString* normalizedProviderId = providerId ?: @"";
  for (NSDictionary<NSString*, NSString*>* provider in RadiusNuxProviderLookupRows()) {
    if ([provider[@"provider"] isEqualToString:normalizedProviderId]) {
      return provider[@"label"] ?: @"provider";
    }
  }
  return @"provider";
}

static NSString* RadiusNuxProviderLogoForId(NSString* providerId) {
  NSString* normalizedProviderId = providerId ?: @"";
  for (NSDictionary<NSString*, NSString*>* provider in RadiusNuxProviderLookupRows()) {
    if ([provider[@"provider"] isEqualToString:normalizedProviderId]) {
      return provider[@"logo"] ?: @"codex";
    }
  }
  return @"codex";
}

@interface RadiusNuxSubscriptionLogoView : NSView
@property(nonatomic, copy) NSString* logoId;
- (instancetype)initWithFrame:(NSRect)frame logoId:(NSString*)logoId;
@end

@implementation RadiusNuxSubscriptionLogoView

- (BOOL)isFlipped {
  return YES;
}

- (instancetype)initWithFrame:(NSRect)frame logoId:(NSString*)logoId {
  self = [super initWithFrame:frame];
  if (self) {
    self.logoId = logoId ?: @"codex";
  }
  return self;
}

- (void)drawRect:(NSRect)dirtyRect {
  (void)dirtyRect;
  RadiusNuxDrawAgentLogo(self.logoId, self.bounds);
}

@end

@interface RadiusNuxSubscriptionOptionButton : NSButton
@property(nonatomic, strong) NSTrackingArea* trackingArea;
@property(nonatomic, copy) NSString* logoId;
@property(nonatomic, copy) NSString* subtitle;
@property(nonatomic, assign) BOOL hoveringOption;
@property(nonatomic, assign) BOOL agentSelected;
- (instancetype)initWithFrame:(NSRect)frame
                        title:(NSString*)title
                     subtitle:(NSString*)subtitle
                       logoId:(NSString*)logoId
                       target:(id)target
                       action:(SEL)action;
@end

@implementation RadiusNuxSubscriptionOptionButton

- (BOOL)isFlipped {
  return YES;
}

- (BOOL)acceptsFirstMouse:(NSEvent*)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (instancetype)initWithFrame:(NSRect)frame
                        title:(NSString*)title
                     subtitle:(NSString*)subtitle
                       logoId:(NSString*)logoId
                       target:(id)target
                       action:(SEL)action {
  self = [super initWithFrame:frame];
  if (self) {
    self.title = title ?: @"";
    self.subtitle = subtitle ?: @"";
    self.logoId = logoId ?: @"codex";
    self.target = target;
    self.action = action;
    self.bordered = NO;
    self.focusRingType = NSFocusRingTypeNone;
    [self setButtonType:NSButtonTypeMomentaryChange];
    self.wantsLayer = YES;
    self.layer.shadowColor = [NSColor clearColor].CGColor;
    self.layer.shadowOpacity = 0.0;
    self.layer.shadowRadius = 0.0;
    self.layer.shadowOffset = NSMakeSize(0.0, 0.0);
  }
  return self;
}

- (void)setAgentSelected:(BOOL)agentSelected {
  if (_agentSelected == agentSelected) return;
  _agentSelected = agentSelected;
  self.needsDisplay = YES;
}

- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (self.trackingArea) {
    [self removeTrackingArea:self.trackingArea];
  }
  self.trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds
                                                   options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
                                                     owner:self
                                                  userInfo:nil];
  [self addTrackingArea:self.trackingArea];
}

- (void)resetCursorRects {
  [super resetCursorRects];
  [self addCursorRect:self.bounds cursor:NSCursor.pointingHandCursor];
}

- (void)mouseEntered:(NSEvent*)event {
  if (!ViewOwnsCurrentHitForEvent(self, event)) return;
  self.hoveringOption = YES;
  self.needsDisplay = YES;
}

- (void)mouseExited:(NSEvent*)event {
  (void)event;
  self.hoveringOption = NO;
  self.needsDisplay = YES;
}

- (void)drawRect:(NSRect)dirtyRect {
  (void)dirtyRect;
  NSRect bounds = self.bounds;
  NSBezierPath* background = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(bounds, 0.5, 0.5) xRadius:RadiusNuxRowCardCornerRadius yRadius:RadiusNuxRowCardCornerRadius];
  NSColor* fill = self.agentSelected ? HexColor(0xF1F4F8) : HexColor(0xF5F5F6);
  [fill setFill];
  [background fill];

  if (self.agentSelected) {
    [HexColor(0xC7D2E2) setStroke];
    background.lineWidth = 1.0;
    [background stroke];
  }

  NSRect selectorRect = NSMakeRect(NSWidth(bounds) - 52.0, 34.0, 24.0, 24.0);
  NSBezierPath* selectorRing = [NSBezierPath bezierPathWithOvalInRect:selectorRect];
  [NSColor.whiteColor setFill];
  [selectorRing fill];
  [(self.agentSelected ? HexColor(0x1D1D1F) : HexColor(0xB9BDC3)) setStroke];
  selectorRing.lineWidth = 1.5;
  [selectorRing stroke];
  if (self.agentSelected) {
    NSBezierPath* selectorDot = [NSBezierPath bezierPathWithOvalInRect:NSMakeRect(NSMinX(selectorRect) + 7.0, NSMinY(selectorRect) + 7.0, 10.0, 10.0)];
    [HexColor(0x1D1D1F) setFill];
    [selectorDot fill];
  }

  NSDictionary* titleAttributes = @{
    NSFontAttributeName : RadiusNuxSansFont(17.0, NSFontWeightSemibold),
    NSForegroundColorAttributeName : HexColor(0x303033),
  };
  [self.title drawInRect:NSMakeRect(82.0, 26.0, NSWidth(bounds) - 128.0, 23.0)
          withAttributes:titleAttributes];

  if (self.subtitle.length > 0) {
    NSDictionary* subtitleAttributes = @{
      NSFontAttributeName : RadiusNuxSansFont(14.0, NSFontWeightMedium),
      NSForegroundColorAttributeName : [NSColor secondaryLabelColor],
    };
    [self.subtitle drawInRect:NSMakeRect(82.0, 50.0, NSWidth(bounds) - 128.0, 20.0)
               withAttributes:subtitleAttributes];
  }

  RadiusNuxDrawAgentLogo(self.logoId, NSMakeRect(14.0, 16.0, 60.0, 60.0));
}

@end

@interface RadiusNuxDefaultBrowserOptionButton : NSButton
@property(nonatomic, strong) NSTrackingArea* trackingArea;
@property(nonatomic, copy) NSString* optionTitle;
@property(nonatomic, assign) BOOL choiceSelected;
- (instancetype)initWithFrame:(NSRect)frame
                        title:(NSString*)title
                       target:(id)target
                       action:(SEL)action;
@end

@implementation RadiusNuxDefaultBrowserOptionButton

- (BOOL)isFlipped {
  return YES;
}

- (BOOL)acceptsFirstMouse:(NSEvent*)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (instancetype)initWithFrame:(NSRect)frame
                        title:(NSString*)title
                       target:(id)target
                       action:(SEL)action {
  self = [super initWithFrame:frame];
  if (self) {
    self.title = @"";
    self.target = target;
    self.action = action;
    self.bordered = NO;
    self.focusRingType = NSFocusRingTypeNone;
    [self setButtonType:NSButtonTypeMomentaryChange];
    [self setAccessibilityLabel:title ?: @""];
    self.optionTitle = title ?: @"";
    self.wantsLayer = YES;
    self.layer.backgroundColor = NSColor.clearColor.CGColor;
  }
  return self;
}

- (void)setChoiceSelected:(BOOL)choiceSelected {
  if (_choiceSelected == choiceSelected) return;
  _choiceSelected = choiceSelected;
  self.needsDisplay = YES;
}

- (NSAttributedString*)attributedOptionTitle {
  NSString* optionTitle = self.optionTitle ?: @"";
  NSMutableParagraphStyle* paragraphStyle = [[NSMutableParagraphStyle alloc] init];
  paragraphStyle.lineBreakMode = NSLineBreakByWordWrapping;
  NSMutableAttributedString* attributedTitle =
    [[NSMutableAttributedString alloc] initWithString:optionTitle
                                           attributes:@{
                                             NSFontAttributeName : RadiusNuxSansFont(17.0, NSFontWeightRegular),
                                             NSForegroundColorAttributeName : HexColor(0x303033),
                                             NSParagraphStyleAttributeName : paragraphStyle,
                                           }];
  NSString* emphasizedPrefix = [optionTitle hasPrefix:@"Yes"] ? @"Yes" : ([optionTitle hasPrefix:@"No"] ? @"No" : @"");
  if (emphasizedPrefix.length > 0) {
    [attributedTitle addAttribute:NSFontAttributeName
                            value:RadiusNuxSansFont(17.0, NSFontWeightBold)
                            range:NSMakeRange(0, emphasizedPrefix.length)];
  }
  return attributedTitle;
}

- (void)drawRect:(NSRect)dirtyRect {
  (void)dirtyRect;
  NSRect bounds = self.bounds;
  NSBezierPath* background = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(bounds, 0.5, 0.5) xRadius:RadiusNuxRowCardCornerRadius yRadius:RadiusNuxRowCardCornerRadius];
  [(self.choiceSelected ? HexColor(0xF1F4F8) : HexColor(0xF5F5F6)) setFill];
  [background fill];

  if (self.choiceSelected) {
    [HexColor(0xC7D2E2) setStroke];
    background.lineWidth = 1.0;
    [background stroke];
  }

  NSRect selectorRect = NSMakeRect(20.0, floor((NSHeight(bounds) - 24.0) / 2.0), 24.0, 24.0);
  NSBezierPath* selectorRing = [NSBezierPath bezierPathWithOvalInRect:selectorRect];
  [NSColor.whiteColor setFill];
  [selectorRing fill];
  [(self.choiceSelected ? HexColor(0x1D1D1F) : HexColor(0xB9BDC3)) setStroke];
  selectorRing.lineWidth = 1.5;
  [selectorRing stroke];

  if (self.choiceSelected) {
    NSBezierPath* selectorDot = [NSBezierPath bezierPathWithOvalInRect:NSMakeRect(NSMinX(selectorRect) + 7.0, NSMinY(selectorRect) + 7.0, 10.0, 10.0)];
    [HexColor(0x1D1D1F) setFill];
    [selectorDot fill];
  }

  NSAttributedString* attributedTitle = [self attributedOptionTitle];
  NSStringDrawingOptions textOptions = NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading;
  CGFloat textWidth = NSWidth(bounds) - 72.0;
  NSRect measuredTextRect = [attributedTitle boundingRectWithSize:NSMakeSize(textWidth, CGFLOAT_MAX)
                                                          options:textOptions];
  CGFloat textHeight = MIN(ceil(NSHeight(measuredTextRect)), NSHeight(bounds) - 28.0);
  CGFloat textY = floor((NSHeight(bounds) - textHeight) / 2.0);
  [attributedTitle drawWithRect:NSMakeRect(56.0, textY, textWidth, textHeight)
                        options:textOptions];
}

- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (self.trackingArea) {
    [self removeTrackingArea:self.trackingArea];
  }
  self.trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds
                                                   options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
                                                     owner:self
                                                  userInfo:nil];
  [self addTrackingArea:self.trackingArea];
}

- (void)resetCursorRects {
  [super resetCursorRects];
  [self addCursorRect:self.bounds cursor:NSCursor.pointingHandCursor];
}

@end

static const CGFloat RadiusNuxStampScratchRadius = 18.0;
static const CGFloat RadiusNuxStampScratchMinDistance = 9.0;
static const CGFloat RadiusNuxStampScratchSampleSpacing = 12.0;
static const CGFloat RadiusNuxStampUnlockCoverage = 0.58;
static const NSTimeInterval RadiusNuxStampIdleWiggleDelay = 1.1;
static const CFTimeInterval RadiusNuxStampIdleWiggleDuration = 2.2;
static const NSTimeInterval RadiusNuxStampRevealAnimationDuration = 0.72;
static const CGFloat RadiusNuxStampHoverMaxTiltDegrees = 1.15;
static const CFTimeInterval RadiusNuxStampHoverSettleDuration = 0.18;
static const CGFloat RadiusNuxStampHoverPadding = 32.0;
static const CGFloat RadiusNuxStampHoverLayerZPosition = 100.0;
static const NSTimeInterval RadiusNuxStampShimmerDuration = 0.9;

static CGFloat RadiusNuxEaseOutCubic(CGFloat progress) {
  CGFloat clamped = MAX(0.0, MIN(1.0, progress));
  CGFloat remaining = 1.0 - clamped;
  return 1.0 - remaining * remaining * remaining;
}

static void RadiusNuxFillStampShimmerBand(NSRect stampRect, CGFloat centerX, CGFloat halfWidth, CGFloat alpha) {
  if (alpha <= 0.0 || halfWidth <= 0.0) return;
  CGFloat slant = NSHeight(stampRect) * 0.34;
  NSBezierPath* band = [NSBezierPath bezierPath];
  [band moveToPoint:NSMakePoint(centerX - halfWidth - slant, NSMinY(stampRect))];
  [band lineToPoint:NSMakePoint(centerX + halfWidth - slant, NSMinY(stampRect))];
  [band lineToPoint:NSMakePoint(centerX + halfWidth + slant, NSMaxY(stampRect))];
  [band lineToPoint:NSMakePoint(centerX - halfWidth + slant, NSMaxY(stampRect))];
  [band closePath];
  [[NSColor colorWithCalibratedWhite:1.0 alpha:alpha] setFill];
  [band fill];
}

static CGImageRef RadiusNuxCreateConfettiImage(NSColor* color, NSSize size) {
  NSImage* image = [[NSImage alloc] initWithSize:size];
  [image lockFocus];
  NSBezierPath* shape = [NSBezierPath bezierPathWithRoundedRect:NSMakeRect(0.0, 0.0, size.width, size.height)
                                                        xRadius:1.0
                                                        yRadius:1.0];
  [color setFill];
  [shape fill];
  [image unlockFocus];

  CGImageRef cgImage = [image CGImageForProposedRect:NULL context:nil hints:nil];
  return cgImage ? CGImageRetain(cgImage) : nil;
}

static CAEmitterCell* RadiusNuxConfettiEmitterCell(NSColor* color, NSSize size, NSString* name) {
  CAEmitterCell* cell = [CAEmitterCell emitterCell];
  cell.name = name;
  cell.birthRate = 9.0;
  cell.lifetime = 3.4;
  cell.lifetimeRange = 0.45;
  cell.velocity = 118.0;
  cell.velocityRange = 42.0;
  cell.emissionLongitude = (CGFloat)M_PI_2;
  cell.emissionRange = (CGFloat)M_PI / 5.0;
  cell.spin = 4.0;
  cell.spinRange = 9.0;
  cell.scale = 1.0;
  cell.scaleRange = 0.26;
  cell.alphaSpeed = -0.24;
  cell.yAcceleration = 82.0;

  CGImageRef cgImage = RadiusNuxCreateConfettiImage(color, size);
  if (cgImage) {
    cell.contents = (__bridge id)cgImage;
    CGImageRelease(cgImage);
  }
  return cell;
}

@interface RadiusNuxConfettiOverlayView : FlippedView
@end

@implementation RadiusNuxConfettiOverlayView

- (NSView*)hitTest:(NSPoint)point {
  (void)point;
  return nil;
}

@end

@interface RadiusNuxStampScratchView : NSView
@property(nonatomic, strong) NSImage* colorImage;
@property(nonatomic, strong) NSImage* grayImage;
@property(nonatomic, strong) NSMutableArray<NSValue*>* scratchPoints;
@property(nonatomic, weak) id revealTarget;
@property(nonatomic, assign) SEL revealAction;
@property(nonatomic, assign) CGFloat scratchCoverage;
@property(nonatomic, assign) CGFloat revealProgress;
@property(nonatomic, assign) NSTimeInterval revealAnimationStartTime;
@property(nonatomic, strong) NSTimer* revealAnimationTimer;
@property(nonatomic, assign) NSTimeInterval shimmerAnimationStartTime;
@property(nonatomic, strong) NSTimer* shimmerAnimationTimer;
@property(nonatomic, assign) CGFloat shimmerProgress;
@property(nonatomic, strong) NSTimer* idleWiggleTimer;
@property(nonatomic, strong) NSTrackingArea* trackingArea;
@property(nonatomic, assign) BOOL revealed;
@property(nonatomic, assign) BOOL didNotifyReveal;
@property(nonatomic, assign) BOOL scratchInteractionActive;
@property(nonatomic, assign) BOOL hoveringStamp;
@property(nonatomic, assign) BOOL stampHoverTiltArmed;
- (instancetype)initWithFrame:(NSRect)frame
                   colorImage:(NSImage*)colorImage
                    grayImage:(NSImage*)grayImage
                       target:(id)target
                       action:(SEL)action;
- (BOOL)canUseStampHoverTilt;
- (void)startRevealShimmer;
- (void)updateStampHoverTiltForEvent:(NSEvent*)event animated:(BOOL)animated;
- (void)resetStampHoverTiltAnimated:(BOOL)animated;
@end

@implementation RadiusNuxStampScratchView

- (void)dealloc {
  [self.revealAnimationTimer invalidate];
  [self.shimmerAnimationTimer invalidate];
  [self.idleWiggleTimer invalidate];
}

- (BOOL)isFlipped {
  return YES;
}

- (BOOL)acceptsFirstMouse:(NSEvent*)event {
  (void)event;
  return YES;
}

- (BOOL)mouseDownCanMoveWindow {
  return NO;
}

- (instancetype)initWithFrame:(NSRect)frame
                   colorImage:(NSImage*)colorImage
                    grayImage:(NSImage*)grayImage
                       target:(id)target
                       action:(SEL)action {
  self = [super initWithFrame:frame];
  if (self) {
    self.colorImage = colorImage;
    self.grayImage = grayImage;
    self.scratchPoints = [NSMutableArray array];
    self.revealTarget = target;
    self.revealAction = action;
    self.revealed = colorImage != nil && grayImage == nil;
    self.stampHoverTiltArmed = self.revealed;
    self.revealProgress = self.revealed ? 1.0 : 0.0;
    self.wantsLayer = YES;
    self.layer.backgroundColor = NSColor.clearColor.CGColor;
    self.layer.masksToBounds = NO;
    self.layer.allowsEdgeAntialiasing = YES;
    self.layer.doubleSided = YES;
    self.layer.zPosition = RadiusNuxStampHoverLayerZPosition;
    self.layer.shadowColor = NSColor.blackColor.CGColor;
    self.layer.shadowOpacity = 0.18;
    self.layer.shadowRadius = 10.0;
    self.layer.shadowOffset = NSMakeSize(0.0, -5.0);
    self.accessibilityLabel = @"Scratch to reveal your Radius stamp";
    [self scheduleIdleWiggle];
  }
  return self;
}

- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (self.trackingArea) {
    [self removeTrackingArea:self.trackingArea];
  }
  self.trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds
                                                   options:NSTrackingMouseEnteredAndExited | NSTrackingMouseMoved | NSTrackingActiveAlways | NSTrackingInVisibleRect
                                                     owner:self
                                                  userInfo:nil];
  [self addTrackingArea:self.trackingArea];
}

- (void)resetCursorRects {
  [super resetCursorRects];
  [self addCursorRect:self.bounds cursor:NSCursor.openHandCursor];
}

- (NSRect)stampImageRect {
  NSImage* image = self.colorImage ?: self.grayImage;
  NSSize imageSize = RadiusNuxImagePixelSize(image);
  if (imageSize.width <= 0.0 || imageSize.height <= 0.0) {
    imageSize = NSMakeSize(416.0, 624.0);
  }
  NSRect stampBounds = NSInsetRect(self.bounds, RadiusNuxStampHoverPadding, RadiusNuxStampHoverPadding);
  if (NSWidth(stampBounds) <= 0.0 || NSHeight(stampBounds) <= 0.0) {
    stampBounds = self.bounds;
  }
  return RadiusNuxAspectFitRect(imageSize, stampBounds);
}

- (void)addScratchPointForEvent:(NSEvent*)event {
  if (self.revealed) return;
  NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
  if (!NSPointInRect(point, [self stampImageRect])) return;
  NSValue* lastValue = self.scratchPoints.lastObject;
  if (lastValue) {
    NSPoint lastPoint = lastValue.pointValue;
    CGFloat dx = point.x - lastPoint.x;
    CGFloat dy = point.y - lastPoint.y;
    if (dx * dx + dy * dy < RadiusNuxStampScratchMinDistance * RadiusNuxStampScratchMinDistance) {
      return;
    }
  }

  [self.scratchPoints addObject:[NSValue valueWithPoint:point]];
  self.scratchCoverage = [self estimatedScratchCoverage];
  if (self.scratchCoverage >= RadiusNuxStampUnlockCoverage) {
    [self revealStamp];
  } else {
    self.needsDisplay = YES;
  }
}

- (void)mouseDown:(NSEvent*)event {
  [self.window makeFirstResponder:self];
  self.scratchInteractionActive = YES;
  [self stopIdleWiggle];
  [self addScratchPointForEvent:event];
}

- (void)mouseDragged:(NSEvent*)event {
  [self stopIdleWiggle];
  [self addScratchPointForEvent:event];
}

- (void)mouseUp:(NSEvent*)event {
  (void)event;
  self.scratchInteractionActive = NO;
  if (self.hoveringStamp && [self canUseStampHoverTilt]) {
    [self updateStampHoverTiltForEvent:event animated:YES];
  } else {
    [self scheduleIdleWiggle];
  }
}

- (void)mouseEntered:(NSEvent*)event {
  self.hoveringStamp = YES;
  if ([self canUseStampHoverTilt]) {
    [self stopIdleWiggle];
    [self updateStampHoverTiltForEvent:event animated:YES];
  }
}

- (void)mouseMoved:(NSEvent*)event {
  [self updateStampHoverTiltForEvent:event animated:NO];
}

- (void)mouseExited:(NSEvent*)event {
  (void)event;
  self.hoveringStamp = NO;
  if (self.revealed) {
    self.stampHoverTiltArmed = YES;
  }
  [self resetStampHoverTiltAnimated:YES];
  [self scheduleIdleWiggle];
}

- (void)revealStamp {
  if (self.revealed) return;
  self.revealed = YES;
  self.stampHoverTiltArmed = NO;
  [self stopIdleWiggle];
  if (!self.colorImage || !self.grayImage || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    self.revealProgress = 1.0;
    self.needsDisplay = YES;
    [self startRevealShimmer];
  } else {
    self.revealAnimationStartTime = NSProcessInfo.processInfo.systemUptime;
    [self.revealAnimationTimer invalidate];
    self.revealAnimationTimer = [NSTimer timerWithTimeInterval:1.0 / 60.0
                                                        target:self
                                                      selector:@selector(advanceRevealAnimation:)
                                                      userInfo:nil
                                                       repeats:YES];
    [NSRunLoop.mainRunLoop addTimer:self.revealAnimationTimer forMode:NSRunLoopCommonModes];
    [self.revealAnimationTimer fire];
  }
  if (!self.didNotifyReveal && self.revealTarget && self.revealAction && [self.revealTarget respondsToSelector:self.revealAction]) {
    self.didNotifyReveal = YES;
    [NSApp sendAction:self.revealAction to:self.revealTarget from:self];
  }
}

- (void)scheduleIdleWiggle {
  [self.idleWiggleTimer invalidate];
  self.idleWiggleTimer = nil;
  if (self.revealed || self.scratchInteractionActive || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return;
  self.idleWiggleTimer = [NSTimer timerWithTimeInterval:RadiusNuxStampIdleWiggleDelay
                                                 target:self
                                               selector:@selector(startIdleWiggle:)
                                               userInfo:nil
                                                repeats:NO];
  [NSRunLoop.mainRunLoop addTimer:self.idleWiggleTimer forMode:NSRunLoopCommonModes];
}

- (void)stopIdleWiggle {
  [self.idleWiggleTimer invalidate];
  self.idleWiggleTimer = nil;
  [self.layer removeAnimationForKey:@"nux-stamp-idle-wiggle"];
}

- (void)startIdleWiggle:(NSTimer*)timer {
  if (timer != self.idleWiggleTimer) return;
  self.idleWiggleTimer = nil;
  if (self.revealed || self.scratchInteractionActive || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return;

  CGFloat angle = RadiusNuxDegreesToRadians(2.1);
  CAKeyframeAnimation* wiggle = [CAKeyframeAnimation animationWithKeyPath:@"transform.rotation.z"];
  wiggle.values = @[ @0.0, @0.0, @(-angle), @(angle * 0.75), @(-angle * 0.38), @0.0, @0.0 ];
  wiggle.keyTimes = @[ @0.0, @0.28, @0.38, @0.48, @0.58, @0.68, @1.0 ];
  wiggle.duration = RadiusNuxStampIdleWiggleDuration;
  wiggle.repeatCount = HUGE_VALF;
  wiggle.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
  [self.layer addAnimation:wiggle forKey:@"nux-stamp-idle-wiggle"];
}

- (CATransform3D)stampHoverTransformWithTiltX:(CGFloat)tiltX tiltY:(CGFloat)tiltY scale:(CGFloat)scale {
  CATransform3D transform = CATransform3DIdentity;
  transform.m34 = -1.0 / 680.0;
  transform = CATransform3DRotate(transform, tiltX, 1.0, 0.0, 0.0);
  transform = CATransform3DRotate(transform, tiltY, 0.0, 1.0, 0.0);
  transform = CATransform3DScale(transform, scale, scale, 1.0);
  return transform;
}

- (void)setStampHoverTransform:(CATransform3D)transform animated:(BOOL)animated {
  [CATransaction begin];
  [CATransaction setDisableActions:!animated];
  [CATransaction setAnimationDuration:animated ? RadiusNuxStampHoverSettleDuration : 0.0];
  [CATransaction setAnimationTimingFunction:[CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut]];
  self.layer.transform = transform;
  [CATransaction commit];
}

- (BOOL)canUseStampHoverTilt {
  return self.revealed && self.stampHoverTiltArmed && !self.scratchInteractionActive && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
}

- (void)updateStampHoverTiltForEvent:(NSEvent*)event animated:(BOOL)animated {
  if (![self canUseStampHoverTilt]) return;
  NSRect stampRect = [self stampImageRect];
  if (NSWidth(stampRect) <= 0.0 || NSHeight(stampRect) <= 0.0) return;

  NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
  CGFloat unitX = ((point.x - NSMidX(stampRect)) / (NSWidth(stampRect) / 2.0));
  CGFloat unitY = ((point.y - NSMidY(stampRect)) / (NSHeight(stampRect) / 2.0));
  unitX = MAX(-1.0, MIN(1.0, unitX));
  unitY = MAX(-1.0, MIN(1.0, unitY));

  CGFloat maxTilt = RadiusNuxDegreesToRadians(RadiusNuxStampHoverMaxTiltDegrees);
  CATransform3D transform = [self stampHoverTransformWithTiltX:(-unitY * maxTilt)
                                                         tiltY:(unitX * maxTilt)
                                                         scale:1.0];
  [self setStampHoverTransform:transform animated:animated];
}

- (void)resetStampHoverTiltAnimated:(BOOL)animated {
  [self setStampHoverTransform:CATransform3DIdentity animated:animated && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion];
}

- (void)startRevealShimmer {
  if (!self.colorImage || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return;
  [self.shimmerAnimationTimer invalidate];
  self.shimmerProgress = 0.0;
  self.shimmerAnimationStartTime = NSProcessInfo.processInfo.systemUptime;
  self.shimmerAnimationTimer = [NSTimer timerWithTimeInterval:1.0 / 60.0
                                                       target:self
                                                     selector:@selector(advanceShimmerAnimation:)
                                                     userInfo:nil
                                                      repeats:YES];
  [NSRunLoop.mainRunLoop addTimer:self.shimmerAnimationTimer forMode:NSRunLoopCommonModes];
  [self.shimmerAnimationTimer fire];
}

- (void)advanceRevealAnimation:(NSTimer*)timer {
  NSTimeInterval elapsed = NSProcessInfo.processInfo.systemUptime - self.revealAnimationStartTime;
  CGFloat linearProgress = (CGFloat)(elapsed / RadiusNuxStampRevealAnimationDuration);
  linearProgress = MAX(0.0, MIN(1.0, linearProgress));
  CGFloat remaining = 1.0 - linearProgress;
  self.revealProgress = 1.0 - remaining * remaining;
  self.needsDisplay = YES;
  if (linearProgress >= 1.0) {
    self.revealProgress = 1.0;
    [timer invalidate];
    if (self.revealAnimationTimer == timer) {
      self.revealAnimationTimer = nil;
    }
    [self startRevealShimmer];
  }
}

- (void)advanceShimmerAnimation:(NSTimer*)timer {
  NSTimeInterval elapsed = NSProcessInfo.processInfo.systemUptime - self.shimmerAnimationStartTime;
  CGFloat linearProgress = (CGFloat)(elapsed / RadiusNuxStampShimmerDuration);
  self.shimmerProgress = MAX(0.0, MIN(1.0, linearProgress));
  self.needsDisplay = YES;
  if (linearProgress >= 1.0) {
    [timer invalidate];
    if (self.shimmerAnimationTimer == timer) {
      self.shimmerAnimationTimer = nil;
    }
    self.needsDisplay = YES;
  }
}

- (void)drawStampImage:(NSImage*)image inRect:(NSRect)rect fraction:(CGFloat)fraction {
  if (!image) return;
  NSSize imageSize = RadiusNuxImagePixelSize(image);
  if (imageSize.width <= 0.0 || imageSize.height <= 0.0) {
    imageSize = image.size;
  }
  [image drawInRect:rect
           fromRect:NSMakeRect(0.0, 0.0, imageSize.width, imageSize.height)
          operation:NSCompositingOperationSourceOver
           fraction:fraction
     respectFlipped:YES
              hints:@{NSImageHintInterpolation : @(NSImageInterpolationHigh)}];
}

- (CGFloat)estimatedScratchCoverage {
  if (self.scratchPoints.count == 0) return 0.0;
  NSRect stampRect = [self stampImageRect];
  if (NSWidth(stampRect) <= 0.0 || NSHeight(stampRect) <= 0.0) return 0.0;

  NSInteger coveredSamples = 0;
  NSInteger totalSamples = 0;
  CGFloat radiusSquared = RadiusNuxStampScratchRadius * RadiusNuxStampScratchRadius;

  // Sample the stamp area so unlock progress follows coverage, not drag event frequency.
  for (CGFloat y = NSMinY(stampRect) + RadiusNuxStampScratchSampleSpacing / 2.0; y < NSMaxY(stampRect);
       y += RadiusNuxStampScratchSampleSpacing) {
    for (CGFloat x = NSMinX(stampRect) + RadiusNuxStampScratchSampleSpacing / 2.0; x < NSMaxX(stampRect);
         x += RadiusNuxStampScratchSampleSpacing) {
      totalSamples += 1;
      for (NSValue* value in self.scratchPoints) {
        NSPoint point = value.pointValue;
        CGFloat dx = x - point.x;
        CGFloat dy = y - point.y;
        if (dx * dx + dy * dy <= radiusSquared) {
          coveredSamples += 1;
          break;
        }
      }
    }
  }

  if (totalSamples == 0) return 0.0;
  return (CGFloat)coveredSamples / (CGFloat)totalSamples;
}

- (NSBezierPath*)scratchPath {
  NSBezierPath* path = [NSBezierPath bezierPath];
  for (NSValue* value in self.scratchPoints) {
    NSPoint point = value.pointValue;
    [path appendBezierPathWithOvalInRect:NSMakeRect(point.x - RadiusNuxStampScratchRadius,
                                                    point.y - RadiusNuxStampScratchRadius,
                                                    RadiusNuxStampScratchRadius * 2.0,
                                                    RadiusNuxStampScratchRadius * 2.0)];
  }
  return path;
}

- (void)drawRevealShimmerInRect:(NSRect)stampRect {
  if (!self.shimmerAnimationTimer || self.shimmerProgress <= 0.0 || self.shimmerProgress >= 1.0) return;
  CGFloat easedProgress = RadiusNuxEaseOutCubic(self.shimmerProgress);
  CGFloat phaseAlpha = sin(self.shimmerProgress * (CGFloat)M_PI);
  CGFloat travel = NSWidth(stampRect) * 2.0;
  CGFloat centerX = NSMinX(stampRect) - NSWidth(stampRect) * 0.52 + travel * easedProgress;

  [NSGraphicsContext saveGraphicsState];
  [[NSGraphicsContext currentContext] setCompositingOperation:NSCompositingOperationSourceAtop];
  RadiusNuxFillStampShimmerBand(stampRect, centerX, NSWidth(stampRect) * 0.18, 0.055 * phaseAlpha);
  RadiusNuxFillStampShimmerBand(stampRect, centerX, NSWidth(stampRect) * 0.055, 0.14 * phaseAlpha);
  [NSGraphicsContext restoreGraphicsState];
}

- (void)drawRect:(NSRect)dirtyRect {
  (void)dirtyRect;
  NSRect stampRect = [self stampImageRect];
  if (!self.colorImage && !self.grayImage) {
    return;
  }
  CGPathRef shadowPath = CGPathCreateWithRect(NSRectToCGRect(NSInsetRect(stampRect, 2.0, 2.0)), NULL);
  self.layer.shadowPath = shadowPath;
  CGPathRelease(shadowPath);

  [self drawStampImage:(self.colorImage ?: self.grayImage) inRect:stampRect fraction:1.0];
  if (self.grayImage) {
    CGFloat grayFraction = self.revealed ? (1.0 - self.revealProgress) : 1.0;
    if (grayFraction > 0.01) {
      [self drawStampImage:self.grayImage inRect:stampRect fraction:grayFraction];
    }
  }
  if (self.scratchPoints.count > 0 && self.colorImage) {
    [NSGraphicsContext saveGraphicsState];
    [[self scratchPath] addClip];
    [self drawStampImage:self.colorImage inRect:stampRect fraction:1.0];
    [NSGraphicsContext restoreGraphicsState];
  }
  [self drawRevealShimmerInRect:stampRect];
}

@end

#import "nux_browser_host.inc.mm"

@class RadiusNuxTimingInspector, RadiusNuxGlassInspector, RadiusNuxKeycapInspector;

@interface RadiusNuxWindowController : NSObject <NSWindowDelegate>
@property(nonatomic, strong) NSPanel* panel;
@property(nonatomic, strong) RadiusNuxBrowserHost* browserHost;
- (BOOL)showInSettingsView:(NSView*)view data:(NSDictionary*)data;
- (BOOL)showInBrowserView:(NSView*)view data:(NSDictionary*)data settingsImport:(BOOL)settingsImport;
@property(nonatomic, strong) NuxBrowserImportBackdropView* backdropView;
@property(nonatomic, strong) NSPanel* launchScrimPanel;
@property(nonatomic, strong) NSView* launchScrimView;
@property(nonatomic, strong) NSPanel* launchOverlayPanel;
@property(nonatomic, strong) RadiusNuxLaunchOverlayView* launchOverlayView;
@property(nonatomic, assign) BOOL launchOverlayInProgress;
@property(nonatomic, assign) BOOL launchScrimDismissInProgress;
@property(nonatomic, assign) NSInteger launchOriginalPanelLevel;
@property(nonatomic, assign) BOOL launchWindowLevelRaised;
@property(nonatomic, strong) FlippedView* sceneView;
@property(nonatomic, strong) NSButton* skipOnboardingButton;
@property(nonatomic) BOOL accountAuthenticated;
@property(nonatomic, strong) FlippedView* currentSceneContainer;
@property(nonatomic, weak) FlippedView* embeddedImportContentView;
@property(nonatomic, weak) NSButton* embeddedImportForwardActionButton;
@property(nonatomic, strong) NSTimer* splashTimer;
@property(nonatomic, strong) NSTimer* introTimer;
@property(nonatomic, strong) NSTimer* cardFrameTimer;
@property(nonatomic, strong) NSTimer* readingCardTimer;
@property(nonatomic, copy) NSDictionary* configuration;
@property(nonatomic, copy) NSString* firstName;
@property(nonatomic, copy) NSString* lastName;
@property(nonatomic, copy) NSString* phase;
@property(nonatomic, copy) NSString* analyticsPhase;
@property(nonatomic, assign) NSInteger cardFrameIndex;
@property(nonatomic, assign) NSInteger readingCardStep;
@property(nonatomic, assign) BOOL stampConfettiShown;
@property(nonatomic, assign) BOOL hasRenderedPostcardCard;
@property(nonatomic, assign) CGFloat lastPostcardCardWidth;
@property(nonatomic, assign) NSInteger lastPostcardReadingStep;
@property(nonatomic, assign) BOOL importStartRequested;
@property(nonatomic, assign) BOOL subscriptionSceneReached;
@property(nonatomic, strong) NSButton* passwordSetupNextButton;
@property(nonatomic, assign) BOOL authSignupMode;
@property(nonatomic, assign) BOOL authBusy;
@property(nonatomic, copy) NSString* authStep;
@property(nonatomic, copy) NSString* authVerificationEmail;
@property(nonatomic, assign) NSUInteger sceneTransitionGeneration;
@property(nonatomic, assign) BOOL startupAnimationCompletionEmitted;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSImage*>* assetImageCache;
@property(nonatomic, strong) NSImage* navigationArrowImage;
@property(nonatomic, weak) NSButton* navigationBackButton;
@property(nonatomic, weak) NSButton* navigationForwardButton;
@property(nonatomic, strong) NSMutableDictionary<NSString*, RadiusSettingsOnboardingChoice*>* subscriptionOptionButtons;
@property(nonatomic, strong) NSTextField* subscriptionHeadingLabel;
@property(nonatomic, strong) NSTextField* subscriptionDetailLabel;
@property(nonatomic) NSInteger nuxTutorialStep;
@property(nonatomic) BOOL nuxTutorialStandalonePreview;
@property(nonatomic) BOOL nuxTutorialAuthRequested;
@property(nonatomic) RadiusNuxGlassTransition nuxTutorialGlassTransition;
@property(nonatomic) RadiusNuxKeyTiming nuxTutorialKeyTiming;
@property(nonatomic, strong) RadiusNuxTimingInspector* nuxKeypressInspector;
@property(nonatomic, strong) RadiusNuxGlassInspector* nuxGlassInspector;
@property(nonatomic, strong) RadiusNuxKeycapInspector* nuxKeycapInspector;
@property(nonatomic) RadiusNuxKeycapDesign nuxKeycapDesign;
@property(nonatomic,strong) RadiusSettingsNuxBrowserDemo* nuxTutorialDemo;
@property(nonatomic,strong) NSTimer* nuxTutorialPlaybackTimer;
@property(nonatomic, strong) RadiusNuxUnboxingView* nuxUnboxingCover;
@property(nonatomic, strong) NSView* nuxUnboxingTutorialFrost;
@property(nonatomic, strong) NSTimer* nuxUnboxingTimer;
@property(nonatomic) NSTimeInterval nuxUnboxingElapsed;
@property(nonatomic, strong) NSPanel* nuxUnboxingTakeoverPanel;
@property(nonatomic, strong) NSPanel* nuxUnboxingScrimPanel;
@property(nonatomic, strong) NSPanel* nuxUnboxingControlsPanel;
@property(nonatomic, strong) RadiusSettingsActionButton* nuxUnboxingSoundButton;
@property(nonatomic) RadiusNuxOutputVolume nuxUnboxingOutputVolume;
@property(nonatomic) CFTimeInterval nuxUnboxingVolumeSampleTime;
@property(nonatomic, strong) NSSound* nuxUnboxingSound;
@property(nonatomic) BOOL nuxUnboxingSoundEnabled;
@property(nonatomic) NSTimeInterval nuxUnboxingSoundFadeStart;
@property(nonatomic) BOOL nuxUnboxingReducedMotion;
@property(nonatomic) CGFloat nuxUnboxingTutorialAlpha;
@property(nonatomic) NSWindowLevel nuxUnboxingTutorialLevel;
@property(nonatomic) NSApplicationPresentationOptions nuxUnboxingPriorPresentation;
@property(nonatomic) BOOL nuxUnboxingOwnsPresentation;
@property(nonatomic) BOOL nuxTutorialPaused;
@property(nonatomic) NSUInteger nuxTutorialSpeedIndex;
@property(nonatomic) NSTimeInterval nuxTutorialElapsed;
@property(nonatomic) NSTimeInterval nuxTutorialPreviewWait;
@property(nonatomic) CFTimeInterval nuxTutorialLastTick;
@property(nonatomic, copy) NSString* nuxAccentHex;
@property(nonatomic, strong) RadiusSettingsColorField* nuxColorField;
@property(nonatomic, strong) RadiusNuxImportWorkspacePreview* nuxColorDemo;
@property(nonatomic,strong) RadiusSettingsOnboardingPage* nuxSpaceSetupPage;
@property(nonatomic,strong) RadiusNuxSpaceSetupContent* nuxSpaceSetupContent;
- (void)retainSpaceSelectionPage:(RadiusSettingsOnboardingPage*)page content:(RadiusNuxSpaceSetupContent*)content;
- (void)selectNuxAppearanceSpace:(NSButton*)sender;
@property(nonatomic, strong) NSButton* nuxColorContinueButton;
- (void)advanceNuxTutorial:(id)sender;
- (void)skipNuxTutorial:(id)sender;
- (BOOL)isGlassTutorialActive;
- (BOOL)nuxPrototypingEnabled;
- (BOOL)handleNuxPrototypingKeyEquivalent:(NSEvent*)event;
- (void)showNuxKeypressInspector;
- (void)showNuxGlassInspector;
- (void)showNuxKeycapInspector;
- (void)applyNuxKeycapDesign:(RadiusNuxKeycapDesign)design;
- (void)replayNuxPrototypingTutorial;
- (void)dismissNuxPrototypingTools;
- (void)toggleNuxTutorialPlayback:(NSButton*)sender;
- (void)renderSettingsAppearanceScene;
- (void)renderSettingsImportResultScene;
- (void)chooseNuxImportResult:(NSButton*)sender;
- (void)chooseNuxColor:(NSButton*)sender;
- (void)confirmNuxColor:(id)sender;
- (void)skipNuxColor:(id)sender;
@property(nonatomic, copy) NSString* selectedSubscriptionProvider;
@property(nonatomic, copy) NSString* pendingHarnessId;
@property(nonatomic, copy) NSString* selectedAccountSetupLaneId;
@property(nonatomic, copy) NSString* selectedApiKeySetupLaneId;
@property(nonatomic, copy) NSString* subscriptionDeviceCode;
@property(nonatomic, copy) NSString* subscriptionDeviceCodeUrl;
@property(nonatomic, copy) NSString* subscriptionDeviceCodeProvider;
@property(nonatomic, assign) BOOL subscriptionApiKeyMode;
@property(nonatomic, strong) NSButton* subscriptionNextButton;
@property(nonatomic, strong) ModalScrimView* subscriptionDeviceCodeOverlay;
@property(nonatomic, strong) FlippedView* subscriptionDeviceCodeModal;
@property(nonatomic, strong) ModalScrimView* skipSubscriptionOverlay;
@property(nonatomic, strong) FlippedView* skipSubscriptionModal;
@property(nonatomic, strong) NSMutableDictionary<NSString*, RadiusSettingsChoiceRow*>* privacyOptionButtons;
@property(nonatomic, copy) NSString* selectedPrivacyChoice;
@property(nonatomic, strong) NSButton* privacyNextButton;
@property(nonatomic, strong) NSMutableDictionary<NSString*, RadiusSettingsOnboardingChoiceButton*>* defaultBrowserOptionButtons;
@property(nonatomic, copy) NSString* selectedDefaultBrowserChoice;
@property(nonatomic, strong) NSButton* defaultBrowserNextButton;
@property(nonatomic, strong) NSButton* stampFinishButton;
@property(nonatomic, strong) NSTextField* stampStatusLabel;
@property(nonatomic, strong) NSArray<NSButton*>* stampActionButtons;
@property(nonatomic, strong) NSSharingServicePicker* stampSharingPicker;
@property(nonatomic, weak) NSView* stampExportView;
@property(nonatomic, strong) ModalScrimView* apiKeyOverlay;
@property(nonatomic, strong) NSView* apiKeyModal;
@property(nonatomic, strong) ModalScrimView* nuxConfirmationOverlay;
@property(nonatomic, strong) NSButton* nuxConfirmationPrimaryButton;
@property(nonatomic, strong) NSButton* nuxConfirmationSecondaryButton;
- (NSInteger)showNuxConfirmation:(NSDictionary*)data;
- (void)chooseNuxConfirmation:(NSButton*)sender;
@property(nonatomic, strong) NSTextField* apiKeyField;
@property(nonatomic, strong) NSTextField* apiKeyErrorLabel;
@property(nonatomic, strong) NSButton* accountLoginButton;
@property(nonatomic, copy) NSString* accountLoginButtonDefaultTitle;
@property(nonatomic, strong) RadiusSettingsActionButton* accountApiKeyButton;
@property(nonatomic, assign) BOOL agentAccountLoginBusy;
@property(nonatomic, assign) BOOL harnessConnectionBusy;
@property(nonatomic, strong) NSButton* apiKeyCancelButton;
@property(nonatomic, strong) NSButton* apiKeyConnectButton;
@property(nonatomic, strong) NSPopover* harnessHelpPopover;
@property(nonatomic, strong) NSView* authFormPane;
@property(nonatomic) NSUInteger authModeTransitionGeneration;
@property(nonatomic, strong) NSTextField* authTitleLabel;
@property(nonatomic, strong) NSView* authEmailHost;
@property(nonatomic, strong) NSView* authPasswordHost;
@property(nonatomic, strong) NSView* authConfirmHost;
@property(nonatomic, strong) NSTextField* authEmailField;
@property(nonatomic, strong) NSSecureTextField* authPasswordField;
@property(nonatomic, strong) NSSecureTextField* authConfirmField;
@property(nonatomic, strong) NSView* authVerificationCodeHost;
@property(nonatomic, strong) NSTextField* authVerificationCodeField;
@property(nonatomic, strong) NSTextField* authVerificationHintLabel;
@property(nonatomic, strong) NSButton* authVerificationBackButton;
@property(nonatomic, strong) NSTextField* authErrorLabel;
@property(nonatomic, strong) NSButton* authSubmitButton;
@property(nonatomic, strong) NSView* authDividerLeftLine;
@property(nonatomic, strong) NSTextField* authDividerLabel;
@property(nonatomic, strong) NSView* authDividerRightLine;
@property(nonatomic, strong) NSButton* authModeButton;
@property(nonatomic, strong) NSButton* authTermsButton;
@property(nonatomic, strong) NSButton* authPrivacyButton;
- (void)openAuthLegalDocument:(NSButton*)sender;
@property(nonatomic, strong) NSTextField* authSwitchPromptLabel;
@property(nonatomic, strong) NSButton* authGoogleButton;
@property(nonatomic, strong) NSButton* authGithubButton;
@property(nonatomic, strong) RadiusNuxWelcomeLetterView* authEnvelopeView;
- (RadiusSettingsOnboardingPage*)settingsPageForPhase:(NSString*)phase title:(NSString*)title subtitle:(NSString*)subtitle step:(NSUInteger)step;
- (void)renderSettingsIntroductionForPhase:(NSString*)phase openingGlassVisible:(BOOL)openingGlassVisible;
- (void)renderSettingsWelcomeScene;
- (void)renderSettingsPostcardScene;
- (void)renderSettingsImportLoadingScene;
- (void)layoutSettingsAuthForm;
- (void)renderSettingsAuthSceneWithMode:(NSString*)mode email:(NSString*)email error:(NSString*)error busy:(BOOL)busy authStep:(NSString*)authStep;
- (void)renderSettingsSubscriptionScene;
- (void)renderSettingsPrivacyScene;
- (void)renderSettingsDefaultBrowserScene;
- (void)renderSettingsStampScene;
- (void)clearSettingsFinishOverlays;
- (FlippedView*)settingsFinishContentForPage:(RadiusSettingsOnboardingPage*)page height:(CGFloat)height symbol:(NSString*)symbol;
+ (instancetype)sharedController;
- (BOOL)showWithData:(NSDictionary*)data;
- (BOOL)showInBrowserView:(NSView*)view data:(NSDictionary*)data;
- (BOOL)completeInBrowserWindow;
- (BOOL)updateWithData:(NSDictionary*)data;
- (BOOL)startLaunchOverlay;
- (void)cancelLaunchOverlay;
- (void)dismissLaunchScrimAnimated:(BOOL)animated;
- (void)updateWindowControlsForPhase:(NSString*)phase animated:(BOOL)animated;
- (void)emitAnalyticsStepViewedIfNeeded:(NSString*)phase;
- (void)renderSplashScene;
- (void)renderInitialSplashScene;
- (void)stopNuxUnboxing;
- (void)orderNuxUnboxingPanels;
- (void)presentNuxUnboxingAtTime:(NSTimeInterval)elapsed;
- (void)registerDisplayFontFromAssets;
- (BOOL)focus;
- (BOOL)close;
- (BOOL)isVisible;
- (NSImage*)cachedImageForPath:(NSString*)path;
- (NSImage*)cachedAccountAssetImage:(NSString*)fileName;
- (NSArray*)agentHarnesses;
- (NSDictionary*)agentHarnessForId:(NSString*)harnessId;
- (NSDictionary*)setupLaneForHarness:(NSDictionary*)harness credentialType:(NSString*)credentialType;
- (BOOL)isSubscriptionProviderAuthenticated:(NSString*)providerId;
- (BOOL)hasAuthenticatedSubscriptionSelection;
- (NSString*)setupSubtitleForSubscriptionProvider:(NSDictionary*)provider;
- (void)preloadImagePaths:(NSArray<NSString*>*)paths;
- (void)preloadConfiguredNuxImages;
- (void)scheduleConfiguredImagePreload;
- (NSArray<NSString*>*)cardOpeningFramePaths;
- (void)resetPostcardAnimationState;
- (void)animateIntroHeadlinePixelReveal:(NSTextField*)headline;
- (void)transitionIntroHeadline:(NSTextField*)headline toIndex:(NSUInteger)nextIndex;
- (void)advanceIntroSequence:(NSTimer*)timer;
- (BOOL)nuxTutorialCanPlay;
- (void)cycleNuxTutorialSpeed:(NSButton*)sender;
- (void)installWelcomeLetterWiggleAnimation:(NSView*)letterView;
- (void)fadeLayerForView:(NSView*)view opacity:(CGFloat)opacity duration:(CFTimeInterval)duration delay:(CFTimeInterval)delay key:(NSString*)key;
- (RadiusNuxWelcomeLetterView*)welcomeLetterViewForBounds:(NSRect)bounds;
- (BOOL)renderWelcomeSceneFromAuthContinuityIfPossible;
- (void)addBottomNavigationToScene:(FlippedView*)scene;
- (void)refreshBottomNavigationState;
- (BOOL)shouldShowBottomNavigation;
- (NSButton*)activeForwardActionButton;
- (BOOL)handleDismissModalKeyEquivalent:(NSEvent*)event;
- (BOOL)handleGlassTutorialKeyEquivalent:(NSEvent*)event;
- (BOOL)handlePrimaryReturnKeyEquivalent:(NSEvent*)event;
- (BOOL)handleAuthTabKeyEquivalent:(NSEvent*)event;
- (void)connectAuthFieldKeyViewLoop;
- (BOOL)handleEmbeddedImportTabKeyEquivalent:(NSEvent*)event;
- (BOOL)handleBottomNavigationArrowKeyEquivalent:(NSEvent*)event;
- (void)appendEmbeddedImportKeyboardNavigationViewsFromView:(NSView*)view toArray:(NSMutableArray<NSView*>*)keyViews;
- (NSArray<NSView*>*)embeddedImportKeyboardNavigationViews;
- (void)setEmbeddedImportForwardActionButton:(NSButton*)button;
- (FlippedView*)installImportContentViewWithSize:(NSSize)contentSize delegate:(id<NSWindowDelegate>)delegate;
- (BOOL)dismissImportContentAnimated:(BOOL)animated closeWindow:(BOOL)closeWindow;
- (BOOL)forgetPanelIfPanel:(NSPanel*)panel notifyClose:(BOOL)notifyClose;
- (void)renderSubscriptionScene;
- (void)renderPasswordSetupScene;
- (void)emitPasswordSetupOperation:(NSString*)operation;
- (void)performPasswordSetupAction:(NSButton*)sender;
- (NSString*)passwordSetupText:(id)value limit:(NSUInteger)limit;
- (void)updateHarnessConnectionBusy:(BOOL)busy error:(NSString*)error;
- (void)layoutNuxAccountAuthModal;
- (void)addHarnessHelpButtonForHarness:(NSDictionary*)harness toModal:(NSView*)modal frame:(NSRect)frame;
- (void)showSelectedHarnessHelp:(id)sender;
- (void)openSelectedHarnessDocs:(id)sender;
- (void)renderPrivacyScene;
- (void)renderDefaultBrowserScene;
- (void)renderStampRevealScene;
- (NSButton*)stampActionButtonWithSymbol:(NSString*)symbol toolTip:(NSString*)toolTip action:(SEL)action;
- (NSString*)currentStampExportPath;
- (NSString*)personalizedStampExportPath;
- (NSString*)currentStampId;
- (NSString*)stampDownloadDestinationPathForSourcePath:(NSString*)sourcePath;
- (void)setStampActionControlsVisible:(BOOL)visible animated:(BOOL)animated;
- (void)showStampConfettiInView:(NSView*)view;
- (void)shareStamp:(id)sender;
- (void)downloadStamp:(id)sender;
- (void)rerollStamp:(id)sender;
- (void)finishNux:(id)sender;
- (void)updateSubscriptionDeviceCode:(NSString*)code url:(NSString*)url provider:(NSString*)provider;
- (void)copySubscriptionDeviceCode:(id)sender;
- (void)showSubscriptionDeviceCodeModalAnimated:(BOOL)animated;
- (void)hideSubscriptionDeviceCodeModalAnimated:(BOOL)animated;
- (void)dismissSubscriptionDeviceCodeModal:(id)sender;
- (void)selectSubscriptionProviderId:(NSString*)providerId;
- (void)updateSubscriptionNextButtonState;
- (void)skipSubscription:(id)sender;
- (void)showSkipSubscriptionConfirmation;
- (void)hideSkipSubscriptionConfirmationAnimated:(BOOL)animated;
- (void)dismissSkipSubscriptionConfirmation:(id)sender;
- (void)confirmSkipSubscription:(id)sender;
- (void)showApiKeyModalForSelectedProvider;
- (void)hideApiKeyModalAnimated:(BOOL)animated;
- (void)clearSubscriptionOptionHoverStates;
- (BOOL)focusAuthFieldForEvent:(NSEvent*)event;
- (void)choosePrivacyOption:(id)sender;
- (void)selectPrivacyChoice:(NSString*)choice;
- (void)updatePrivacyNextButtonState;
- (void)confirmPrivacyChoice:(id)sender;
- (void)chooseDefaultBrowserOption:(id)sender;
- (void)selectDefaultBrowserChoice:(NSString*)choice;
- (void)updateDefaultBrowserNextButtonState;
- (void)confirmDefaultBrowserChoice:(id)sender;
- (void)makeDefaultAndOpenRadius:(id)sender;
- (void)openRadiusWithoutDefault:(id)sender;
@end

static BOOL RadiusNuxWindowHasTextEntryFocus(NSWindow* window);

@interface RadiusNuxAuthFormPaneView : FlippedView
@property(nonatomic, weak) RadiusNuxWindowController* controller;
@end

@implementation RadiusNuxAuthFormPaneView

- (BOOL)mouseDownCanMoveWindow {
  return YES;
}

- (void)mouseDown:(NSEvent*)event {
  if ([self.controller focusAuthFieldForEvent:event]) {
    return;
  }
  [self.window performWindowDragWithEvent:event];
}

@end

static BOOL RadiusNuxKeyEventHasDisallowedNavigationModifiers(NSEvent* event) {
  NSEventModifierFlags disallowedModifiers = NSEventModifierFlagCommand |
    NSEventModifierFlagControl |
    NSEventModifierFlagOption |
    NSEventModifierFlagShift;
  return (event.modifierFlags & disallowedModifiers) != 0;
}

static BOOL RadiusNuxIsPlainReturnOrEnterKeyEvent(NSEvent* event) {
  if (!event || event.type != NSEventTypeKeyDown) return NO;
  if (event.isARepeat) return NO;
  if (RadiusNuxKeyEventHasDisallowedNavigationModifiers(event)) return NO;

  NSString* characters = event.charactersIgnoringModifiers ?: event.characters ?: @"";
  if ([characters isEqualToString:@"\r"] || [characters isEqualToString:@"\n"] || [characters isEqualToString:@"\003"]) {
    return YES;
  }

  // Return and keypad Enter, respectively. Some keyboard layouts report an empty
  // characters string for keypad Enter, so keep key-code fallback handling too.
  return event.keyCode == 36 || event.keyCode == 76;
}

static BOOL RadiusNuxIsPlainEscapeKeyEvent(NSEvent* event) {
  if (!event || event.type != NSEventTypeKeyDown) return NO;
  if (event.isARepeat) return NO;
  if (RadiusNuxKeyEventHasDisallowedNavigationModifiers(event)) return NO;
  return event.keyCode == 53;
}

static BOOL RadiusNuxButtonUsesPrimaryReturn(NSButton* button) {
  NSString* keyEquivalent = button.keyEquivalent ?: @"";
  return [keyEquivalent isEqualToString:@"\r"]
    || [keyEquivalent isEqualToString:@"\n"]
    || [keyEquivalent isEqualToString:@"\003"]
    || [button.title containsString:@"↩"];
}

static NSInteger RadiusNuxHorizontalArrowDirectionForKeyEvent(NSEvent* event) {
  if (!event || event.type != NSEventTypeKeyDown) return 0;
  if (event.isARepeat) return 0;
  if (RadiusNuxKeyEventHasDisallowedNavigationModifiers(event)) return 0;

  // Left and right arrow hardware key codes.
  if (event.keyCode == 123) return -1;
  if (event.keyCode == 124) return 1;
  return 0;
}

static NSInteger RadiusNuxTabNavigationDirectionForKeyEvent(NSEvent* event) {
  if (!event || event.type != NSEventTypeKeyDown) return 0;
  if (event.isARepeat || event.keyCode != 48) return 0;

  NSEventModifierFlags disallowedModifiers = NSEventModifierFlagCommand |
    NSEventModifierFlagControl |
    NSEventModifierFlagOption;
  if ((event.modifierFlags & disallowedModifiers) != 0) return 0;

  return (event.modifierFlags & NSEventModifierFlagShift) != 0 ? -1 : 1;
}

static BOOL RadiusNuxWindowHasTextEntryFocus(NSWindow* window) {
  id firstResponder = window.firstResponder;
  return [firstResponder isKindOfClass:NSTextView.class] || [firstResponder isKindOfClass:NSTextField.class];
}

static BOOL RadiusNuxViewTreeIsVisibleForPrimaryReturn(NSView* view, NSWindow* window) {
  if (!view || view.window != window) return NO;
  for (NSView* current = view; current; current = current.superview) {
    if (current.hidden || current.alphaValue <= 0.01) return NO;
    if (current.layer && (current.layer.hidden || current.layer.opacity <= 0.01)) return NO;
  }
  return YES;
}

static BOOL RadiusNuxButtonIsActionablePrimaryReturnButton(NSButton* button, NSWindow* window) {
  if (!button || !button.enabled || !button.action) return NO;
  if (!RadiusNuxButtonUsesPrimaryReturn(button)) return NO;
  return RadiusNuxViewTreeIsVisibleForPrimaryReturn(button, window);
}

static BOOL RadiusNuxButtonIsActionableNavigationArrowButton(NSButton* button, NSWindow* window) {
  if (!button || !button.enabled || !button.action) return NO;
  return RadiusNuxViewTreeIsVisibleForPrimaryReturn(button, window);
}

static NSButton* RadiusNuxFocusedActionButton(NSWindow* window) {
  id firstResponder = window.firstResponder;
  return [firstResponder isKindOfClass:NSButton.class] ? (NSButton*)firstResponder : nil;
}

static void RadiusNuxStyleSecondaryFilledActionButton(NSButton* button) {
  if (!button) return;
  button.bordered = NO;
  button.focusRingType = NSFocusRingTypeNone;
  button.font = RadiusNuxSansFont(16.5, NSFontWeightSemibold);
  button.wantsLayer = YES;
  button.layer.cornerRadius = 8.0;
  button.layer.backgroundColor = HexColor(0xF0F1F3).CGColor;
  button.contentTintColor = HexColor(0x4E5258);
}

static BOOL RadiusNuxViewConsumesMouseDown(NSView* view) {
  return !RadiusNuxCanDragFromView(view,view.window.contentView);
}

@interface RadiusNuxPanel : NSPanel
@end

@implementation RadiusNuxPanel

- (void)sendEvent:(NSEvent*)event {
  if (event.type == NSEventTypeLeftMouseDown && event.window == self) {
    NSView* contentView = self.contentView;
    NSPoint contentPoint = [contentView convertPoint:event.locationInWindow fromView:nil];
    if (NSPointInRect(contentPoint, contentView.bounds)) {
      NSView* hitView = RadiusNuxHitViewForMouseEvent(event);
      if (hitView && !RadiusNuxViewConsumesMouseDown(hitView)) {
        RadiusNuxTracePointer(event,contentView,@"background-drag");
        [self makeFirstResponder:nil];
        [self performWindowDragWithEvent:event];
        return;
      }
    }
  }

  if(event.type==NSEventTypeLeftMouseDown)RadiusNuxTracePointer(event,self.contentView,@"native-control");

  RadiusNuxWindowController* controller = [RadiusNuxWindowController sharedController];
  if ([controller handleDismissModalKeyEquivalent:event] ||
      [controller handleGlassTutorialKeyEquivalent:event] ||
      [controller handlePrimaryReturnKeyEquivalent:event] ||
      [controller handleAuthTabKeyEquivalent:event] ||
      [controller handleEmbeddedImportTabKeyEquivalent:event] ||
      [controller handleBottomNavigationArrowKeyEquivalent:event]) {
    return;
  }
  [super sendEvent:event];
}

- (BOOL)performKeyEquivalent:(NSEvent*)event {
  RadiusNuxWindowController* controller = [RadiusNuxWindowController sharedController];
  if ([controller handleDismissModalKeyEquivalent:event] ||
      [controller handleGlassTutorialKeyEquivalent:event] ||
      [controller handlePrimaryReturnKeyEquivalent:event] ||
      [controller handleAuthTabKeyEquivalent:event] ||
      [controller handleEmbeddedImportTabKeyEquivalent:event] ||
      [controller handleBottomNavigationArrowKeyEquivalent:event]) {
    return YES;
  }
  return [super performKeyEquivalent:event];
}

- (void)keyDown:(NSEvent*)event {
  RadiusNuxWindowController* controller = [RadiusNuxWindowController sharedController];
  if ([controller handleDismissModalKeyEquivalent:event] ||
      [controller handleGlassTutorialKeyEquivalent:event] ||
      [controller handlePrimaryReturnKeyEquivalent:event] ||
      [controller handleAuthTabKeyEquivalent:event] ||
      [controller handleEmbeddedImportTabKeyEquivalent:event] ||
      [controller handleBottomNavigationArrowKeyEquivalent:event]) {
    return;
  }
  [super keyDown:event];
}

@end

#import "../../../import-prototype/nux-keypress-timing.inc.mm"
#import "../../../import-prototype/nux-glass-transition.inspector.inc.mm"
#import "../../../import-prototype/nux-keycap-design.inspector.inc.mm"

@implementation RadiusNuxWindowController

- (instancetype)init {
  self = [super init];
  if (self) _nuxKeycapDesign = RadiusNuxKeycapDesignDark;
  return self;
}

+ (instancetype)sharedController {
  static RadiusNuxWindowController* instance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    instance = [[RadiusNuxWindowController alloc] init];
  });
  return instance;
}

- (BOOL)startLaunchOverlay {
  if (self.browserHost) return NO;
  if (!self.panel || !self.panel.contentView) return NO;
  if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return NO;
  if (self.launchScrimPanel || self.launchScrimView || self.launchOverlayPanel || self.launchOverlayView) return NO;

  NSScreen* screen = self.panel.screen ?: NSScreen.mainScreen;
  if (!screen) return NO;
  NSRect screenFrame = screen.frame;
  if (NSIsEmptyRect(screenFrame)) return NO;

  NSRect contentWindowRect = [self.panel.contentView convertRect:self.panel.contentView.bounds toView:nil];
  NSRect contentScreenRect = [self.panel convertRectToScreen:contentWindowRect];
  NSRect targetRect = NSMakeRect(
    NSMinX(contentScreenRect) - NSMinX(screenFrame),
    NSMaxY(screenFrame) - NSMaxY(contentScreenRect),
    NSWidth(contentScreenRect),
    NSHeight(contentScreenRect));
  if (NSIsEmptyRect(targetRect)) return NO;

  RadiusNuxLaunchOverlayView* overlayView = [[RadiusNuxLaunchOverlayView alloc]
      initWithFrame:NSMakeRect(0.0, 0.0, NSWidth(screenFrame), NSHeight(screenFrame))
         targetRect:targetRect];
  if (!overlayView.ready) return NO;

  NSView* scrimView = [[NSView alloc] initWithFrame:NSMakeRect(0.0, 0.0, NSWidth(screenFrame), NSHeight(screenFrame))];
  scrimView.wantsLayer = YES;
  scrimView.layer.backgroundColor = NSColor.blackColor.CGColor;
  NSPanel* scrimPanel = [[NSPanel alloc]
      initWithContentRect:screenFrame
                styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                  backing:NSBackingStoreBuffered
                    defer:NO];
  scrimPanel.opaque = NO;
  scrimPanel.backgroundColor = NSColor.clearColor;
  scrimPanel.hasShadow = NO;
  scrimPanel.ignoresMouseEvents = YES;
  scrimPanel.floatingPanel = YES;
  scrimPanel.hidesOnDeactivate = NO;
  scrimPanel.releasedWhenClosed = NO;
  // The scrim dims only the desktop background. The pixel animation and NUX
  // remain undimmed foreground layers above it throughout the handoff.
  scrimPanel.level = NSStatusWindowLevel + 1;
  scrimPanel.collectionBehavior =
    NSWindowCollectionBehaviorCanJoinAllSpaces |
    NSWindowCollectionBehaviorFullScreenAuxiliary |
    NSWindowCollectionBehaviorTransient |
    NSWindowCollectionBehaviorIgnoresCycle;
  scrimPanel.contentView = scrimView;
  scrimPanel.alphaValue = 0.0;

  NSPanel* overlayPanel = [[NSPanel alloc]
      initWithContentRect:screenFrame
                styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                  backing:NSBackingStoreBuffered
                    defer:NO];
  overlayPanel.opaque = NO;
  overlayPanel.backgroundColor = NSColor.clearColor;
  overlayPanel.hasShadow = NO;
  overlayPanel.ignoresMouseEvents = YES;
  overlayPanel.floatingPanel = YES;
  overlayPanel.hidesOnDeactivate = NO;
  overlayPanel.releasedWhenClosed = NO;
  overlayPanel.level = NSStatusWindowLevel + 2;
  overlayPanel.collectionBehavior =
    NSWindowCollectionBehaviorCanJoinAllSpaces |
    NSWindowCollectionBehaviorFullScreenAuxiliary |
    NSWindowCollectionBehaviorTransient |
    NSWindowCollectionBehaviorIgnoresCycle;
  overlayPanel.contentView = overlayView;

  self.launchScrimPanel = scrimPanel;
  self.launchScrimView = scrimView;
  self.launchOverlayPanel = overlayPanel;
  self.launchOverlayView = overlayView;
  self.launchOverlayInProgress = YES;
  self.launchScrimDismissInProgress = NO;
  self.launchOriginalPanelLevel = self.panel.level;
  self.launchWindowLevelRaised = YES;
  self.panel.level = NSStatusWindowLevel + 3;
  self.panel.movableByWindowBackground = NO;

  __weak RadiusNuxWindowController* weakSelf = self;
  overlayView.onHandoffStart = ^{
    RadiusNuxWindowController* strongSelf = weakSelf;
    NSPanel* targetPanel = strongSelf.panel;
    if (!strongSelf || !targetPanel || !strongSelf.launchOverlayInProgress) {
      [strongSelf cancelLaunchOverlay];
      return;
    }

    [strongSelf renderSplashScene];
    targetPanel.alphaValue = 0.0;
    [targetPanel makeKeyAndOrderFront:nil];
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext* context) {
      context.duration = RadiusNuxLaunchOverlayHandoffDuration;
      context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
      targetPanel.animator.alphaValue = 1.0;
    }];
  };
  overlayView.onCompletion = ^{
    RadiusNuxWindowController* strongSelf = weakSelf;
    NSPanel* targetPanel = strongSelf.panel;
    if (!strongSelf || !targetPanel || !strongSelf.launchOverlayInProgress) {
      [strongSelf cancelLaunchOverlay];
      return;
    }

    strongSelf.launchOverlayInProgress = NO;
    targetPanel.alphaValue = 1.0;
    [targetPanel makeKeyAndOrderFront:nil];

    RadiusNuxLaunchOverlayView* completedOverlayView = strongSelf.launchOverlayView;
    NSPanel* completedOverlayPanel = strongSelf.launchOverlayPanel;
    strongSelf.launchOverlayView = nil;
    strongSelf.launchOverlayPanel = nil;
    [completedOverlayView stopAnimation];
    [completedOverlayPanel orderOut:nil];
    [completedOverlayPanel close];
  };

  [scrimPanel orderFrontRegardless];
  [NSAnimationContext runAnimationGroup:^(NSAnimationContext* context) {
    context.duration = RadiusNuxLaunchOverlayScrimFadeInDuration;
    context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
    scrimPanel.animator.alphaValue = RadiusNuxLaunchOverlayScrimOpacity;
  }];
  [overlayPanel orderFrontRegardless];
  [overlayView startAnimation];
  return YES;
}

- (void)cancelLaunchOverlay {
  NSView* scrimView = self.launchScrimView;
  NSPanel* scrimPanel = self.launchScrimPanel;
  RadiusNuxLaunchOverlayView* overlayView = self.launchOverlayView;
  NSPanel* overlayPanel = self.launchOverlayPanel;
  self.launchOverlayInProgress = NO;
  self.launchScrimDismissInProgress = NO;
  self.launchScrimView = nil;
  self.launchScrimPanel = nil;
  self.launchOverlayView = nil;
  self.launchOverlayPanel = nil;
  if (self.launchWindowLevelRaised && self.panel) {
    self.panel.level = self.launchOriginalPanelLevel;
  }
  self.launchWindowLevelRaised = NO;
  if (!self.browserHost) self.panel.movableByWindowBackground = YES;
  [scrimView removeFromSuperview];
  [scrimPanel orderOut:nil];
  [scrimPanel close];
  [overlayView stopAnimation];
  [overlayPanel orderOut:nil];
  [overlayPanel close];
}

- (void)dismissLaunchScrimAnimated:(BOOL)animated {
  NSPanel* scrimPanel = self.launchScrimPanel;
  if (!scrimPanel || self.launchScrimDismissInProgress) return;

  self.launchScrimDismissInProgress = YES;
  BOOL shouldAnimate = animated && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  if (!shouldAnimate) {
    [self cancelLaunchOverlay];
    return;
  }

  __weak RadiusNuxWindowController* weakSelf = self;
  [NSAnimationContext
    runAnimationGroup:^(NSAnimationContext* context) {
      context.duration = RadiusNuxLaunchOverlayScrimDismissDuration;
      context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
      scrimPanel.animator.alphaValue = 0.0;
    }
    completionHandler:^{
      RadiusNuxWindowController* strongSelf = weakSelf;
      if (!strongSelf || strongSelf.launchScrimPanel != scrimPanel) return;
      [strongSelf cancelLaunchOverlay];
    }];
}

- (BOOL)showInBrowserView:(NSView*)view data:(NSDictionary*)data {
  return [self showInBrowserView:view data:data settingsImport:NO];
}

- (BOOL)showInSettingsView:(NSView*)view data:(NSDictionary*)data {
  return [self showInBrowserView:view data:data settingsImport:YES];
}

- (BOOL)showInBrowserView:(NSView*)view data:(NSDictionary*)data settingsImport:(BOOL)settingsImport {
  // Refuse reuse instead of silently detaching an in-flight setup/import.
  if (self.panel || self.browserHost || !view.window) return NO;
  RadiusNuxBrowserHost* host = settingsImport ? [[RadiusNuxBrowserHost alloc] initWithSettingsView:view] : [[RadiusNuxBrowserHost alloc] initWithBrowserView:view];
  if (!host) return NO;
  self.browserHost = host;
  // Legacy scenes use the panel spelling, but only NSWindow APIs. No NSPanel
  // is allocated in this path; panel and Electron's native window are identical.
  self.panel = (NSPanel*)host.window;
  self.backdropView = host.overlay;
  self.sceneView = [[FlippedView alloc] initWithFrame:host.overlay.bounds];
  self.sceneView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  self.sceneView.wantsLayer = YES;
  [host.overlay addSubview:self.sceneView];
  __weak RadiusNuxWindowController* weakSelf = self;
  host.handleEvent = ^BOOL(NSEvent* event) {
    RadiusNuxWindowController* controller = weakSelf;
    return [controller handleDismissModalKeyEquivalent:event] ||
           [controller handleGlassTutorialKeyEquivalent:event] ||
           [controller handlePrimaryReturnKeyEquivalent:event] ||
           [controller handleAuthTabKeyEquivalent:event] ||
           [controller handleEmbeddedImportTabKeyEquivalent:event] ||
           [controller handleBottomNavigationArrowKeyEquivalent:event];
  };
  host.onClosed = ^{
    RadiusNuxWindowController* controller = weakSelf;
    [controller close];
  };
  if ([self showWithData:data]) return YES;
  [host detach]; self.browserHost = nil; self.panel = nil;
  self.backdropView = nil; self.sceneView = nil;
  return NO;
}

- (BOOL)completeInBrowserWindow {
  RadiusNuxBrowserHost* host = self.browserHost;
  if (!host) return NO;
  [self invalidateTimers];
  __weak RadiusNuxWindowController* weakSelf = self;
  return [host complete:^{
    RadiusNuxWindowController* controller = weakSelf;
    if (controller.browserHost == host) [controller close];
  }];
}

- (BOOL)showWithData:(NSDictionary*)data {
  if (self.browserHost.finishing || self.browserHost.detached) return NO;
  self.configuration = data ?: @{};
  self.accountAuthenticated = [data[@"accountAuthenticated"] boolValue];
  self.nuxAccentHex = NativeString(data[@"nuxColor"], @"");
  [self registerDisplayFontFromAssets];
  self.firstName = NativeString(DictionaryValue(data, @"firstName"), @"there");
  self.lastName = NativeString(DictionaryValue(data, @"lastName"), @"");
  NSString* requestedPhase = NativeString(DictionaryValue(data, @"phase"), @"splash");
  requestedPhase = requestedPhase.length > 0 ? requestedPhase : @"splash";
  self.phase = @"";
  self.nuxTutorialStep = 0;
  self.nuxTutorialPaused = NO;
  self.nuxTutorialSpeedIndex = 0;
  self.analyticsPhase = @"";
  self.subscriptionSceneReached = [requestedPhase isEqualToString:@"subscription"] || [requestedPhase isEqualToString:@"privacy"] || [requestedPhase isEqualToString:@"default-browser"] || [requestedPhase isEqualToString:@"stamp"];
  self.startupAnimationCompletionEmitted = NO;
  self.selectedPrivacyChoice = @"";
  self.selectedDefaultBrowserChoice = @"";
  self.privacyNextButton = nil;
  self.defaultBrowserNextButton = nil;
  self.stampFinishButton = nil;
  self.stampStatusLabel = nil;
  self.stampActionButtons = @[];
  self.stampSharingPicker = nil;
  self.stampConfettiShown = NO;
  [self updateSubscriptionDeviceCode:@"" url:@"" provider:@""];

  BOOL createdPanel = self.panel == nil;
  if (!self.panel) {
    const CGFloat panelWidth = 1180.0;
    const CGFloat panelHeight = 720.0;
    self.panel = [[RadiusNuxPanel alloc] initWithContentRect:NSMakeRect(0, 0, panelWidth, panelHeight)
                                                styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskFullSizeContentView
                                                  backing:NSBackingStoreBuffered
                                                    defer:NO];
    self.panel.titleVisibility = NSWindowTitleHidden;
    self.panel.titlebarAppearsTransparent = YES;
    self.panel.movableByWindowBackground = YES;
    self.panel.becomesKeyOnlyIfNeeded = NO;
    // Keep the manually wired auth-field key-view loop; automatic recalculation
    // would overwrite nextKeyView with a geometry-derived loop.
    self.panel.autorecalculatesKeyViewLoop = NO;
    self.panel.releasedWhenClosed = NO;
    self.panel.hidesOnDeactivate = NO;
    self.panel.acceptsMouseMovedEvents = YES;
    self.panel.delegate = self;
    self.panel.opaque = NO;
    self.panel.backgroundColor = NSColor.clearColor;
    self.panel.hasShadow = YES;

    self.backdropView = [[NuxBrowserImportBackdropView alloc] initWithFrame:NSMakeRect(0, 0, panelWidth, panelHeight)];
    self.backdropView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.panel.contentView = self.backdropView;

    self.sceneView = [[FlippedView alloc] initWithFrame:self.backdropView.bounds];
    self.sceneView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.sceneView.wantsLayer = YES;
    self.sceneView.layer.backgroundColor = NSColor.clearColor.CGColor;
    [self.backdropView addSubview:self.sceneView];
  }
  if (!self.browserHost) {
    self.panel.appearance = nil; // Follow macOS, just like Settings.
    RadiusAgentActivateApp();
    [self.panel center];
    RadiusAgentApplyWindowPlacement(self.panel);
  }
  BOOL shouldAnimateLaunchOverlay = NO; // Settings-backed NUX never paints a separate launch overlay.
  if (self.browserHost) {
    [self.browserHost keepOverlayAboveBrowser];
  } else if (shouldAnimateLaunchOverlay) {
    self.panel.alphaValue = 0.0;
    [self.panel orderFront:nil];
  } else {
    self.panel.alphaValue = 1.0;
    [self.panel makeKeyAndOrderFront:nil];
  }
  if ([requestedPhase isEqualToString:@"import"]) {
    [self renderImportLoadingScene];
  } else if ([requestedPhase isEqualToString:@"import-result"]) {
    [self renderSettingsImportResultScene];
  } else if ([requestedPhase isEqualToString:@"appearance"]) {
    [self renderSettingsAppearanceScene];
  } else if ([requestedPhase isEqualToString:@"password-setup"]) {
    [self renderPasswordSetupScene];
  } else if ([requestedPhase isEqualToString:@"subscription"]) {
    [self renderSubscriptionScene];
  } else if ([requestedPhase isEqualToString:@"privacy"]) {
    [self renderPrivacyScene];
  } else if ([requestedPhase isEqualToString:@"default-browser"]) {
    [self renderDefaultBrowserScene];
  } else if ([requestedPhase isEqualToString:@"stamp"]) {
    [self renderStampRevealScene];
  } else if ([requestedPhase isEqualToString:@"auth"]) {
    [self renderAuthFormSceneWithMode:NativeString(data[@"authMode"],@"signup") email:@"" error:@"" busy:NO];
  } else if ([requestedPhase isEqualToString:@"intro"]) {
    [self renderIntroScene];
  } else if ([requestedPhase isEqualToString:@"welcome"]) {
    [self renderWelcomeScene];
  } else if ([requestedPhase isEqualToString:@"postcard"]) {
    [self resetPostcardAnimationState];
    self.readingCardStep = 3;
    [self renderPostcardScene];
  } else {
    [self renderInitialSplashScene];
  }
  if (shouldAnimateLaunchOverlay) {
    if ([self startLaunchOverlay]) {
      [self.splashTimer invalidate];
      self.splashTimer = nil;
    } else {
      self.panel.alphaValue = 1.0;
      [self.panel makeKeyAndOrderFront:nil];
    }
  }
  [self scheduleConfiguredImagePreload];
  return YES;
}

- (BOOL)updateWithData:(NSDictionary*)data {
  if (!self.panel || self.browserHost.finishing || self.browserHost.detached) return NO;
  // Only main's successful account callback grants this presentation state.
  // A replayed welcome/optional phase is not evidence of successful login.
  if (data[@"accountAuthenticated"] != nil)
    self.accountAuthenticated = [data[@"accountAuthenticated"] boolValue];
  [self.browserHost keepOverlayAboveBrowser];
  [self mergeConfigurationWithData:data ?: @{}];
  NSMutableDictionary* hostConfiguration = [self.configuration mutableCopy];
  for (NSString* key in @[@"nuxColor", @"nuxColorError"])
    if ([data[key] isKindOfClass:NSString.class]) hostConfiguration[key] = data[key];
  self.configuration = hostConfiguration;
  if ([data[@"nuxColor"] isKindOfClass:NSString.class]) self.nuxAccentHex = data[@"nuxColor"];
  [self preloadConfiguredNuxImages];
  id harnessConnectionBusyValue = DictionaryValue(data, @"harnessConnectionBusy");
  id harnessConnectionErrorValue = DictionaryValue(data, @"harnessConnectionError");
  if (harnessConnectionBusyValue || harnessConnectionErrorValue) {
    BOOL busy = [harnessConnectionBusyValue respondsToSelector:@selector(boolValue)]
                  ? [harnessConnectionBusyValue boolValue]
                  : self.harnessConnectionBusy;
    NSString* error = harnessConnectionErrorValue
                        ? NativeString(harnessConnectionErrorValue, @"")
                        : (self.apiKeyErrorLabel.stringValue ?: @"");
    [self updateHarnessConnectionBusy:busy error:error];
  }
  NSString* phase = NativeString(DictionaryValue(data, @"phase"), @"");
  if ([phase isEqualToString:@"auth"]) self.accountAuthenticated = NO;
  [self updateSkipOnboardingForPhase:phase.length ? phase : self.phase];
  NSString* firstName = NativeString(DictionaryValue(data, @"firstName"), self.firstName ?: @"there");
  NSString* lastName = NativeString(DictionaryValue(data, @"lastName"), self.lastName ?: @"");
  self.firstName = firstName.length > 0 ? firstName : @"there";
  self.lastName = lastName;
  if (self.launchOverlayInProgress && phase.length > 0 && ![phase isEqualToString:@"splash"]) {
    [self cancelLaunchOverlay];
    self.panel.alphaValue = 1.0;
    [self.panel makeKeyAndOrderFront:nil];
  }

  if (phase.length == 0) {
    if ([self.phase isEqualToString:@"stamp"]) {
      [self renderStampRevealScene];
    }
    return YES;
  }

  if ([phase isEqualToString:@"auth"]) {
    NSString* authMode = NativeString(DictionaryValue(data, @"authMode"), self.authSignupMode ? @"signup" : @"signin");
    NSString* currentEmail = RadiusNuxAuthIsVerificationStep(self.authStep) ? (self.authVerificationEmail ?: @"") : (self.authEmailField.stringValue ?: @"");
    NSString* email = NativeString(DictionaryValue(data, @"email"), currentEmail);
    NSString* authStep = NativeString(DictionaryValue(data, @"authStep"), @"credentials");
    NSString* error = NativeString(DictionaryValue(data, @"error"), @"");
    id busyValue = DictionaryValue(data, @"busy");
    BOOL busy = [busyValue respondsToSelector:@selector(boolValue)] ? [busyValue boolValue] : NO;
    BOOL nextSignupMode = ![authMode isEqualToString:@"signin"];
    BOOL nextVerificationStep = RadiusNuxAuthIsVerificationStep(authStep);
    BOOL currentVerificationStep = RadiusNuxAuthIsVerificationStep(self.authStep);
    if ([self.phase isEqualToString:@"auth"] && self.authFormPane && self.authSignupMode == nextSignupMode && currentVerificationStep == nextVerificationStep) {
      [self updateAuthFormWithEmail:email error:error busy:busy];
      return YES;
    }
    [self renderAuthFormSceneWithMode:authMode email:email error:error busy:busy authStep:authStep];
    return YES;
  }
  if ([phase isEqualToString:@"welcome"]) {
    [self renderWelcomeScene];
    return YES;
  }
  if ([phase isEqualToString:@"import"]) {
    if ([self.phase isEqualToString:@"import"] && self.currentSceneContainer.superview == self.sceneView) {
      return YES;
    }
    [self renderImportLoadingScene];
    return YES;
  }
  if ([phase isEqualToString:@"subscription"]) {
    NSString* deviceCode = NativeString(DictionaryValue(data, @"subscriptionDeviceCode"), @"");
    NSString* deviceCodeUrl = NativeString(DictionaryValue(data, @"subscriptionDeviceCodeUrl"), @"");
    NSString* deviceCodeProvider = NativeString(DictionaryValue(data, @"subscriptionDeviceCodeProvider"), @"");
    [self updateSubscriptionDeviceCode:deviceCode url:deviceCodeUrl provider:deviceCodeProvider];
    [self renderSubscriptionScene];
    return YES;
  }
  if ([phase isEqualToString:@"password-setup"]) {
    [self renderPasswordSetupScene];
    return YES;
  }
  if ([phase isEqualToString:@"appearance"]) {
    [self renderSettingsAppearanceScene];
    return YES;
  }
  if ([phase isEqualToString:@"import-result"]) {
    [self renderSettingsImportResultScene];
    return YES;
  }
  if ([phase isEqualToString:@"privacy"]) {
    [self renderPrivacyScene];
    return YES;
  }
  if ([phase isEqualToString:@"default-browser"]) {
    [self renderDefaultBrowserScene];
    return YES;
  }
  if ([phase isEqualToString:@"stamp"]) {
    [self renderStampRevealScene];
    return YES;
  }
  if ([phase isEqualToString:@"postcard"]) {
    self.readingCardStep = 3;
    self.hasRenderedPostcardCard = NO;
    [self renderPostcardScene];
    return YES;
  }
  if ([phase isEqualToString:@"intro"]) {
    [self renderIntroScene];
    return YES;
  }
  if ([phase isEqualToString:@"splash"]) {
    if (!self.nuxUnboxingCover) [self renderSplashScene];
    return YES;
  }
  return NO;
}

- (BOOL)focus {
  if (self.browserHost.detached) return NO;
  [self.browserHost keepOverlayAboveBrowser];
  RadiusAgentActivateApp();
  if (!self.panel) return NO;
  if (self.launchOverlayInProgress && self.launchOverlayPanel) {
    [self.launchOverlayPanel orderFrontRegardless];
    return YES;
  }
  if (self.panel.isMiniaturized) {
    [self.panel deminiaturize:nil];
  }
  [self.panel orderFrontRegardless];
  [self.panel makeKeyAndOrderFront:nil];
  [self orderNuxUnboxingPanels];
  return YES;
}

- (BOOL)isVisible {
  return self.panel != nil && self.panel.isVisible;
}

- (BOOL)close {
  [self dismissNuxPrototypingTools];
  RadiusNuxBrowserHost* browserHost = self.browserHost;
  [browserHost detach];
  [self invalidateTimers];
  [self cancelLaunchOverlay];
  self.browserHost = nil;
  NSPanel* panel = self.panel;
  self.panel = nil;
  self.backdropView = nil;
  self.sceneView = nil;
  self.currentSceneContainer = nil;
  self.embeddedImportContentView = nil;
  self.embeddedImportForwardActionButton = nil;
  self.defaultBrowserNextButton = nil;
  self.stampFinishButton = nil;
  self.stampStatusLabel = nil;
  self.stampActionButtons = @[];
  self.stampSharingPicker = nil;
  self.stampConfettiShown = NO;
  self.selectedDefaultBrowserChoice = @"";
  self.subscriptionDeviceCodeOverlay = nil;
  self.subscriptionDeviceCodeModal = nil;
  [self updateSubscriptionDeviceCode:@"" url:@"" provider:@""];
  if (!panel) return NO;
  if (browserHost) {
    // Electron owns the NSWindow. Only release our view lease and callback.
    InvokeNuxCloseCallback(browserHost.completed);
    return YES;
  }
  [panel orderOut:nil];
  [panel close];
  return YES;
}

- (FlippedView*)installImportContentViewWithSize:(NSSize)contentSize delegate:(id<NSWindowDelegate>)delegate {
  if (!self.panel || !self.sceneView) return nil;
  BOOL isAlreadyImportPhase = [self.phase isEqualToString:@"import"] && self.currentSceneContainer.superview == self.sceneView;
  FlippedView* scene = isAlreadyImportPhase ? self.currentSceneContainer :
    [self sceneContainerForPhase:@"import" animated:[self shouldAnimateToPhase:@"import"] direction:1.0 resetTimers:YES];
  [self invalidateTimers];
  // Substeps own a full Settings page, not a second decorated card.
  for (NSView* view in [scene.subviews copy]) [view removeFromSuperview];
  self.panel.delegate = delegate;
  self.embeddedImportForwardActionButton = nil;
  FlippedView* panelContent = [[FlippedView alloc] initWithFrame:scene.bounds];
  panelContent.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  panelContent.wantsLayer = YES;
  [scene addSubview:panelContent];
  self.embeddedImportContentView = panelContent;
  if (isAlreadyImportPhase && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    CABasicAnimation* fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
    fade.fromValue = @0; fade.toValue = @1; fade.duration = RadiusInteractionDuration;
    [panelContent.layer addAnimation:fade forKey:@"nux-import-content-opacity-in"];
  }
  RadiusAgentActivateApp();
  [self.panel makeKeyAndOrderFront:nil];
  [self addBottomNavigationToScene:scene];
  return panelContent;
}

- (BOOL)dismissImportContentAnimated:(BOOL)animated closeWindow:(BOOL)closeWindow {
  if (!self.panel) return NO;
  NSPanel* panel = self.panel;
  panel.delegate = self;
  // A confirmed review remains visible until the appearance payload arrives.
  // Never fade to the empty import host while main publishes the selection.
  if(!closeWindow&&self.nuxSpaceSetupPage.window==panel&&self.nuxSpaceSetupContent.superview){
    self.embeddedImportForwardActionButton=nil;
    return YES;
  }
  FlippedView* importContent = self.embeddedImportContentView;
  self.embeddedImportContentView = nil;

  void (^finish)(void) = ^{
    if (importContent.superview) {
      [importContent removeFromSuperview];
    }
    if (closeWindow) {
      panel.alphaValue = 1.0;
      [self close];
    }
  };

  if (!animated || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    finish();
    return YES;
  }

  BOOL hasImportContent = importContent && importContent.superview;
  if (!hasImportContent && !closeWindow) {
    finish();
    return YES;
  }
  if (hasImportContent) {
    importContent.wantsLayer = YES;
    // If dismissal interrupts the incoming fade, start at its visible opacity.
    CALayer* presentation = (CALayer*)importContent.layer.presentationLayer;
    CGFloat opacity = presentation ? presentation.opacity : importContent.alphaValue;
    [importContent.layer removeAnimationForKey:@"nux-import-content-opacity-in"];
    importContent.alphaValue = opacity;
  }

  [NSAnimationContext
    runAnimationGroup:^(NSAnimationContext* context) {
      context.duration = RadiusInteractionDuration;
      context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
      if (hasImportContent) importContent.animator.alphaValue = 0.0;
      if (closeWindow) {
        if (self.browserHost) self.browserHost.overlay.animator.alphaValue = 0.0;
        else panel.animator.alphaValue = 0.0;
      }
    }
    completionHandler:finish];

  return YES;
}

- (BOOL)forgetPanelIfPanel:(NSPanel*)panel notifyClose:(BOOL)notifyClose {
  if (!panel || self.panel != panel) return NO;
  [self invalidateTimers];
  [self cancelLaunchOverlay];
  self.panel = nil;
  self.backdropView = nil;
  self.sceneView = nil;
  self.currentSceneContainer = nil;
  self.embeddedImportContentView = nil;
  self.stampFinishButton = nil;
  self.stampStatusLabel = nil;
  self.stampActionButtons = @[];
  self.stampSharingPicker = nil;
  if (notifyClose) {
    InvokeNuxCloseCallback();
  }
  return YES;
}

- (void)windowWillClose:(NSNotification*)notification {
  (void)notification;
  [self invalidateTimers];
  [self cancelLaunchOverlay];
  self.panel = nil;
  self.backdropView = nil;
  self.sceneView = nil;
  self.currentSceneContainer = nil;
  self.embeddedImportContentView = nil;
  self.stampFinishButton = nil;
  self.stampStatusLabel = nil;
  self.stampActionButtons = @[];
  self.stampSharingPicker = nil;
  InvokeNuxCloseCallback();
}

- (NSDictionary*)assetDictionary {
  id assetsValue = DictionaryValue(self.configuration, @"assets");
  return [assetsValue isKindOfClass:NSDictionary.class] ? (NSDictionary*)assetsValue : @{};
}

- (NSArray*)agentHarnesses {
  return NativeArray(DictionaryValue(self.configuration, @"agentHarnesses"));
}

- (NSDictionary*)agentHarnessForId:(NSString*)harnessId {
  NSString* normalizedHarnessId = harnessId ?: @"";
  for (id rawHarness in [self agentHarnesses]) {
    NSDictionary* harness = NativeDictionary(rawHarness);
    if (!harness) continue;
    if ([NativeString(DictionaryValue(harness, @"id"), @"") isEqualToString:normalizedHarnessId]) {
      return harness;
    }
  }
  return nil;
}

- (NSDictionary*)setupLaneForHarness:(NSDictionary*)harness credentialType:(NSString*)credentialType {
  NSString* normalizedCredentialType = credentialType ?: @"";
  for (id rawLane in NativeArray(DictionaryValue(harness, @"setupLanes"))) {
    NSDictionary* lane = NativeDictionary(rawLane);
    if (!lane) continue;
    if ([NativeString(DictionaryValue(lane, @"credentialType"), @"") isEqualToString:normalizedCredentialType]) {
      return lane;
    }
  }
  return nil;
}

- (BOOL)isSubscriptionProviderAuthenticated:(NSString*)providerId {
  NSString* normalizedProviderId = providerId ?: @"";
  if (normalizedProviderId.length == 0) return NO;
  NSArray* authenticatedHarnesses = NativeArray(DictionaryValue(self.configuration, @"authenticatedHarnesses"));
  for (id value in authenticatedHarnesses) {
    if ([value isKindOfClass:NSString.class] && [(NSString*)value isEqualToString:normalizedProviderId]) {
      return YES;
    }
  }
  return NO;
}

- (BOOL)hasAuthenticatedSubscriptionSelection {
  NSString* selectedProvider = self.selectedSubscriptionProvider ?: @"";
  return selectedProvider.length > 0 && [self isSubscriptionProviderAuthenticated:selectedProvider];
}

- (NSString*)setupSubtitleForSubscriptionProvider:(NSDictionary*)provider {
  NSMutableArray<NSString*>* labels = [NSMutableArray array];
  NSMutableSet<NSString*>* seenLabels = [NSMutableSet set];
  for (id rawLane in NativeArray(DictionaryValue(provider, @"setupLanes"))) {
    NSDictionary* lane = NativeDictionary(rawLane);
    if (!lane) continue;
    NSString* label = NativeString(DictionaryValue(lane, @"label"), @"");
    if (label.length == 0 || [seenLabels containsObject:label]) continue;
    [labels addObject:label];
    [seenLabels addObject:label];
  }
  return labels.count > 0 ? [labels componentsJoinedByString:@" · "] : @"";
}

- (void)registerDisplayFontFromAssets {
  NSArray<NSString*>* fontAssetKeys = @[
    @"sansRegularFontPath",
    @"sansMediumFontPath",
    @"accentFontPath",
    @"monoRegularFontPath",
    @"monoMediumFontPath",
  ];
  for (NSString* assetKey in fontAssetKeys) {
    NSString* fontPath = NativeString(DictionaryValue([self assetDictionary], assetKey), @"");
    RadiusNuxRegisterDisplayFontAtPath(fontPath);
  }
}

- (void)mergeConfigurationWithData:(NSDictionary*)data {
  if (!data) return;
  NSMutableDictionary* merged = [self.configuration mutableCopy] ?: [NSMutableDictionary dictionary];
  id assetsValue = DictionaryValue(data, @"assets");
  if ([assetsValue isKindOfClass:NSDictionary.class]) {
    NSMutableDictionary* mergedAssets = [[self assetDictionary] mutableCopy] ?: [NSMutableDictionary dictionary];
    [mergedAssets addEntriesFromDictionary:(NSDictionary*)assetsValue];
    merged[@"assets"] = mergedAssets;
  }
  id firstNameValue = DictionaryValue(data, @"firstName");
  if (firstNameValue) merged[@"firstName"] = firstNameValue;
  if ([data[@"authHandoffReady"] isKindOfClass:NSNumber.class]) merged[@"authHandoffReady"] = data[@"authHandoffReady"];
  id lastNameValue = DictionaryValue(data, @"lastName");
  if (lastNameValue) merged[@"lastName"] = lastNameValue;
  // Replace the complete metadata snapshot, including its session identity.
  // Keeping the pre-import snapshot makes native actions target a stale session.
  id passwordSetupValue = DictionaryValue(data, @"passwordSetup");
  if ([passwordSetupValue isKindOfClass:NSDictionary.class]) {
    merged[@"passwordSetup"] = [passwordSetupValue copy];
  }
  if ([data[@"importResult"] isKindOfClass:NSDictionary.class]) merged[@"importResult"] = [data[@"importResult"] copy];
  if ([data[@"nuxLook"] isKindOfClass:NSDictionary.class]) merged[@"nuxLook"] = [data[@"nuxLook"] copy];
  if ([data[@"nuxWorkspace"] isKindOfClass:NSDictionary.class]) merged[@"nuxWorkspace"] = [data[@"nuxWorkspace"] copy];
  id agentHarnessesValue = DictionaryValue(data, @"agentHarnesses");
  if ([agentHarnessesValue isKindOfClass:NSArray.class]) {
    merged[@"agentHarnesses"] = agentHarnessesValue;
  }
  id authenticatedHarnessesValue = DictionaryValue(data, @"authenticatedHarnesses");
  if ([authenticatedHarnessesValue isKindOfClass:NSArray.class]) {
    merged[@"authenticatedHarnesses"] = authenticatedHarnessesValue;
  }
  self.configuration = merged;
  [self registerDisplayFontFromAssets];
}

- (NSImage*)imageForAssetKey:(NSString*)key fallbackAccountAsset:(NSString*)fallback {
  NSString* path = NativeString(DictionaryValue([self assetDictionary], key), @"");
  if (path.length > 0) {
    NSImage* image = [self cachedImageForPath:path];
    if (image) return image;
  }
  return fallback.length > 0 ? [self cachedAccountAssetImage:fallback] : nil;
}

- (NSMutableDictionary<NSString*, NSImage*>*)mutableAssetImageCache {
  if (!self.assetImageCache) {
    self.assetImageCache = [NSMutableDictionary dictionary];
  }
  return self.assetImageCache;
}

- (NSImage*)cachedImageForPath:(NSString*)path {
  NSString* normalizedPath = path ?: @"";
  if (normalizedPath.length == 0) return nil;

  NSImage* cachedImage = self.assetImageCache[normalizedPath];
  if (cachedImage) return cachedImage;

  NSImage* image = [[NSImage alloc] initWithContentsOfFile:normalizedPath];
  if (image) {
    [image setCacheMode:NSImageCacheAlways];
    [self.mutableAssetImageCache setObject:image forKey:normalizedPath];
  }
  return image;
}

- (NSImage*)cachedAccountAssetImage:(NSString*)fileName {
  NSString* normalizedName = fileName ?: @"";
  if (normalizedName.length == 0) return nil;

  NSString* cacheKey = [@"account:" stringByAppendingString:normalizedName];
  NSImage* cachedImage = self.assetImageCache[cacheKey];
  if (cachedImage) return cachedImage;

  NSImage* image = AccountHeroAssetImage(normalizedName);
  if (image) {
    [image setCacheMode:NSImageCacheAlways];
    [self.mutableAssetImageCache setObject:image forKey:cacheKey];
  }
  return image;
}

- (void)preloadImagePaths:(NSArray<NSString*>*)paths {
  for (NSString* path in paths ?: @[]) {
    if (![path isKindOfClass:NSString.class] || path.length == 0) continue;
    [self cachedImageForPath:path];
  }
}

- (void)preloadConfiguredNuxImages {
  NSDictionary* assets = [self assetDictionary];
  NSArray<NSString*>* keys = @[
    @"splashLogoImagePath",
    @"authLogoImagePath",
    @"ghosttyLogoImagePath",
    @"stampImagePath",
    @"stampGrayImagePath",
    @"stampColorImagePath",
    @"subscriptionHeroImagePath",
    @"privacyHeroImagePath",
    @"defaultBrowserHeroImagePath",
    @"stampPageBackgroundImagePath",
  ];
  for (NSString* key in keys) {
    NSString* path = NativeString(DictionaryValue(assets, key), @"");
    if (path.length > 0) {
      [self cachedImageForPath:path];
    }
  }

  [self preloadImagePaths:[self cardOpeningFramePaths]];
}

- (void)scheduleConfiguredImagePreload {
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.05 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    if (!self.panel) return;
    [self preloadConfiguredNuxImages];
  });
}

- (void)invalidateTimers {
  [self stopNuxUnboxing];
  [self.nuxTutorialPlaybackTimer invalidate];
  self.nuxTutorialPlaybackTimer=nil;
  [self.splashTimer invalidate];
  self.splashTimer = nil;
  [self.introTimer invalidate];
  self.introTimer = nil;
  [self.cardFrameTimer invalidate];
  self.cardFrameTimer = nil;
  [self.readingCardTimer invalidate];
  self.readingCardTimer = nil;
}

- (void)resetPostcardAnimationState {
  self.cardFrameIndex = 0;
  self.readingCardStep = 0;
  self.hasRenderedPostcardCard = NO;
  self.lastPostcardCardWidth = 0.0;
  self.lastPostcardReadingStep = 0;
  self.importStartRequested = NO;
}


- (void)removeSceneSubviews {
  self.nuxSpaceSetupPage=nil;self.nuxSpaceSetupContent=nil;
  self.nuxTutorialDemo=nil;
  for (NSView* subview in [self.sceneView.subviews copy]) {
    [subview removeFromSuperview];
  }
  self.currentSceneContainer = nil;
}

- (void)clearScene {
  [self dismissNuxPrototypingTools];
  [self invalidateTimers];
  [self removeSceneSubviews];
}

- (BOOL)shouldAnimateToPhase:(NSString*)phase {
  return self.sceneView.subviews.count > 0 && ![self.phase isEqualToString:phase ?: @""];
}

- (void)emitAnalyticsStepViewedIfNeeded:(NSString*)phase {
  NSString* normalizedPhase = phase ?: @"";
  if ([self.analyticsPhase isEqualToString:normalizedPhase]) return;
  self.analyticsPhase = normalizedPhase;
  if (normalizedPhase.length > 0) {
    EmitNuxActionPayload(@{
      @"type" : @"analytics-step-viewed",
      @"step" : normalizedPhase,
    });
  }
}

- (void)updateSkipOnboardingForPhase:(NSString*)phase {
  if (!self.panel) return;

  // A sibling of sceneView: optional setup can change without losing Skip.
  // Hide synchronously at the account boundary, including native Back/reauth.
  if ([phase isEqualToString:@"auth"]) self.accountAuthenticated = NO;
  if (self.backdropView && (!self.skipOnboardingButton || self.skipOnboardingButton.superview != self.backdropView)) {
    [self.skipOnboardingButton removeFromSuperview];
    RadiusSettingsActionButton* skip=RadiusOnboardingAction(@"Skip onboarding",self,@selector(skipOnboarding:),NO);
    skip.font=[NSFont systemFontOfSize:13 weight:NSFontWeightRegular];
    skip.plain=YES;
    skip.backgroundless=YES;
    self.skipOnboardingButton=skip;
    self.skipOnboardingButton.identifier=@"nux-skip-onboarding";
    self.skipOnboardingButton.accessibilityHelp=@"Skip optional setup. Signing in to your account is still required.";
    self.skipOnboardingButton.autoresizingMask=NSViewMinXMargin|NSViewMaxYMargin;
    [self.backdropView addSubview:self.skipOnboardingButton positioned:NSWindowAbove relativeTo:nil];
  }
  self.skipOnboardingButton.frame=NSMakeRect(MAX(0,NSWidth(self.backdropView.bounds)-180),16,160,32);
  BOOL optionalPhase=[@[@"welcome",@"postcard",@"subscription",@"import",@"import-result",
    @"appearance",@"password-setup",@"privacy",@"default-browser",@"stamp"] containsObject:phase ?: @""];
  BOOL canSkip=self.accountAuthenticated && optionalPhase && ![self.configuration[@"authenticationOnly"] boolValue];
  if (!canSkip && self.panel.firstResponder==self.skipOnboardingButton)
    [self.panel makeFirstResponder:nil];
  self.skipOnboardingButton.hidden=!canSkip;
  self.skipOnboardingButton.enabled=canSkip;
  self.skipOnboardingButton.accessibilityElement=canSkip;
}

- (void)updateWindowControlsForPhase:(NSString*)phase animated:(BOOL)animated {
  if (!self.panel) return;
  [self updateSkipOnboardingForPhase:phase];
  NSString* normalizedPhase = phase ?: @"";
  BOOL shouldShow =
    normalizedPhase.length > 0 &&
    ![normalizedPhase isEqualToString:@"splash"] &&
    ![normalizedPhase isEqualToString:@"intro"];
  if (shouldShow) {
    [self dismissLaunchScrimAnimated:animated];
  }
  NSArray<NSNumber*>* buttonTypes = @[
    @(NSWindowCloseButton),
    @(NSWindowMiniaturizeButton),
    @(NSWindowZoomButton),
  ];
  NSMutableArray<NSButton*>* buttons = [NSMutableArray arrayWithCapacity:buttonTypes.count];
  for (NSNumber* buttonType in buttonTypes) {
    NSButton* button = [self.panel standardWindowButton:(NSWindowButton)buttonType.integerValue];
    if (button) [buttons addObject:button];
  }

  if (!shouldShow && !self.nuxTutorialStandalonePreview) {
    for (NSButton* button in buttons) {
      button.hidden = YES;
      button.alphaValue = 1.0;
    }
    return;
  }

  BOOL shouldFadeIn =
    animated &&
    !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion &&
    [buttons indexOfObjectPassingTest:^BOOL(NSButton* button, NSUInteger index, BOOL* stop) {
      (void)index;
      (void)stop;
      return button.hidden;
    }] != NSNotFound;
  for (NSButton* button in buttons) {
    button.hidden = NO;
    button.alphaValue = shouldFadeIn ? 0.0 : 1.0;
  }
  if (!shouldFadeIn) return;

  [NSAnimationContext runAnimationGroup:^(NSAnimationContext* context) {
    context.duration = RadiusInteractionDuration;
    context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
    for (NSButton* button in buttons) {
      button.animator.alphaValue = 1.0;
    }
  }];
}

- (void)skipOnboarding:(id)sender {
  if(self.nuxConfirmationOverlay || !self.accountAuthenticated ||
     self.skipOnboardingButton.hiddenOrHasHiddenAncestor || !self.skipOnboardingButton.enabled)return;
  [self.nuxTutorialPlaybackTimer invalidate];self.nuxTutorialPlaybackTimer=nil;
  EmitNuxActionPayload(@{@"type":@"skip-onboarding"});
}

- (FlippedView*)sceneContainerForPhase:(NSString*)phase
                              animated:(BOOL)animated
                             direction:(CGFloat)direction
                           resetTimers:(BOOL)resetTimers {
  if (resetTimers) {
    [self invalidateTimers];
  }
  self.nuxSpaceSetupPage=nil;self.nuxSpaceSetupContent=nil;

  NSRect bounds = self.sceneView.bounds;
  if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) animated = NO;
  NSArray<NSView*>* outgoingViews = [self.sceneView.subviews copy];
  FlippedView* incoming = [[FlippedView alloc] initWithFrame:bounds];
  incoming.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  incoming.wantsLayer = YES;
  incoming.layer.backgroundColor = NSColor.clearColor.CGColor;
  self.phase = phase ?: @"";
  if (![self.phase isEqual:@"intro"] && ![self.phase isEqual:@"splash"]) {
    self.nuxTutorialDemo = nil;
    [self dismissNuxPrototypingTools];
  }
  [self emitAnalyticsStepViewedIfNeeded:self.phase];
  [self updateWindowControlsForPhase:self.phase animated:animated];
  self.currentSceneContainer = incoming;

  if (!animated || outgoingViews.count == 0) {
    for (NSView* view in outgoingViews) {
      [view removeFromSuperview];
    }
    [self.sceneView addSubview:incoming];
    return incoming;
  }

  self.sceneTransitionGeneration += 1;
  CFTimeInterval duration = RadiusNuxNarrativeDuration;
  CAMediaTimingFunction* timing = RadiusNuxNarrativeTiming();

  incoming.layer.opacity = 1.0;
  incoming.layer.transform = CATransform3DIdentity;
  [self.sceneView addSubview:incoming positioned:NSWindowAbove relativeTo:nil];

  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  [CATransaction setCompletionBlock:^{
    for(NSView* view in outgoingViews)
      if(view.superview==self.sceneView&&view!=self.currentSceneContainer)[view removeFromSuperview];
  }];

  CABasicAnimation* incomingOpacity = [CABasicAnimation animationWithKeyPath:@"opacity"];
  incomingOpacity.fromValue = @(0.0);
  incomingOpacity.toValue = @(1.0);
  incomingOpacity.duration = duration;
  incomingOpacity.timingFunction = timing;
  [incoming.layer addAnimation:incomingOpacity forKey:@"nux-scene-opacity-in"];
  RadiusOnboardingBlur(incoming,YES);

  for (NSView* view in outgoingViews) {
    view.wantsLayer = YES;
    RadiusOnboardingBlur(view,NO);
    CABasicAnimation* outgoingOpacity = [CABasicAnimation animationWithKeyPath:@"opacity"];
    outgoingOpacity.fromValue = @((CGFloat)(view.layer.presentationLayer ?: view.layer).opacity);
    outgoingOpacity.toValue = @(0.0);
    outgoingOpacity.duration = duration;
    outgoingOpacity.timingFunction = timing;
    view.layer.opacity = 0.0;
    [view.layer addAnimation:outgoingOpacity forKey:@"nux-scene-opacity-out"];
  }

  // Cleanup follows the actual animation transaction, not a dispatch timer.
  [CATransaction commit];

  return incoming;
}

- (FlippedView*)activeContentContainer {
  if (self.currentSceneContainer && self.currentSceneContainer.superview == self.sceneView) {
    return self.currentSceneContainer;
  }
  return self.sceneView;
}

- (void)removeActiveContentSubviews {
  FlippedView* container = [self activeContentContainer];
  for (NSView* subview in [container.subviews copy]) {
    [subview removeFromSuperview];
  }
}

- (void)fadeLayerForView:(NSView*)view
                 opacity:(CGFloat)opacity
                duration:(CFTimeInterval)duration
                   delay:(CFTimeInterval)delay
                     key:(NSString*)key {
  if (!view) return;
  view.wantsLayer = YES;

  CGFloat fromOpacity = view.layer.opacity;
  view.layer.opacity = (float)opacity;

  CABasicAnimation* animation = [CABasicAnimation animationWithKeyPath:@"opacity"];
  animation.fromValue = @(fromOpacity);
  animation.toValue = @(opacity);
  animation.beginTime = CACurrentMediaTime() + delay;
  animation.duration = duration;
  animation.fillMode = kCAFillModeBackwards;
  animation.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
  [view.layer addAnimation:animation forKey:key ?: @"nux-opacity"];
}

- (NSImage*)navigationArrowImage {
  if (!_navigationArrowImage) {
    _navigationArrowImage = SettingsAssetImage(@"settings/nux/onboarding-arrow.svg");
    if (_navigationArrowImage && (_navigationArrowImage.size.width <= 0.0 || _navigationArrowImage.size.height <= 0.0)) {
      _navigationArrowImage.size = NSMakeSize(249.0, 360.0);
    }
  }
  return _navigationArrowImage;
}

- (BOOL)postcardForwardReady {
  return self.readingCardStep >= 3 && !self.importStartRequested;
}

- (BOOL)shouldShowBottomNavigation {
  if ([self.configuration[@"authenticationOnly"] boolValue]) return NO;
  if ([self isGlassTutorialActive]) return NO;
  NSString* phase = self.phase ?: @"";
  if ([@[@"splash", @"intro", @"auth", @"welcome", @"appearance", @"password-setup", @"import-result"] containsObject:phase]) return YES;
  return [phase isEqualToString:@"postcard"] || [phase isEqualToString:@"import"] || [phase isEqualToString:@"subscription"] || [phase isEqualToString:@"privacy"] || [phase isEqualToString:@"default-browser"] || [phase isEqualToString:@"stamp"];
}

- (NSButton*)visiblePrimaryReturnButtonInView:(NSView*)view {
  if (!view || view.hidden || view.alphaValue <= 0.01) return nil;
  if (view.layer && view.layer.opacity <= 0.01) return nil;

  NSArray<NSView*>* subviews = view.subviews;
  for (NSInteger index = (NSInteger)subviews.count - 1; index >= 0; index -= 1) {
    NSButton* nestedButton = [self visiblePrimaryReturnButtonInView:subviews[(NSUInteger)index]];
    if (nestedButton) return nestedButton;
  }

  if (![view isKindOfClass:NSButton.class]) return nil;
  NSButton* button = (NSButton*)view;
  return RadiusNuxButtonUsesPrimaryReturn(button) ? button : nil;
}

- (BOOL)handleDismissModalKeyEquivalent:(NSEvent*)event {
  if (!RadiusNuxIsPlainEscapeKeyEvent(event)) return NO;
  if (!self.panel || !self.panel.isVisible || !self.panel.isKeyWindow) return NO;
  if (self.nuxConfirmationOverlay) { [NSApp stopModalWithCode:NSModalResponseCancel]; return YES; }
  if (self.apiKeyOverlay) { if (!self.harnessConnectionBusy || self.agentAccountLoginBusy) [self cancelApiKeyModal:nil]; return YES; }
  if ([self.phase isEqualToString:@"password-setup"]) {
    NSDictionary* snapshot = NativeDictionary(DictionaryValue(self.configuration, @"passwordSetup"));
    if ([snapshot[@"busy"] boolValue]) return YES;
    [self emitPasswordSetupOperation:[snapshot[@"view"] isEqual:@"import-summary"] ? @"show-choices" : @"back"];
    return YES;
  }
  if (!self.skipSubscriptionOverlay || self.skipSubscriptionOverlay.hidden || self.skipSubscriptionOverlay.alphaValue <= 0.01) return NO;
  [self dismissSkipSubscriptionConfirmation:nil];
  return YES;
}

- (BOOL)handleGlassTutorialKeyEquivalent:(NSEvent*)event {
  if (self.panel.isKeyWindow && [self handleNuxPrototypingKeyEquivalent:event]) return YES;
  if (event.type != NSEventTypeKeyDown || event.isARepeat || RadiusNuxKeyEventHasDisallowedNavigationModifiers(event)) return NO;
  if (!self.panel.isVisible || !self.panel.isKeyWindow || ![self isGlassTutorialActive] || self.nuxConfirmationOverlay) return NO;
  if (self.nuxTutorialAuthRequested) return NO;
  if (event.keyCode == 49) {
    NSResponder* focused = self.panel.firstResponder;
    if ([focused isKindOfClass:NSButton.class] && [((NSButton*)focused).identifier isEqual:@"nux-skip-tutorial"])
      return NO;
    [self toggleNuxTutorialPlayback:nil];
    return YES;
  }
  if (!self.nuxTutorialStandalonePreview &&
      (RadiusNuxIsPlainEscapeKeyEvent(event) || RadiusNuxIsPlainReturnOrEnterKeyEvent(event))) {
    [self skipNuxTutorial:nil];
    return YES;
  }
  return NO;
}

- (NSButton*)activeForwardActionButton {
  if (self.nuxConfirmationOverlay) return self.nuxConfirmationPrimaryButton;
  NSString* phase = self.phase ?: @"";
  if ([@[@"splash", @"intro", @"welcome", @"appearance", @"postcard", @"import-result"] containsObject:phase]) {
    for (NSView* child in self.currentSceneContainer.subviews) if ([child isKindOfClass:RadiusSettingsOnboardingPage.class]) return ((RadiusSettingsOnboardingPage*)child).primaryButton;
  }
  if ([phase isEqualToString:@"password-setup"]) return self.passwordSetupNextButton;
  if ([phase isEqualToString:@"import"] && self.embeddedImportContentView) {
    return self.embeddedImportForwardActionButton ?: [self visiblePrimaryReturnButtonInView:self.embeddedImportContentView];
  }
  if ([phase isEqualToString:@"subscription"]) {
    NSButton* modalButton = [self visiblePrimaryReturnButtonInView:self.skipSubscriptionOverlay];
    if (!modalButton) {
      modalButton = [self visiblePrimaryReturnButtonInView:self.apiKeyOverlay];
    }
    return modalButton ?: self.subscriptionNextButton;
  }
  if ([phase isEqualToString:@"privacy"]) {
    return self.privacyNextButton;
  }
  if ([phase isEqualToString:@"default-browser"]) {
    return self.defaultBrowserNextButton;
  }
  if ([phase isEqualToString:@"stamp"]) {
    return self.stampFinishButton;
  }
  if ([phase isEqualToString:@"auth"]) {
    // Credentials and verify-email steps each install their own submit button
    // here; Return from any auth field submits it instead of falling through to
    // NSTextField's end-editing behavior (which just re-selects the text).
    return self.authSubmitButton;
  }
  return nil;
}

- (BOOL)handlePrimaryReturnKeyEquivalent:(NSEvent*)event {
  if (!RadiusNuxIsPlainReturnOrEnterKeyEvent(event)) return NO;
  if (!self.panel || !self.panel.isVisible || !self.panel.isKeyWindow) return NO;
  if ([self advanceAuthFieldForReturnKey]) return YES;

  NSButton* focusedButton = RadiusNuxFocusedActionButton(self.panel);
  if(focusedButton==self.skipOnboardingButton && !self.nuxConfirmationOverlay &&
     RadiusNuxButtonIsActionableNavigationArrowButton(focusedButton,self.panel)) {
    return [NSApp sendAction:focusedButton.action to:focusedButton.target from:focusedButton];
  }
  if (self.nuxUnboxingCover && !self.nuxConfirmationOverlay) return YES;
  if ([focusedButton isKindOfClass:RadiusNuxLegalLinkButton.class] && !self.nuxConfirmationOverlay
      && focusedButton.enabled && RadiusNuxViewTreeIsVisibleForPrimaryReturn(focusedButton,self.panel)) {
    return [NSApp sendAction:focusedButton.action to:focusedButton.target from:focusedButton];
  }
  if (RadiusNuxButtonIsActionableNavigationArrowButton(focusedButton, self.panel)) {
    BOOL selectedBrowser=[focusedButton isKindOfClass:BrowserImportCardButton.class] && ((BrowserImportCardButton*)focusedButton).browserImportSelected;
    BOOL selectedChoice=[focusedButton isKindOfClass:RadiusSettingsOnboardingChoice.class] && focusedButton.state==NSControlStateValueOn;
    BOOL obscuredByConfirmation=self.nuxConfirmationOverlay && ![focusedButton isDescendantOf:self.nuxConfirmationOverlay];
    if (!selectedBrowser && !selectedChoice && !obscuredByConfirmation) {
      return [NSApp sendAction:focusedButton.action to:focusedButton.target from:focusedButton];
    }
  }

  NSButton* actionButton = [self activeForwardActionButton];
  if (!RadiusNuxButtonIsActionablePrimaryReturnButton(actionButton, self.panel)) return NO;

  return [NSApp sendAction:actionButton.action to:actionButton.target from:actionButton];
}

// Return inside an auth field behaves like a form: email → password → confirm
// advance focus, and only the last visible field submits. Returns NO when the
// first responder is not an auth field or is already the last one, so the
// caller falls through to the primary submit button.
- (BOOL)advanceAuthFieldForReturnKey {
  if (![self.phase isEqualToString:@"auth"]) return NO;
  NSArray<NSTextField*>* fields = [self authKeyboardNavigationFields];
  if (fields.count < 2) return NO;

  id firstResponder = self.panel.firstResponder;
  for (NSUInteger index = 0; index < fields.count; index += 1) {
    if (![self authField:fields[index] matchesFirstResponder:firstResponder]) continue;
    if (index + 1 >= fields.count) return NO;
    NSTextField* nextField = fields[index + 1];
    [self.panel makeFirstResponder:nextField];
    [nextField selectText:self];
    [nextField scrollRectToVisible:nextField.bounds];
    return YES;
  }
  return NO;
}

- (void)appendAuthKeyboardNavigationField:(NSTextField*)field toArray:(NSMutableArray<NSTextField*>*)fields {
  if ([field.superview isKindOfClass:RadiusNuxAuthFieldHost.class]) {
    field = ((RadiusNuxAuthFieldHost*)field.superview).activeInputField ?: field;
  }
  if (!field || !field.enabled || !field.editable) return;
  if (!RadiusNuxViewTreeIsVisibleForPrimaryReturn(field, self.panel)) return;
  [fields addObject:field];
}

// Fallback path for Tab: even when handleAuthTabKeyEquivalent declines an
// event, the AppKit key-view loop should land on the next auth field instead of
// re-selecting the current one (which eats whatever the user just typed).
- (void)connectAuthFieldKeyViewLoop {
  NSMutableArray<NSTextField*>* loop = [NSMutableArray array];
  void (^appendWithTwin)(NSTextField*) = ^(NSTextField* canonical) {
    if (!canonical) return;
    [loop addObject:canonical];
    if ([canonical.superview isKindOfClass:RadiusNuxAuthFieldHost.class]) {
      NSTextField* twin = ((RadiusNuxAuthFieldHost*)canonical.superview).revealedInputField;
      if (twin) [loop addObject:twin];
    }
  };
  appendWithTwin(self.authEmailField);
  appendWithTwin(self.authPasswordField);
  appendWithTwin(self.authConfirmField);
  if (loop.count < 2) return;
  for (NSUInteger index = 0; index < loop.count; index += 1) {
    loop[index].nextKeyView = loop[(index + 1) % loop.count];
  }
}

- (NSArray<NSTextField*>*)authKeyboardNavigationFields {
  if (![self.phase isEqualToString:@"auth"]) return @[];

  NSMutableArray<NSTextField*>* fields = [NSMutableArray array];
  [self appendAuthKeyboardNavigationField:self.authEmailField toArray:fields];
  [self appendAuthKeyboardNavigationField:self.authPasswordField toArray:fields];
  [self appendAuthKeyboardNavigationField:self.authConfirmField toArray:fields];
  [self appendAuthKeyboardNavigationField:self.authVerificationCodeField toArray:fields];
  return fields;
}

- (BOOL)authField:(NSTextField*)field matchesFirstResponder:(id)firstResponder {
  if (!field) return NO;
  if (firstResponder == field || firstResponder == field.currentEditor) return YES;
  // The shared field editor's delegate is the control being edited; match on it
  // as well so a stale/missing currentEditor can never make Tab fall back to
  // "focus the first field and select all" while the user is mid-form.
  if ([firstResponder isKindOfClass:NSTextView.class]) {
    return (id)((NSTextView*)firstResponder).delegate == (id)field;
  }
  return NO;
}

- (BOOL)handleAuthTabKeyEquivalent:(NSEvent*)event {
  NSInteger direction = RadiusNuxTabNavigationDirectionForKeyEvent(event);
  if (direction == 0) return NO;
  if (!self.panel || !self.panel.isVisible || !self.panel.isKeyWindow) return NO;

  if (self.nuxConfirmationOverlay) return NO;
  NSMutableArray<NSView*>* fields = [[self authKeyboardNavigationFields] mutableCopy];
  for(NSButton* link in @[self.authTermsButton?:NSNull.null,self.authPrivacyButton?:NSNull.null]) {
    if([link isKindOfClass:NSButton.class]&&link.enabled&&RadiusNuxViewTreeIsVisibleForPrimaryReturn(link,self.panel)) [fields addObject:link];
  }
  if (fields.count == 0) return NO;

  id firstResponder = self.panel.firstResponder;
  NSUInteger currentIndex = NSNotFound;
  for (NSUInteger index = 0; index < fields.count; index += 1) {
    if (firstResponder==fields[index] || ([fields[index] isKindOfClass:NSTextField.class]
        && [self authField:(NSTextField*)fields[index] matchesFirstResponder:firstResponder])) {
      currentIndex = index;
      break;
    }
  }

  NSInteger nextIndex = 0;
  if (currentIndex == NSNotFound) {
    nextIndex = direction > 0 ? 0 : (NSInteger)fields.count - 1;
  } else {
    nextIndex = ((NSInteger)currentIndex + direction + (NSInteger)fields.count) % (NSInteger)fields.count;
  }

  NSView* nextField = fields[(NSUInteger)nextIndex];
  [self.panel makeFirstResponder:nextField];
  if([nextField isKindOfClass:NSTextField.class])[(NSTextField*)nextField selectText:self];
  [nextField scrollRectToVisible:nextField.bounds];
  return YES;
}

- (void)appendEmbeddedImportKeyboardNavigationViewsFromView:(NSView*)view toArray:(NSMutableArray<NSView*>*)keyViews {
  if (!RadiusNuxViewTreeIsVisibleForPrimaryReturn(view, self.panel)) return;

  if ([view isKindOfClass:BrowserImportCardButton.class]) {
    NSButton* button = (NSButton*)view;
    if (button.enabled && button.action) {
      [keyViews addObject:view];
    }
    return;
  }

  if ([view isKindOfClass:NSButton.class]) {
    NSButton* button = (NSButton*)view;
    if (button.enabled && button.action) {
      [keyViews addObject:view];
    }
  }

  for (NSView* subview in view.subviews) {
    [self appendEmbeddedImportKeyboardNavigationViewsFromView:subview toArray:keyViews];
  }
}

- (NSArray<NSView*>*)embeddedImportKeyboardNavigationViews {
  if (!self.embeddedImportContentView || ![self.phase isEqualToString:@"import"]) return @[];

  NSView* activePage = self.embeddedImportContentView;
  for (NSView* ancestor = self.embeddedImportForwardActionButton.superview; ancestor; ancestor = ancestor.superview) {
    if ([ancestor isKindOfClass:RadiusSettingsOnboardingPage.class] &&
        [ancestor isDescendantOf:self.embeddedImportContentView]) {
      activePage = ancestor;
      break;
    }
  }
  NSMutableArray<NSView*>* keyViews = [NSMutableArray array];
  [self appendEmbeddedImportKeyboardNavigationViewsFromView:activePage toArray:keyViews];
  // Global Skip is a sibling of the page, but belongs in its key loop.
  [self appendEmbeddedImportKeyboardNavigationViewsFromView:self.skipOnboardingButton toArray:keyViews];
  return keyViews;
}

- (BOOL)handleEmbeddedImportTabKeyEquivalent:(NSEvent*)event {
  NSInteger direction = RadiusNuxTabNavigationDirectionForKeyEvent(event);
  if (direction == 0) return NO;
  if (!self.panel || !self.panel.isVisible || !self.panel.isKeyWindow) return NO;
  if (self.nuxConfirmationOverlay) {
    NSButton* next=self.panel.firstResponder==self.nuxConfirmationPrimaryButton && self.nuxConfirmationSecondaryButton ? self.nuxConfirmationSecondaryButton : self.nuxConfirmationPrimaryButton;
    [self.panel makeFirstResponder:next]; return YES;
  }

  NSArray<NSView*>* keyViews = [self embeddedImportKeyboardNavigationViews];
  if (keyViews.count == 0) return NO;

  id firstResponder = self.panel.firstResponder;
  NSUInteger currentIndex = [keyViews indexOfObjectIdenticalTo:firstResponder];
  NSInteger nextIndex = 0;
  if (currentIndex == NSNotFound) {
    nextIndex = direction > 0 ? 0 : (NSInteger)keyViews.count - 1;
  } else {
    nextIndex = ((NSInteger)currentIndex + direction + (NSInteger)keyViews.count) % (NSInteger)keyViews.count;
  }

  if ([firstResponder isKindOfClass:BrowserImportCardButton.class]) {
    [(BrowserImportCardButton*)firstResponder setKeyboardFocused:NO];
  }

  NSView* nextKeyView = keyViews[(NSUInteger)nextIndex];
  [self.panel makeFirstResponder:nextKeyView];
  if ([nextKeyView isKindOfClass:BrowserImportCardButton.class]) {
    [(BrowserImportCardButton*)nextKeyView setKeyboardFocused:YES];
  }
  [nextKeyView scrollRectToVisible:nextKeyView.bounds];
  return YES;
}

- (BOOL)handleBottomNavigationArrowKeyEquivalent:(NSEvent*)event {
  NSInteger direction = RadiusNuxHorizontalArrowDirectionForKeyEvent(event);
  if (direction == 0) return NO;
  if (!self.panel || !self.panel.isVisible || !self.panel.isKeyWindow) return NO;
  if (self.nuxConfirmationOverlay || self.nuxUnboxingCover) return YES;
  if (RadiusNuxWindowHasTextEntryFocus(self.panel)) return NO;
  if ([self.panel.firstResponder isKindOfClass:RadiusSettingsColorField.class]) return NO;

  NSButton* actionButton = direction < 0 ? self.navigationBackButton : [self activeForwardActionButton];
  if (!RadiusNuxButtonIsActionableNavigationArrowButton(actionButton, self.panel)) return NO;

  return [NSApp sendAction:actionButton.action to:actionButton.target from:actionButton];
}

- (BOOL)canNavigateBackward {
  if ([self.configuration[@"authenticationOnly"] boolValue] && !RadiusNuxAuthIsVerificationStep(self.authStep)) return NO;
  NSString* phase = self.phase ?: @"";
  if ([phase isEqualToString:@"password-setup"]) {
    NSDictionary* snapshot = NativeDictionary(DictionaryValue(self.configuration, @"passwordSetup"));
    return ![snapshot[@"busy"] boolValue] && ![snapshot[@"view"] isEqual:@"import-summary"];
  }
  if ([phase isEqualToString:@"auth"]) return !self.authBusy && !RadiusNuxAuthHandoffReady(self.configuration);
  if ([phase isEqualToString:@"intro"]) return ![self isGlassTutorialActive];
  if ([phase isEqualToString:@"welcome"]) return YES;
  if (![self shouldShowBottomNavigation]) return NO;
  if ([phase isEqualToString:@"postcard"] || [phase isEqualToString:@"import"]) return NO;
  return [phase isEqualToString:@"subscription"] || [phase isEqualToString:@"privacy"] || [phase isEqualToString:@"default-browser"] || [phase isEqualToString:@"stamp"];
}

- (BOOL)canNavigateForward {
  NSString* phase = self.phase ?: @"";
  if (![self shouldShowBottomNavigation]) return NO;
  if ([phase isEqualToString:@"postcard"]) return [self postcardForwardReady];
  if ([phase isEqualToString:@"stamp"]) return YES;
  if ([phase isEqualToString:@"import"]) {
    NSButton* importForwardButton = [self activeForwardActionButton];
    if (importForwardButton) return importForwardButton.enabled;
    return self.subscriptionSceneReached && self.embeddedImportContentView == nil;
  }
  if ([phase isEqualToString:@"subscription"]) {
    NSButton* modalButton = [self visiblePrimaryReturnButtonInView:self.skipSubscriptionOverlay];
    if (!modalButton) {
      modalButton = [self visiblePrimaryReturnButtonInView:self.apiKeyOverlay];
    }
    return modalButton ? modalButton.enabled : self.subscriptionNextButton.enabled;
  }
  NSButton* actionButton = [self activeForwardActionButton];
  if (actionButton) return actionButton.enabled;
  return NO;
}

- (void)addBottomNavigationToScene:(FlippedView*)scene {
  self.navigationBackButton = nil;
  self.navigationForwardButton = nil;
  if (!scene || ![self shouldShowBottomNavigation]) return;
  // Embedded import pages own their Back/Skip controls. A disabled host Back
  // at the same coordinates still wins hit-testing and traps Safari users
  // who cancel the export picker or do not have an archive to continue with.
  if ([self.phase isEqualToString:@"import"] && self.embeddedImportContentView) return;
  RadiusSettingsNavigationButton* back = [RadiusSettingsNavigationButton buttonWithTitle:@"" target:self action:@selector(navigateBackward:)];
  back.identifier = @"nux-navigation-back";
  back.accessibilityLabel = @"Back";
  // Expand the target without moving the chevron's established center.
  back.frame = NSMakeRect(16,NSHeight(scene.bounds)-54,44,44);
  back.autoresizingMask = NSViewMinYMargin;
  self.navigationBackButton = back;
  [scene addSubview:back positioned:NSWindowAbove relativeTo:nil];
  [self refreshBottomNavigationState];
}

- (void)setEmbeddedImportForwardActionButton:(NSButton*)button {
  _embeddedImportForwardActionButton = button;
  [self refreshBottomNavigationState];
}

- (void)refreshBottomNavigationState {
  BOOL shouldShowNavigation = [self shouldShowBottomNavigation];
  self.navigationBackButton.hidden = !shouldShowNavigation;
  self.navigationForwardButton.hidden = !shouldShowNavigation;
  if (!shouldShowNavigation) return;

  BOOL backEnabled = [self canNavigateBackward];
  self.navigationBackButton.enabled = backEnabled;
  self.navigationBackButton.toolTip = backEnabled ? @"Back" : @"Back unavailable";

  BOOL forwardEnabled = [self canNavigateForward];
  self.navigationForwardButton.enabled = forwardEnabled;
  self.navigationForwardButton.toolTip = forwardEnabled ? @"Next" : @"Complete this step to continue";
}

- (NSButton*)nuxButtonWithTitle:(NSString*)title frame:(NSRect)frame action:(SEL)action primary:(BOOL)primary {
  NSButton* button = [NSButton buttonWithTitle:title target:self action:action];
  button.frame = frame;
  button.bordered = NO;
  button.focusRingType = NSFocusRingTypeNone;
  button.font = RadiusNuxSansFont((primary ? 17.0 : 15.0), NSFontWeightSemibold);
  button.wantsLayer = YES;
  button.layer.cornerRadius = primary ? 10.0 : 8.0;
  button.layer.backgroundColor = (primary ? HexColor(0xFFFFFF) : [[NSColor whiteColor] colorWithAlphaComponent:0.82]).CGColor;
  button.contentTintColor = HexColor(0x242629);
  return button;
}

- (void)renderSplashScene {
  [self renderSettingsIntroductionForPhase:@"splash" openingGlassVisible:NO];
}

- (void)renderIntroScene {
  [self renderSettingsIntroductionForPhase:@"intro" openingGlassVisible:NO];
}

- (void)advanceIntroSequence:(NSTimer*)timer {
  self.introTimer = nil;
  if (![self.phase isEqualToString:@"intro"]) return;

  NSDictionary* userInfo = [timer.userInfo isKindOfClass:NSDictionary.class] ? (NSDictionary*)timer.userInfo : @{};
  NSTextField* headline = [userInfo[@"headline"] isKindOfClass:NSTextField.class] ? (NSTextField*)userInfo[@"headline"] : nil;
  NSUInteger nextIndex = [userInfo[@"nextIndex"] unsignedIntegerValue];
  if (!headline || nextIndex >= 3) {
    [self renderAuthFormSceneWithMode:@"signup" email:@"" error:@"" busy:NO];
    return;
  }

  [self transitionIntroHeadline:headline toIndex:nextIndex];
  self.introTimer = [NSTimer scheduledTimerWithTimeInterval:RadiusNuxIntroBeatDuration
                                                     target:self
                                                   selector:@selector(advanceIntroSequence:)
                                                   userInfo:@{ @"headline" : headline, @"nextIndex" : @(nextIndex + 1) }
                                                    repeats:NO];
}

- (void)animateIntroHeadlinePixelReveal:(NSTextField*)headline {
  if (!headline || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return;
  if (!RadiusNuxInstallIntroPixelateFilter(headline, 1.0)) return;


  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  headline.layer.opacity = 1.0;
  [headline.layer setValue:@(1.0) forKeyPath:RadiusNuxIntroPixelateScaleKeyPath];
  [CATransaction commit];

  CABasicAnimation* pixelate = [CABasicAnimation animationWithKeyPath:RadiusNuxIntroPixelateScaleKeyPath];
  pixelate.fromValue = @(RadiusNuxIntroPixelatePeakScale);
  pixelate.toValue = @(1.0);
  pixelate.duration = RadiusNuxIntroPixelateInDuration;
  pixelate.fillMode = kCAFillModeBackwards;
  pixelate.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
  [headline.layer addAnimation:pixelate forKey:@"nux-intro-headline-pixel-reveal"];

  CABasicAnimation* opacity = [CABasicAnimation animationWithKeyPath:@"opacity"];
  opacity.fromValue = @(RadiusNuxIntroPixelatePeakOpacity);
  opacity.toValue = @(1.0);
  opacity.duration = RadiusNuxIntroPixelateInDuration;
  opacity.fillMode = kCAFillModeBackwards;
  opacity.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
  [headline.layer addAnimation:opacity forKey:@"nux-intro-headline-pixel-reveal-opacity"];

  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)((RadiusNuxIntroPixelateInDuration + 0.02) * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    if (![self.phase isEqualToString:@"intro"] || !headline.superview) return;
    RadiusNuxClearIntroPixelateFilter(headline);
  });
}

- (void)transitionIntroHeadline:(NSTextField*)headline toIndex:(NSUInteger)nextIndex {
  if (!headline) return;
  if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion || !RadiusNuxInstallIntroPixelateFilter(headline, 1.0)) {
    headline.attributedStringValue = RadiusNuxIntroHeadlineAtIndex(nextIndex);
    return;
  }


  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  [headline.layer setValue:@(RadiusNuxIntroPixelatePeakScale) forKeyPath:RadiusNuxIntroPixelateScaleKeyPath];
  headline.layer.opacity = RadiusNuxIntroPixelatePeakOpacity;
  [CATransaction commit];

  CABasicAnimation* pixelateOut = [CABasicAnimation animationWithKeyPath:RadiusNuxIntroPixelateScaleKeyPath];
  pixelateOut.fromValue = @(1.0);
  pixelateOut.toValue = @(RadiusNuxIntroPixelatePeakScale);
  pixelateOut.duration = RadiusNuxIntroPixelateOutDuration;
  pixelateOut.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseIn];
  [headline.layer addAnimation:pixelateOut forKey:@"nux-intro-headline-pixelate-out"];

  CABasicAnimation* opacityOut = [CABasicAnimation animationWithKeyPath:@"opacity"];
  opacityOut.fromValue = @(1.0);
  opacityOut.toValue = @(RadiusNuxIntroPixelatePeakOpacity);
  opacityOut.duration = RadiusNuxIntroPixelateOutDuration;
  opacityOut.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseIn];
  [headline.layer addAnimation:opacityOut forKey:@"nux-intro-headline-pixelate-out-opacity"];

  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(RadiusNuxIntroPixelateOutDuration * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    if (![self.phase isEqualToString:@"intro"] || !headline.superview) return;

    headline.attributedStringValue = RadiusNuxIntroHeadlineAtIndex(nextIndex);
    [headline displayIfNeeded];

    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [headline.layer setValue:@(1.0) forKeyPath:RadiusNuxIntroPixelateScaleKeyPath];
    headline.layer.opacity = 1.0;
    [CATransaction commit];

    CABasicAnimation* pixelateIn = [CABasicAnimation animationWithKeyPath:RadiusNuxIntroPixelateScaleKeyPath];
    pixelateIn.fromValue = @(RadiusNuxIntroPixelatePeakScale);
    pixelateIn.toValue = @(1.0);
    pixelateIn.duration = RadiusNuxIntroPixelateInDuration;
    pixelateIn.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
    [headline.layer addAnimation:pixelateIn forKey:@"nux-intro-headline-pixelate-in"];

    CABasicAnimation* opacityIn = [CABasicAnimation animationWithKeyPath:@"opacity"];
    opacityIn.fromValue = @(RadiusNuxIntroPixelatePeakOpacity);
    opacityIn.toValue = @(1.0);
    opacityIn.duration = RadiusNuxIntroPixelateInDuration;
    opacityIn.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
    [headline.layer addAnimation:opacityIn forKey:@"nux-intro-headline-pixelate-in-opacity"];

    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)((RadiusNuxIntroPixelateInDuration + 0.02) * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      if (![self.phase isEqualToString:@"intro"] || !headline.superview) return;
      RadiusNuxClearIntroPixelateFilter(headline);
    });
  });
}

- (NSTextField*)authTextFieldWithFrame:(NSRect)frame placeholder:(NSString*)placeholder secure:(BOOL)secure parent:(NSView*)parent {
  RadiusNuxAuthFieldHost* host = [[RadiusNuxAuthFieldHost alloc] initWithFrame:frame placeholder:placeholder secure:secure];
  [parent addSubview:host];
  return host.inputField;
}

- (NSButton*)authButtonWithTitle:(NSString*)title frame:(NSRect)frame primary:(BOOL)primary providerIcon:(RadiusNuxAuthProviderIcon)providerIcon action:(SEL)action {
  RadiusNuxAuthButton* button = [[RadiusNuxAuthButton alloc] initWithFrame:frame
                                                               title:title
                                                             primary:primary
                                                        providerIcon:providerIcon];
  button.target = self;
  button.action = action;
  if (primary) {
    // Marks the auth submit as the Return-key target for
    // handlePrimaryReturnKeyEquivalent; the custom drawing ignores it.
    button.keyEquivalent = @"\r";
  }
  return button;
}

- (NSView*)authDividerLineWithFrame:(NSRect)frame {
  NSView* line = [[NSView alloc] initWithFrame:frame];
  line.wantsLayer = YES;
  line.layer.backgroundColor = [[NSColor blackColor] colorWithAlphaComponent:0.16].CGColor;
  return line;
}

- (void)animateAuthFormPane:(NSView*)formPane paneWidth:(CGFloat)paneWidth {
  formPane.layer.opacity = 1.0;
  CABasicAnimation* opacity = [CABasicAnimation animationWithKeyPath:@"opacity"];
  opacity.fromValue = @(0.0);
  opacity.toValue = @(1.0);
  opacity.beginTime = CACurrentMediaTime() + 0.08;
  opacity.duration = 0.76;
  opacity.fillMode = kCAFillModeBackwards;
  opacity.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.16:1.0:0.3:1.0];
  [formPane.layer addAnimation:opacity forKey:@"nux-auth-form-opacity"];

  CABasicAnimation* position = [CABasicAnimation animationWithKeyPath:@"transform"];
  position.fromValue = [NSValue valueWithCATransform3D:CATransform3DMakeTranslation(-paneWidth, 0.0, 0.0)];
  position.toValue = [NSValue valueWithCATransform3D:CATransform3DIdentity];
  position.beginTime = opacity.beginTime;
  position.duration = opacity.duration;
  position.fillMode = kCAFillModeBackwards;
  position.timingFunction = opacity.timingFunction;
  [formPane.layer addAnimation:position forKey:@"nux-auth-form-position"];
}

- (void)animateAuthEnvelope:(NSView*)envelope bounds:(NSRect)bounds {
  CATransform3D finalTransform = CATransform3DMakeRotation(RadiusNuxDegreesToRadians(-1.0), 0.0, 0.0, 1.0);
  envelope.layer.transform = finalTransform;
  envelope.layer.opacity = 1.0;

  CATransform3D startTransform = CATransform3DIdentity;
  startTransform = CATransform3DTranslate(startTransform, NSWidth(bounds) * 0.54, 0.0, 0.0);
  startTransform = CATransform3DRotate(startTransform, RadiusNuxDegreesToRadians(3.0), 0.0, 0.0, 1.0);
  startTransform = CATransform3DScale(startTransform, 0.985, 0.985, 1.0);
  CABasicAnimation* transform = [CABasicAnimation animationWithKeyPath:@"transform"];
  transform.fromValue = [NSValue valueWithCATransform3D:startTransform];
  transform.toValue = [NSValue valueWithCATransform3D:finalTransform];
  transform.beginTime = CACurrentMediaTime() + 0.17;
  transform.duration = 0.88;
  transform.fillMode = kCAFillModeBackwards;
  transform.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.16:1.0:0.3:1.0];
  [envelope.layer addAnimation:transform forKey:@"nux-auth-envelope-transform"];

  CABasicAnimation* opacity = [CABasicAnimation animationWithKeyPath:@"opacity"];
  opacity.fromValue = @(0.0);
  opacity.toValue = @(1.0);
  opacity.beginTime = transform.beginTime;
  opacity.duration = 0.5;
  opacity.fillMode = kCAFillModeBackwards;
  opacity.timingFunction = transform.timingFunction;
  [envelope.layer addAnimation:opacity forKey:@"nux-auth-envelope-opacity"];
}

- (BOOL)focusAuthFieldForEvent:(NSEvent*)event {
  if (!event || event.window != self.panel) return NO;

  BOOL (^tryFocusHost)(NSView*, NSString*) = ^BOOL(NSView* host, NSString* name) {
    if (!host || host.hidden || host.alphaValue <= 0.01) return NO;
    NSPoint point = [host convertPoint:event.locationInWindow fromView:nil];
    if (!NSPointInRect(point, host.bounds)) return NO;
    if (![host isKindOfClass:RadiusNuxAuthFieldHost.class]) return NO;

    RadiusNuxAuthFieldHost* fieldHost = (RadiusNuxAuthFieldHost*)host;
    if (!fieldHost.inputField.enabled) return NO;
    [fieldHost focusInputWithEvent:event];
    return YES;
  };

  if (tryFocusHost(self.authEmailHost, @"email")) return YES;
  if (tryFocusHost(self.authPasswordHost, @"password")) return YES;
  if (tryFocusHost(self.authConfirmHost, @"confirm")) return YES;
  if (tryFocusHost(self.authVerificationCodeHost, @"verification-code")) return YES;
  return NO;
}

- (void)setAuthControlsEnabled:(BOOL)enabled {
  BOOL primaryEnabled = enabled;
  if (RadiusNuxAuthHandoffReady(self.configuration)) enabled = NO;
  self.authEmailField.enabled = enabled;
  self.authPasswordField.enabled = enabled;
  self.authConfirmField.enabled = enabled && self.authSignupMode;
  self.authVerificationCodeField.enabled = enabled;
  if ([self.authEmailField.superview isKindOfClass:RadiusNuxAuthFieldHost.class]) {
    [(RadiusNuxAuthFieldHost*)self.authEmailField.superview setEnabled:enabled];
  }
  if ([self.authPasswordField.superview isKindOfClass:RadiusNuxAuthFieldHost.class]) {
    [(RadiusNuxAuthFieldHost*)self.authPasswordField.superview setEnabled:enabled];
  }
  if ([self.authConfirmField.superview isKindOfClass:RadiusNuxAuthFieldHost.class]) {
    [(RadiusNuxAuthFieldHost*)self.authConfirmField.superview setEnabled:enabled && self.authSignupMode];
  }
  if ([self.authVerificationCodeField.superview isKindOfClass:RadiusNuxAuthFieldHost.class]) {
    [(RadiusNuxAuthFieldHost*)self.authVerificationCodeField.superview setEnabled:enabled];
  }
  self.authSubmitButton.enabled = primaryEnabled;
  self.authModeButton.enabled = enabled;
  self.authVerificationBackButton.enabled = enabled;
  self.authGoogleButton.enabled = enabled;
  self.authGithubButton.enabled = enabled;
}

- (void)setAuthBusy:(BOOL)busy {
  _authBusy = busy;
  [self setAuthControlsEnabled:!busy];
  self.authSubmitButton.title = RadiusNuxAuthIsVerificationStep(self.authStep)
    ? RadiusNuxAuthVerificationSubmitText(busy)
    : RadiusNuxAuthSubmitText(self.authSignupMode, busy);
  if (RadiusNuxAuthHandoffReady(self.configuration)) self.authSubmitButton.title = busy ? @"Opening..." : @"Open Radius";
  if (!busy && RadiusNuxAuthHandoffReady(self.configuration)) [self.panel makeFirstResponder:self.authSubmitButton];
  if(RadiusNuxAuthIsVerificationStep(self.authStep))[self layoutSettingsAuthForm];
  if (!busy) {
    self.authGoogleButton.title = @"Google";
    self.authGithubButton.title = @"GitHub";
  }
  [self refreshBottomNavigationState];
}

- (void)showAuthError:(NSString*)error {
  self.authErrorLabel.stringValue = error ?: @"";
  self.authErrorLabel.hidden = error.length == 0;
  [self layoutSettingsAuthForm];
}

- (void)updateAuthModeCopyForSignupMode:(BOOL)signupMode busy:(BOOL)busy {
  self.authTitleLabel.stringValue = RadiusNuxDisplayText(RadiusNuxAuthTitleText(signupMode));
  self.authSubmitButton.title = RadiusNuxAuthSubmitText(signupMode, busy);
  self.authSwitchPromptLabel.stringValue = [RadiusNuxAuthSwitchPromptText(signupMode) stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
  self.authModeButton.title = RadiusNuxAuthSwitchActionText(signupMode);
}

- (void)applyAuthFormLayoutForSignupMode:(BOOL)signupMode animated:(BOOL)animated {
  [self layoutSettingsAuthForm];
}

- (void)updateAuthFormWithEmail:(NSString*)email error:(NSString*)error busy:(BOOL)busy {
  if (RadiusNuxAuthIsVerificationStep(self.authStep)) {
    if (email.length > 0) {
      self.authVerificationEmail = email;
    } else if (!self.authVerificationEmail) {
      self.authVerificationEmail = @"";
    }
    self.authVerificationHintLabel.stringValue = [NSString stringWithFormat:@"A verification code has been sent to\n%@", self.authVerificationEmail ?: @""];
    [self showAuthError:error ?: @""];
    [self setAuthBusy:busy];
    return;
  }

  NSString* existingEmail = self.authEmailField.stringValue ?: @"";
  if (email.length > 0 && ![existingEmail isEqualToString:email] && self.panel.firstResponder != self.authEmailField.currentEditor) {
    self.authEmailField.stringValue = email;
    if ([self.authEmailField.superview isKindOfClass:RadiusNuxAuthFieldHost.class]) {
      [(RadiusNuxAuthFieldHost*)self.authEmailField.superview updateLabelAnimated:YES];
    }
  }
  [self showAuthError:error ?: @""];
  [self setAuthBusy:busy];
}

- (void)finishAuthModeTransition:(NSUInteger)generation confirmation:(NSView*)confirmation {
  if(self.authModeTransitionGeneration!=generation||self.authConfirmHost!=confirmation)return;
  confirmation.hidden=!self.authSignupMode;
}

- (void)transitionAuthFormToSignupMode:(BOOL)nextSignupMode email:(NSString*)email error:(NSString*)error busy:(BOOL)busy {
  if (!self.authFormPane || !self.authEmailField || !self.authPasswordField || !self.authConfirmField) return;

  BOOL previousSignupMode = self.authSignupMode;
  NSUInteger generation=++self.authModeTransitionGeneration;
  BOOL animate=previousSignupMode!=nextSignupMode&&self.panel.visible&&
    !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  NSArray<NSView*>* moving=@[self.authFormPane,self.authSubmitButton,self.authErrorLabel,
    self.authSwitchPromptLabel,self.authModeButton];
  for(NSView* view in moving){
    view.wantsLayer=YES;
    [view.layer removeAnimationForKey:@"nux-auth-position"];
    [view.layer removeAnimationForKey:@"nux-auth-bounds"];
  }
  NSView* confirmation=self.authConfirmHost;confirmation.wantsLayer=YES;
  CGFloat opacity=confirmation.hidden?0:(confirmation.layer.presentationLayer?:confirmation.layer).opacity;
  [confirmation.layer removeAnimationForKey:@"nux-auth-confirm"];
  if (!nextSignupMode) {
    id firstResponder = self.panel.firstResponder;
    if ([self authField:self.authConfirmField matchesFirstResponder:firstResponder] ||
        [self authField:((RadiusNuxAuthFieldHost*)self.authConfirmHost).revealedInputField matchesFirstResponder:firstResponder]) {
      [self.panel makeFirstResponder:self.authPasswordField];
    }
  }

  self.authSignupMode = nextSignupMode;
  [self updateAuthModeCopyForSignupMode:nextSignupMode busy:busy];
  if (previousSignupMode != nextSignupMode) {
    if ([self.authConfirmHost isKindOfClass:RadiusNuxAuthFieldHost.class]) {
      [(RadiusNuxAuthFieldHost*)self.authConfirmHost setInputStringValue:@""];
    } else {
      self.authConfirmField.stringValue = @"";
    }
  }
  [self updateAuthFormWithEmail:email error:error busy:busy];
  [self applyAuthFormLayoutForSignupMode:nextSignupMode animated:NO];
  if(!animate){confirmation.layer.opacity=1;return;}
  // Interactive geometry changes atomically. Layer-only position animations
  // draw controls at their old position while AppKit hits their new frames.
  // Crossfade copy and the incoming confirmation, never move live hit targets.
  CAMediaTimingFunction* timing=[CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
  for(NSView* label in @[self.authTitleLabel,self.authSwitchPromptLabel,self.authSubmitButton,self.authModeButton]){
    label.wantsLayer=YES;
    CATransition* words=[CATransition animation];words.type=kCATransitionFade;
    words.duration=RadiusInteractionDuration;words.timingFunction=timing;
    [label.layer addAnimation:words forKey:@"nux-auth-copy"];
  }
  if(!nextSignupMode){confirmation.hidden=YES;confirmation.layer.opacity=1;return;}
  confirmation.hidden=NO;
  // The incoming field is interactive immediately; opacity never delays input.
  self.authConfirmField.enabled=nextSignupMode&&!busy;
  ((RadiusNuxAuthFieldHost*)confirmation).revealedInputField.enabled=nextSignupMode&&!busy;
  [CATransaction begin];[CATransaction setDisableActions:YES];
  confirmation.layer.opacity=nextSignupMode?1:0;
  __weak RadiusNuxWindowController* weakSelf=self;
  [CATransaction setCompletionBlock:^{
    RadiusNuxWindowController* owner=weakSelf;
    [owner finishAuthModeTransition:generation confirmation:confirmation];
  }];
  CABasicAnimation* fade=[CABasicAnimation animationWithKeyPath:@"opacity"];
  fade.fromValue=@(opacity);fade.toValue=@(nextSignupMode?1:0);
  fade.duration=RadiusInteractionDuration;fade.timingFunction=timing;
  [confirmation.layer addAnimation:fade forKey:@"nux-auth-confirm"];
  [CATransaction commit];
}

- (void)renderAuthFormSceneWithMode:(NSString*)mode email:(NSString*)email error:(NSString*)error busy:(BOOL)busy {
  [self renderAuthFormSceneWithMode:mode email:email error:error busy:busy authStep:@"credentials"];
}

- (void)renderAuthFormSceneWithMode:(NSString*)mode email:(NSString*)email error:(NSString*)error busy:(BOOL)busy authStep:(NSString*)authStep {
  [self renderSettingsAuthSceneWithMode:mode email:email error:error busy:busy authStep:authStep];
}

- (void)installWelcomeLetterWiggleAnimation:(NSView*)letterView {
  if (!letterView) return;
  if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return;

  letterView.wantsLayer = YES;
  letterView.layer.transform = CATransform3DIdentity;

  CAKeyframeAnimation* wiggle = [CAKeyframeAnimation animationWithKeyPath:@"transform.rotation.z"];
  wiggle.values = @[
    @(0.0),
    @(0.0),
    @(-RadiusNuxDegreesToRadians(1.1)),
    @(RadiusNuxDegreesToRadians(0.9)),
    @(-RadiusNuxDegreesToRadians(0.45)),
    @(0.0),
    @(0.0),
  ];
  wiggle.keyTimes = @[ @(0.0), @(0.42), @(0.50), @(0.58), @(0.66), @(0.74), @(1.0) ];
  wiggle.duration = 3.6;
  wiggle.repeatCount = HUGE_VALF;
  wiggle.timingFunctions = @[
    [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut],
    [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut],
    [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut],
    [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut],
    [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut],
    [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut],
  ];
  [letterView.layer addAnimation:wiggle forKey:@"nux-welcome-letter-wiggle"];
}

- (RadiusNuxWelcomeLetterView*)welcomeLetterViewForBounds:(NSRect)bounds {
  NSArray<NSString*>* openingFrames = [self cardOpeningFramePaths];
  NSString* closedFramePath = openingFrames.firstObject;
  NSImage* letter = closedFramePath.length > 0 ? [self cachedImageForPath:closedFramePath] : nil;
  if (!letter) return nil;

  NSString* previewFramePath = openingFrames.count > 1 ? openingFrames[1] : openingFrames.firstObject;
  NSImage* previewFrame = previewFramePath.length > 0 ? [self cachedImageForPath:previewFramePath] : nil;
  RadiusNuxWelcomeLetterView* letterView = [[RadiusNuxWelcomeLetterView alloc] initWithFrame:RadiusNuxWelcomeClosedLetterFrame(bounds, letter)
                                                                            hoverFrame:RadiusNuxWelcomePreviewLetterFrame(bounds, letter, previewFramePath, previewFrame)
                                                                           closedImage:letter
                                                                            hoverImage:previewFrame
                                                                                target:self
                                                                                action:@selector(openPostcard:)];
  letterView.accessibilityLabel = @"Click to open";
  return letterView;
}

- (BOOL)renderWelcomeSceneFromAuthContinuityIfPossible {
  if (![self.phase isEqualToString:@"auth"]) return NO;
  // Legacy auth-completion entrypoint follows the same direct agent route.
  [self renderSettingsWelcomeScene];
  return YES;
}

- (void)renderWelcomeScene {
  [self renderSettingsWelcomeScene];
}

- (void)renderImportLoadingScene {
  [self renderSettingsImportLoadingScene];
}

- (void)updateSubscriptionDeviceCode:(NSString*)code url:(NSString*)url provider:(NSString*)provider {
  self.subscriptionDeviceCode = code ?: @"";
  self.subscriptionDeviceCodeUrl = url ?: @"";
  self.subscriptionDeviceCodeProvider = provider ?: @"";
}

- (void)copySubscriptionDeviceCode:(id)sender {
  if (![sender isKindOfClass:NSButton.class]) return;
  NSButton* button = (NSButton*)sender;
  NSString* code = self.subscriptionDeviceCode ?: @"";
  if (code.length == 0) return;

  EmitNuxAnalyticsInteraction(@"device_code_copied", @{
    @"harnessId" : self.subscriptionDeviceCodeProvider ?: @"",
  });

  [[NSPasteboard generalPasteboard] clearContents];
  [[NSPasteboard generalPasteboard] setString:code forType:NSPasteboardTypeString];

  NSString* url = self.subscriptionDeviceCodeUrl ?: @"";
  if (url.length > 0) {
    EmitNuxActionPayload(@{
      @"type" : @"open-device-code-url",
      @"url" : url,
    });
  }

  NSString* originalTitle = button.title ?: code;
  button.title = @"Copied!";
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    if ([button.superview isDescendantOf:self.panel.contentView]) {
      button.title = originalTitle;
    }
  });
}

- (void)showSubscriptionDeviceCodeModalAnimated:(BOOL)animated {
  animated = animated && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  NSString* code = self.subscriptionDeviceCode ?: @"";
  if (code.length == 0) return;
  [self.subscriptionDeviceCodeOverlay removeFromSuperview];

  NSView* parentView = self.currentSceneContainer ?: self.sceneView;
  if (!parentView) return;

  NSString* provider = self.subscriptionDeviceCodeProvider.length > 0 ? self.subscriptionDeviceCodeProvider : @"github-copilot";
  ModalScrimView* overlay = [[ModalScrimView alloc] initWithFrame:parentView.bounds];
  overlay.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  overlay.wantsLayer = YES;
  overlay.layer.backgroundColor = RadiusOnboardingScrimColor().CGColor;
  overlay.alphaValue = animated ? 0.0 : 1.0;
  [parentView addSubview:overlay positioned:NSWindowAbove relativeTo:nil];
  self.subscriptionDeviceCodeOverlay = overlay;

  const CGFloat modalWidth = 430.0;
  const CGFloat modalHeight = 294.0;
  FlippedView* modal = [[FlippedView alloc] initWithFrame:NSMakeRect(floor((NSWidth(overlay.bounds) - modalWidth) / 2.0),
                                                            floor((NSHeight(overlay.bounds) - modalHeight) / 2.0),
                                                            modalWidth,
                                                            modalHeight)];
  modal.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
  modal.wantsLayer = YES;
  RadiusSettingsGroupView* background = RadiusSettingsGroup(modal.bounds, YES);
  background.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [modal addSubview:background];
  modal.layer.cornerRadius = RadiusSettingsGroupRadius;
  modal.layer.shadowColor = [[NSColor blackColor] colorWithAlphaComponent:0.20].CGColor;
  modal.layer.shadowOpacity = 1.0;
  modal.layer.shadowRadius = 22.0;
  modal.layer.shadowOffset = NSMakeSize(0.0, -8.0);
  modal.alphaValue = animated ? 0.0 : 1.0;
  [overlay addSubview:modal];
  self.subscriptionDeviceCodeModal = modal;

  RadiusNuxSubscriptionLogoView* logoView = [[RadiusNuxSubscriptionLogoView alloc] initWithFrame:NSMakeRect(28.0, 28.0, 50.0, 50.0)
                                                                                    logoId:RadiusNuxProviderLogoForId(provider)];
  [modal addSubview:logoView];

  NSString* providerLabel = RadiusNuxProviderLabelForId(provider);
  NSTextField* title = RadiusNuxLabel([NSString stringWithFormat:@"%@ sign-in", providerLabel],
    NSMakeRect(94.0, 29.0, modalWidth - 146.0, 26.0),
    [NSFont systemFontOfSize:17 weight:NSFontWeightSemibold],
    NSColor.labelColor,
    NSTextAlignmentLeft);
  title.maximumNumberOfLines = 1;
  [modal addSubview:title];

  NSTextField* body = RadiusNuxLabel(@"Enter this code in your browser.",
    NSMakeRect(94.0, 58.0, modalWidth - 146.0, 22.0),
    [NSFont systemFontOfSize:13 weight:NSFontWeightRegular],
    NSColor.secondaryLabelColor,
    NSTextAlignmentLeft);
  body.maximumNumberOfLines = 1;
  body.lineBreakMode = NSLineBreakByTruncatingTail;
  [modal addSubview:body];

  RadiusSettingsActionButton* closeButton = RadiusOnboardingAction(@"", self, @selector(dismissSubscriptionDeviceCodeModal:), NO);
  closeButton.plain = YES;
  closeButton.image = [NSImage imageWithSystemSymbolName:@"xmark" accessibilityDescription:nil];
  closeButton.contentTintColor = NSColor.secondaryLabelColor;
  closeButton.accessibilityLabel = @"Close";
  closeButton.toolTip = @"Close";
  closeButton.frame = NSMakeRect(modalWidth - 48.0, 16.0, 32.0, 32.0);
  [modal addSubview:closeButton];

  RadiusSettingsActionButton* codeButton = RadiusOnboardingAction(code, self, @selector(copySubscriptionDeviceCode:), NO);
  codeButton.frame = NSMakeRect(28.0, 116.0, modalWidth - 56.0, 66.0);
  codeButton.font = [NSFont monospacedSystemFontOfSize:24 weight:NSFontWeightSemibold];
  codeButton.accessibilityLabel = [NSString stringWithFormat:@"Copy code %@", code];
  codeButton.toolTip = self.subscriptionDeviceCodeUrl.length > 0 ? @"Copy code and open browser" : @"Copy code";
  [modal addSubview:codeButton];

  NSTextField* copyHint = RadiusNuxLabel(self.subscriptionDeviceCodeUrl.length > 0 ? @"Click to copy and open your browser." : @"Click to copy the code.",
    NSMakeRect(28.0, 194.0, modalWidth - 56.0, 22.0),
    [NSFont systemFontOfSize:13 weight:NSFontWeightMedium],
    NSColor.secondaryLabelColor,
    NSTextAlignmentCenter);
  copyHint.maximumNumberOfLines = 1;
  [modal addSubview:copyHint];

  if (self.subscriptionDeviceCodeUrl.length > 0) {
    NSTextField* urlHint = [NSTextField wrappingLabelWithString:self.subscriptionDeviceCodeUrl];
    urlHint.frame = NSMakeRect(28.0, 232.0, modalWidth - 56.0, 34.0);
    urlHint.font = [NSFont systemFontOfSize:13 weight:NSFontWeightRegular];
    urlHint.textColor = NSColor.secondaryLabelColor;
    urlHint.alignment = NSTextAlignmentCenter;
    [modal addSubview:urlHint];
  }

  if (animated) {
    [NSAnimationContext
      runAnimationGroup:^(NSAnimationContext* context) {
        context.duration = RadiusInteractionDuration;
        context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
        overlay.animator.alphaValue = 1.0;
        modal.animator.alphaValue = 1.0;
      }
      completionHandler:nil];
  }
}

- (void)hideSubscriptionDeviceCodeModalAnimated:(BOOL)animated {
  ModalScrimView* overlay = self.subscriptionDeviceCodeOverlay;
  if (!overlay) return;

  void (^removeOverlay)(void) = ^{
    [overlay removeFromSuperview];
    if (self.subscriptionDeviceCodeOverlay == overlay) {
      self.subscriptionDeviceCodeOverlay = nil;
      self.subscriptionDeviceCodeModal = nil;
    }
  };

  if (!animated || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    removeOverlay();
    return;
  }

  [NSAnimationContext
    runAnimationGroup:^(NSAnimationContext* context) {
      context.duration = RadiusInteractionDuration;
      context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
      overlay.animator.alphaValue = 0.0;
    }
    completionHandler:removeOverlay];
}

- (void)dismissSubscriptionDeviceCodeModal:(id)sender {
  (void)sender;
  EmitNuxAnalyticsInteraction(@"device_code_modal_dismissed", @{
    @"harnessId" : self.subscriptionDeviceCodeProvider ?: @"",
  });
  [self hideSubscriptionDeviceCodeModalAnimated:YES];
}

#import "nux_settings_start.inc.mm"
#import "nux_settings_confirmation.inc.mm"
#import "nux_settings_import_result.inc.mm"
#import "nux_settings_appearance.inc.mm"
#import "nux_settings_finish.inc.mm"
#import "nux_password_setup.inc.mm"

- (void)renderSubscriptionScene {
  [self renderSettingsSubscriptionScene];
}

- (void)renderPrivacyScene {
  [self renderSettingsPrivacyScene];
}

- (void)renderDefaultBrowserScene {
  [self renderSettingsDefaultBrowserScene];
}

- (void)renderStampRevealScene {
  [self renderSettingsStampScene];
}

- (NSArray<NSString*>*)cardOpeningFramePaths {
  NSArray* paths = NativeArray(DictionaryValue([self assetDictionary], @"cardOpeningFramePaths"));
  NSMutableArray<NSString*>* stringPaths = [NSMutableArray array];
  for (id path in paths ?: @[]) {
    if ([path isKindOfClass:NSString.class] && [(NSString*)path length] > 0) {
      [stringPaths addObject:(NSString*)path];
    }
  }
  return stringPaths;
}

- (CGFloat)postcardWidthForReadingStep:(NSInteger)step {
  switch (step) {
  case 1:
    return 600.0;
  case 2:
    return 660.0;
  default:
    return 720.0;
  }
}

- (void)startCardOpeningScene {
  [self invalidateTimers];
  [self resetPostcardAnimationState];
  NSArray<NSString*>* frames = [self cardOpeningFramePaths];
  [self preloadImagePaths:frames];
  [self renderCardOpeningFrame];

  if (frames.count <= 1) {
    [self beginReadingCardAnimation];
    return;
  }
  self.cardFrameTimer = [NSTimer scheduledTimerWithTimeInterval:(1.0 / 10.0)
                                                         target:self
                                                       selector:@selector(advanceCardOpeningFrame:)
                                                       userInfo:nil
                                                        repeats:YES];
}

- (void)renderCardOpeningFrame {
  BOOL shouldAnimate = [self shouldAnimateToPhase:@"postcard"];
  FlippedView* scene = nil;
  if (shouldAnimate) {
    scene = [self sceneContainerForPhase:@"postcard" animated:YES direction:1.0 resetTimers:NO];
  } else {
    self.phase = @"postcard";
    [self emitAnalyticsStepViewedIfNeeded:self.phase];
    scene = [self activeContentContainer];
    [self removeActiveContentSubviews];
  }
  NSRect bounds = scene.bounds;
  NSArray<NSString*>* frames = [self cardOpeningFramePaths];
  NSString* framePath = self.cardFrameIndex < (NSInteger)frames.count ? frames[(NSUInteger)self.cardFrameIndex] : nil;
  NSImage* frameImage = framePath.length > 0 ? [self cachedImageForPath:framePath] : nil;

  NSString* closedFramePath = frames.firstObject;
  NSImage* letter = closedFramePath.length > 0 ? [self cachedImageForPath:closedFramePath] : nil;
  NSRect closedLetterContainerFrame = NSMakeRect(NSMidX(bounds) - 285.0, 195.0, 570.0, 322.0);
  NSSize closedImageSize = RadiusNuxImagePixelSize(letter);
  NSRect closedLetterFrame = RadiusNuxAspectFitRect(closedImageSize, closedLetterContainerFrame);
  NSRect targetEnvelopeRect = closedLetterFrame;
  NSRect stageFrame = frameImage ? RadiusNuxImageFrameForVisibleAnchor(RadiusNuxImagePixelSize(frameImage),
                                     RadiusNuxCardOpeningVisibleBounds(framePath, frameImage),
                                     targetEnvelopeRect)
                                 : closedLetterFrame;
  NSView* stage = [[NSView alloc] initWithFrame:stageFrame];
  stage.wantsLayer = YES;
  stage.layer.shadowColor = [[NSColor blackColor] colorWithAlphaComponent:0.2].CGColor;
  stage.layer.shadowOpacity = 1.0;
  stage.layer.shadowRadius = 18.0;
  stage.layer.shadowOffset = NSMakeSize(0.0, -8.0);
  [scene addSubview:stage];

  if (frameImage) {
    NSImageView* frameView = [[NSImageView alloc] initWithFrame:stage.bounds];
    frameView.image = frameImage;
    frameView.imageScaling = NSImageScaleAxesIndependently;
    [stage addSubview:frameView];
  }
  [self addBottomNavigationToScene:scene];
}

- (void)advanceCardOpeningFrame:(NSTimer*)timer {
  (void)timer;
  NSArray<NSString*>* frames = [self cardOpeningFramePaths];
  if (self.cardFrameIndex >= (NSInteger)frames.count - 1) {
    [self.cardFrameTimer invalidate];
    self.cardFrameTimer = nil;
    [self beginReadingCardAnimation];
    return;
  }
  self.cardFrameIndex += 1;
  [self renderCardOpeningFrame];
}

- (void)beginReadingCardAnimation {
  self.readingCardStep = 2;
  [self renderPostcardScene];

  [self.readingCardTimer invalidate];
  self.readingCardTimer = [NSTimer scheduledTimerWithTimeInterval:0.165
                                                           target:self
                                                         selector:@selector(finishReadingCardAnimation:)
                                                         userInfo:nil
                                                          repeats:NO];
}

- (void)finishReadingCardAnimation:(NSTimer*)timer {
  (void)timer;
  self.readingCardTimer = nil;
  self.readingCardStep = 3;
  [self renderPostcardScene];
}

- (void)renderPostcardScene {
  [self renderSettingsPostcardScene];
}

- (void)renderCompletedPostcardSceneForNavigation {
  [self resetPostcardAnimationState];
  self.readingCardStep = 3;
  [self renderPostcardScene];
}

- (void)navigateBackward:(id)sender {
  (void)sender;
  if (![self canNavigateBackward]) return;

  EmitNuxAnalyticsInteraction(@"navigation_back_selected", nil);

  NSString* phase = self.phase ?: @"";
  if ([phase isEqualToString:@"password-setup"]) {
    [self emitPasswordSetupOperation:@"back"];
    return;
  }
  if ([phase isEqualToString:@"intro"]) {
    self.nuxTutorialPaused=YES;
    if(self.nuxTutorialStep>0){self.nuxTutorialStep--;[self renderIntroScene];}
    else [self renderSplashScene];
    return;
  }
  if ([phase isEqualToString:@"auth"]) {
    if (RadiusNuxAuthIsVerificationStep(self.authStep)) {
      [self goBackFromAuthVerification:sender];
      return;
    }
    if (RadiusNuxTutorialGlassClass()) {
      self.nuxTutorialPaused = NO;
      self.nuxTutorialStep = 0;
      [self renderSplashScene];
    } else {
      self.nuxTutorialPaused = YES;
      [self renderIntroScene];
    }
    return;
  }
  if ([phase isEqualToString:@"welcome"]) {
    NSString* email = self.authEmailField.stringValue ?: @"";
    [self renderAuthFormSceneWithMode:(self.authSignupMode ? @"signup" : @"signin") email:email error:@"" busy:NO];
    return;
  }
  if ([phase isEqualToString:@"postcard"]) {
    [self renderWelcomeScene];
    return;
  }
  if ([phase isEqualToString:@"import"]) {
    self.panel.delegate = self;
    self.embeddedImportContentView = nil;
    [self renderCompletedPostcardSceneForNavigation];
    return;
  }
  if ([phase isEqualToString:@"subscription"]) {
    self.panel.delegate = self;
    self.embeddedImportContentView = nil;
    NSString* email = self.authEmailField.stringValue ?: @"";
    [self renderAuthFormSceneWithMode:(self.authSignupMode ? @"signup" : @"signin") email:email error:@"" busy:NO];
    return;
  }
  if ([phase isEqualToString:@"privacy"]) {
    [self emitPasswordSetupOperation:@"show"];
    return;
  }
  if ([phase isEqualToString:@"default-browser"]) {
    if(!RadiusNuxApplePasswordsEnabled()){[self renderSettingsAppearanceScene];return;}
    [self emitPasswordSetupOperation:@"show"];
    return;
  }
  if ([phase isEqualToString:@"stamp"]) {
    self.stampConfettiShown = NO;
    [self renderDefaultBrowserScene];
    return;
  }
}

- (void)navigateForward:(id)sender {
  (void)sender;
  if (![self canNavigateForward]) return;

  EmitNuxAnalyticsInteraction(@"navigation_forward_selected", nil);

  NSString* phase = self.phase ?: @"";
  if ([phase isEqualToString:@"import-result"]) { [[self activeForwardActionButton] performClick:sender]; return; }
  if ([phase isEqualToString:@"password-setup"]) {
    [self.passwordSetupNextButton performClick:sender];
    return;
  }
  if ([phase isEqualToString:@"splash"]) {
    [self renderIntroScene];
    return;
  }
  if ([phase isEqualToString:@"intro"]) {
    [self advanceNuxTutorial:sender];
    return;
  }
  if ([phase isEqualToString:@"postcard"]) {
    [self startImport:sender];
    return;
  }
  if ([phase isEqualToString:@"import"]) {
    NSButton* importForwardButton = [self activeForwardActionButton];
    if (importForwardButton) {
      [importForwardButton performClick:sender];
      [self refreshBottomNavigationState];
      return;
    }
    [self emitPasswordSetupOperation:@"show"];
    return;
  }
  if ([phase isEqualToString:@"subscription"]) {
    NSButton* modalButton = [self visiblePrimaryReturnButtonInView:self.skipSubscriptionOverlay];
    if (!modalButton) {
      modalButton = [self visiblePrimaryReturnButtonInView:self.apiKeyOverlay];
    }
    if (modalButton) {
      [modalButton performClick:sender];
      [self refreshBottomNavigationState];
      return;
    }
    [self connectSelectedSubscriptionProvider:sender];
    return;
  }
  if ([phase isEqualToString:@"privacy"]) {
    [self confirmPrivacyChoice:sender];
    return;
  }
  if ([phase isEqualToString:@"default-browser"]) {
    [self.defaultBrowserNextButton performClick:sender];
    return;
  }
  if ([phase isEqualToString:@"stamp"]) {
    [self finishNux:sender];
  }
}

- (void)continueFromIntro:(id)sender {
  (void)sender;
  self.nuxTutorialStep=0;
  [self renderIntroScene];
}

- (void)toggleAuthMode:(id)sender {
  (void)sender;
  if (RadiusNuxAuthHandoffReady(self.configuration)) return;
  if(self.authBusy||![self.phase isEqual:@"auth"]||RadiusNuxAuthIsVerificationStep(self.authStep))return;
  NSString* email = self.authEmailField.stringValue ?: @"";
  NSString* nextMode = self.authSignupMode ? @"signin" : @"signup";
  EmitNuxAnalyticsInteraction(@"auth_mode_toggled", @{
    @"authMode" : nextMode,
  });
  [self renderAuthFormSceneWithMode:nextMode email:email error:@"" busy:NO];
}

- (void)submitAuthForm:(id)sender {
  (void)sender;
  if (self.authBusy) return;
  if (RadiusNuxAuthHandoffReady(self.configuration)) {
    [self setAuthBusy:YES]; EmitNuxActionPayload(@{@"type":@"close"}); return;
  }

  EmitNuxAnalyticsInteraction(@"auth_submit_selected", @{
    @"authMode" : self.authSignupMode ? @"signup" : @"signin",
    @"authMethod" : @"password",
  });

  NSString* email = [self.authEmailField.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] ?: @"";
  NSString* password = self.authPasswordField.stringValue ?: @"";
  NSString* confirmPassword = self.authConfirmField.stringValue ?: @"";
  if (email.length == 0 || password.length == 0) {
    [self showAuthError:@"Enter your email and password."];
    return;
  }
  if (self.authSignupMode && ![password isEqualToString:confirmPassword]) {
    [self showAuthError:@"Passwords do not match."];
    return;
  }

  [self showAuthError:@""];
  [self setAuthBusy:YES];
  EmitNuxActionPayload(@{
    @"type" : @"auth-password",
    @"mode" : self.authSignupMode ? @"signup" : @"signin",
    @"email" : email,
    @"password" : password,
  });
}

- (void)submitAuthVerificationCode:(id)sender {
  (void)sender;
  if (self.authBusy) return;
  if (RadiusNuxAuthHandoffReady(self.configuration)) {
    [self setAuthBusy:YES]; EmitNuxActionPayload(@{@"type":@"close"}); return;
  }

  EmitNuxAnalyticsInteraction(@"auth_verification_submit_selected", @{
    @"authMethod" : @"email_verification",
  });

  NSString* code = [self.authVerificationCodeField.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] ?: @"";
  if (code.length == 0) {
    [self showAuthError:@"Enter the verification code from your email."];
    return;
  }

  [self showAuthError:@""];
  [self setAuthBusy:YES];
  EmitNuxActionPayload(@{
    @"type" : @"auth-verify-email",
    @"code" : code,
  });
}

- (void)goBackFromAuthVerification:(id)sender {
  (void)sender;
  if (self.authBusy) return;
  if (RadiusNuxAuthHandoffReady(self.configuration)) return;
  [self showAuthError:@""];
  EmitNuxActionPayload(@{ @"type" : @"auth-verification-back" });
}

- (void)startGoogleAuth:(id)sender {
  (void)sender;
  if (self.authBusy) return;
  if (RadiusNuxAuthHandoffReady(self.configuration)) return;
  EmitNuxAnalyticsInteraction(@"auth_oauth_selected", @{
    @"authMode" : self.authSignupMode ? @"signup" : @"signin",
    @"authMethod" : @"oauth",
    @"provider" : @"google",
  });
  [self showAuthError:@""];
  [self setAuthBusy:YES];
  self.authGoogleButton.title = @"Opening...";
  NSString* email = [self.authEmailField.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] ?: @"";
  EmitNuxActionPayload(@{
    @"type" : @"auth-oauth",
    @"provider" : @"GoogleOAuth",
    @"mode" : self.authSignupMode ? @"signup" : @"signin",
    @"email" : email,
  });
}

- (void)startGitHubAuth:(id)sender {
  (void)sender;
  if (self.authBusy) return;
  if (RadiusNuxAuthHandoffReady(self.configuration)) return;
  EmitNuxAnalyticsInteraction(@"auth_oauth_selected", @{
    @"authMode" : self.authSignupMode ? @"signup" : @"signin",
    @"authMethod" : @"oauth",
    @"provider" : @"github",
  });
  [self showAuthError:@""];
  [self setAuthBusy:YES];
  self.authGithubButton.title = @"Opening...";
  NSString* email = [self.authEmailField.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] ?: @"";
  EmitNuxActionPayload(@{
    @"type" : @"auth-oauth",
    @"provider" : @"GitHubOAuth",
    @"mode" : self.authSignupMode ? @"signup" : @"signin",
    @"email" : email,
  });
}

- (void)openPostcard:(id)sender {
  (void)sender;
  EmitNuxAnalyticsInteraction(@"postcard_opened", nil);
  [self renderSubscriptionScene];
}

- (void)startImport:(id)sender {
  (void)sender;
  if (self.importStartRequested) return;
  self.importStartRequested = YES;
  [self refreshBottomNavigationState];
  EmitNuxActionPayload(@{@"type" : @"start-import"});
}

- (NSButton*)stampActionButtonWithSymbol:(NSString*)symbol toolTip:(NSString*)toolTip action:(SEL)action {
  NSButton* button = [NSButton buttonWithTitle:@"" target:self action:action];
  button.bordered = NO;
  button.focusRingType = NSFocusRingTypeNone;
  button.font = RadiusNuxSansFont(14.0, NSFontWeightSemibold);
  button.wantsLayer = YES;
  button.layer.backgroundColor = [[NSColor whiteColor] colorWithAlphaComponent:0.90].CGColor;
  button.layer.borderColor = [[NSColor blackColor] colorWithAlphaComponent:0.12].CGColor;
  button.layer.borderWidth = 1.0;
  button.layer.cornerRadius = 10.0;
  button.layer.shadowColor = NSColor.blackColor.CGColor;
  button.layer.shadowOpacity = 0.08;
  button.layer.shadowRadius = 5.0;
  button.layer.shadowOffset = NSMakeSize(0.0, -2.0);
  button.toolTip = toolTip;
  button.accessibilityLabel = toolTip;
  button.contentTintColor = HexColor(0x242426);
  if (@available(macOS 11.0, *)) {
    button.image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:toolTip];
    button.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:13.0 weight:NSFontWeightSemibold];
    button.imagePosition = NSImageOnly;
  }
  button.alphaValue = 0.0;
  button.enabled = NO;
  return button;
}

- (NSString*)currentStampExportPath {
  NSString* colorPath = NativeString(DictionaryValue([self assetDictionary], @"stampColorImagePath"), @"");
  if (colorPath.length > 0) return colorPath;
  return NativeString(DictionaryValue([self assetDictionary], @"stampImagePath"), @"");
}

- (NSString*)personalizedStampExportPath {
  NSString* sourcePath = [self currentStampExportPath];
  NSView* exportView = self.stampExportView;
  if (sourcePath.length == 0 || ![NSFileManager.defaultManager fileExistsAtPath:sourcePath] || !exportView) return @"";

  NSImage* sourceImage = [self cachedImageForPath:sourcePath];
  NSSize pixelSize = RadiusNuxImagePixelSize(sourceImage);
  if (pixelSize.width <= 0.0 || pixelSize.height <= 0.0) {
    pixelSize = exportView.bounds.size;
  }

  NSString* firstName = [self.firstName stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] ?: @"";
  NSString* lastName = [self.lastName stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] ?: @"";
  NSString* ownerName = [@[ firstName, lastName ] componentsJoinedByString:@" "];
  ownerName = [ownerName stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
  NSString* stampName = NativeString(DictionaryValue([self assetDictionary], @"stampDisplayName"), @"Radius Stamp");
  NSString* ownerTag = NativeString(DictionaryValue([self assetDictionary], @"stampOwnerTag"), @"");
  NSMutableArray<NSString*>* fileNameParts = [NSMutableArray arrayWithObject:@"Radius Stamp"];
  if (ownerName.length > 0 && [ownerName caseInsensitiveCompare:@"there"] != NSOrderedSame) [fileNameParts addObject:ownerName];
  if (stampName.length > 0) [fileNameParts addObject:stampName];
  if (ownerTag.length > 0) [fileNameParts addObject:ownerTag];

  NSCharacterSet* invalidCharacters = [NSCharacterSet characterSetWithCharactersInString:@"/\\?%*|\"<>:"];
  NSString* baseName = [fileNameParts componentsJoinedByString:@" - "];
  baseName = [[baseName componentsSeparatedByCharactersInSet:invalidCharacters] componentsJoinedByString:@" "];
  baseName = [baseName stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
  if (baseName.length == 0) baseName = @"Radius Stamp";

  NSString* exportDirectory = [NSTemporaryDirectory() stringByAppendingPathComponent:@"Radius NUX Stamps"];
  if (![NSFileManager.defaultManager createDirectoryAtPath:exportDirectory withIntermediateDirectories:YES attributes:nil error:nil]) return @"";
  NSString* exportPath = [exportDirectory stringByAppendingPathComponent:[baseName stringByAppendingPathExtension:@"png"]];

  NSBitmapImageRep* bitmap = [[NSBitmapImageRep alloc]
      initWithBitmapDataPlanes:NULL
                   pixelsWide:(NSInteger)MAX(1.0, round(pixelSize.width))
                   pixelsHigh:(NSInteger)MAX(1.0, round(pixelSize.height))
                bitsPerSample:8
              samplesPerPixel:4
                     hasAlpha:YES
                     isPlanar:NO
               colorSpaceName:NSCalibratedRGBColorSpace
                  bytesPerRow:0
                 bitsPerPixel:0];
  if (!bitmap) return @"";
  bitmap.size = exportView.bounds.size;
  [exportView displayIfNeeded];
  [exportView cacheDisplayInRect:exportView.bounds toBitmapImageRep:bitmap];
  NSData* pngData = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
  if (![pngData writeToFile:exportPath atomically:YES]) return @"";
  return exportPath;
}

- (NSString*)currentStampId {
  return NativeString(DictionaryValue([self assetDictionary], @"stampId"), @"");
}

- (NSString*)stampDownloadDestinationPathForSourcePath:(NSString*)sourcePath {
  NSArray<NSString*>* downloadsDirectories = NSSearchPathForDirectoriesInDomains(NSDownloadsDirectory, NSUserDomainMask, YES);
  NSString* downloadsDirectory = downloadsDirectories.firstObject ?: NSHomeDirectory();
  NSString* extension = sourcePath.pathExtension.length > 0 ? sourcePath.pathExtension : @"png";
  NSString* baseName = sourcePath.lastPathComponent.stringByDeletingPathExtension;
  if (baseName.length == 0) baseName = @"Radius Stamp";
  NSFileManager* fileManager = NSFileManager.defaultManager;
  for (NSInteger index = 0; index < 1000; index += 1) {
    NSString* fileName = index == 0
      ? [baseName stringByAppendingPathExtension:extension]
      : [[NSString stringWithFormat:@"%@ %ld", baseName, (long)(index + 1)] stringByAppendingPathExtension:extension];
    NSString* destination = [downloadsDirectory stringByAppendingPathComponent:fileName];
    if (![fileManager fileExistsAtPath:destination]) return destination;
  }
  return [downloadsDirectory stringByAppendingPathComponent:[baseName stringByAppendingPathExtension:extension]];
}

- (void)setStampActionControlsVisible:(BOOL)visible animated:(BOOL)animated {
  NSString* exportPath = [self currentStampExportPath];
  BOOL canExport = visible && exportPath.length > 0 && [NSFileManager.defaultManager fileExistsAtPath:exportPath];
  for (NSButton* button in self.stampActionButtons ?: @[]) {
    BOOL isReroll = button.action == @selector(rerollStamp:);
    BOOL enabled = visible && (isReroll || canExport);
    button.enabled = enabled;
    CGFloat targetAlpha = visible ? (enabled ? 1.0 : 0.34) : 0.0;
    if (animated) {
      [NSAnimationContext runAnimationGroup:^(NSAnimationContext* context) {
        context.duration = 0.18;
        button.animator.alphaValue = targetAlpha;
      }];
    } else {
      button.alphaValue = targetAlpha;
    }
  }
}

- (void)showStampConfettiInView:(NSView*)view {
  if (!view || self.stampConfettiShown || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return;
  self.stampConfettiShown = YES;

  RadiusNuxConfettiOverlayView* overlay = [[RadiusNuxConfettiOverlayView alloc] initWithFrame:view.bounds];
  overlay.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  overlay.wantsLayer = YES;
  overlay.layer.backgroundColor = NSColor.clearColor.CGColor;
  overlay.layer.masksToBounds = YES;
  [view addSubview:overlay positioned:NSWindowAbove relativeTo:nil];

  CAEmitterLayer* emitter = [CAEmitterLayer layer];
  emitter.name = @"nux-stamp-confetti";
  emitter.frame = overlay.bounds;
  emitter.masksToBounds = YES;
  emitter.emitterShape = kCAEmitterLayerLine;
  emitter.emitterMode = kCAEmitterLayerSurface;
  emitter.renderMode = kCAEmitterLayerUnordered;
  emitter.emitterPosition = CGPointMake(NSMidX(overlay.bounds), -16.0);
  emitter.emitterSize = CGSizeMake(NSWidth(overlay.bounds) + 80.0, 1.0);
  emitter.birthRate = 1.0;
  emitter.beginTime = CACurrentMediaTime();

  NSArray<NSColor*>* colors = @[
    HexColor(0x3A9676),
    HexColor(0xF0C84B),
    HexColor(0xE66D8E),
    HexColor(0x61A9C9),
    HexColor(0xF48F45),
  ];
  NSMutableArray<CAEmitterCell*>* cells = [NSMutableArray arrayWithCapacity:colors.count];
  [colors enumerateObjectsUsingBlock:^(NSColor* color, NSUInteger index, BOOL* stop) {
    (void)stop;
    NSSize size = index % 2 == 0 ? NSMakeSize(5.0, 9.0) : NSMakeSize(8.0, 4.0);
    [cells addObject:RadiusNuxConfettiEmitterCell(color, size, [NSString stringWithFormat:@"stamp-confetti-%lu", (unsigned long)index])];
  }];
  emitter.emitterCells = cells;
  [overlay.layer addSublayer:emitter];

  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.52 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    emitter.birthRate = 0.0;
  });
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.9 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    [emitter removeFromSuperlayer];
    [overlay removeFromSuperview];
  });
}

- (void)shareStamp:(id)sender {
  EmitNuxAnalyticsInteraction(@"stamp_share_selected", nil);
  NSString* exportPath = [self personalizedStampExportPath];
  if (exportPath.length == 0 || ![NSFileManager.defaultManager fileExistsAtPath:exportPath]) return;
  NSURL* fileUrl = [NSURL fileURLWithPath:exportPath];
  self.stampSharingPicker = [[NSSharingServicePicker alloc] initWithItems:@[ fileUrl ]];
  NSView* anchorView = [sender isKindOfClass:NSView.class] ? (NSView*)sender : self.panel.contentView;
  [self.stampSharingPicker showRelativeToRect:anchorView.bounds ofView:anchorView preferredEdge:NSMinYEdge];
}

- (void)downloadStamp:(id)sender {
  (void)sender;
  EmitNuxAnalyticsInteraction(@"stamp_download_selected", nil);
  NSString* exportPath = [self personalizedStampExportPath];
  if (exportPath.length == 0 || ![NSFileManager.defaultManager fileExistsAtPath:exportPath]) {
    EmitNuxAnalyticsInteraction(@"stamp_download_failed", nil);
    return;
  }
  NSString* destination = [self stampDownloadDestinationPathForSourcePath:exportPath];
  if ([NSFileManager.defaultManager copyItemAtPath:exportPath toPath:destination error:nil]) {
    self.stampStatusLabel.stringValue = @"Saved to Downloads";
    EmitNuxAnalyticsInteraction(@"stamp_download_succeeded", nil);
  } else {
    self.stampStatusLabel.stringValue = @"Could not save stamp";
    EmitNuxAnalyticsInteraction(@"stamp_download_failed", nil);
  }
}

- (void)rerollStamp:(id)sender {
  (void)sender;
  self.stampStatusLabel.stringValue = @"Finding another stamp...";
  [self setStampActionControlsVisible:NO animated:YES];
  NSString* stampId = [self currentStampId];
  EmitNuxActionPayload(@{
    @"type" : @"reroll-stamp",
    @"stampId" : stampId ?: @"",
  });
}

- (void)finishNux:(id)sender {
  (void)sender;
  EmitNuxActionPayload(@{@"type" : @"close"});
}

- (void)selectSubscriptionProviderId:(NSString*)providerId {
  NSString* normalizedProviderId = providerId ?: @"";
  if (
    normalizedProviderId.length > 0
    && !self.subscriptionOptionButtons[normalizedProviderId]
  ) {
    normalizedProviderId = @"";
  }

  self.selectedSubscriptionProvider = normalizedProviderId;
  for (NSString* optionProviderId in self.subscriptionOptionButtons) {
    RadiusSettingsOnboardingChoice* option = self.subscriptionOptionButtons[optionProviderId];
    option.state = [optionProviderId isEqualToString:normalizedProviderId] ? NSControlStateValueOn : NSControlStateValueOff; option.needsDisplay = YES;
  }
  [self updateSubscriptionNextButtonState];
}

- (void)updateSubscriptionNextButtonState {
  if (!self.subscriptionNextButton) return;
  BOOL connected = [self hasAuthenticatedSubscriptionSelection];
  NSDictionary* harness = [self agentHarnessForId:self.selectedSubscriptionProvider];
  BOOL hasSelection = harness != nil;
  NSString* name = NativeString(harness[@"label"],@"Agent");
  ((RadiusSettingsActionButton*)self.subscriptionNextButton).stationaryTitlePrefix=@"Connect ";
  self.subscriptionNextButton.title = connected ? @"Continue" : [NSString stringWithFormat:@"Connect %@",name];
  self.subscriptionNextButton.accessibilityLabel = self.subscriptionNextButton.title;
  self.subscriptionNextButton.enabled = hasSelection && !self.harnessConnectionBusy;
  self.subscriptionNextButton.alphaValue = 1;
  self.subscriptionHeadingLabel.stringValue = connected ? [NSString stringWithFormat:@"%@ is connected.",name] : @"Use your own account, or connect with an API key.";
  self.subscriptionDetailLabel.stringValue = hasSelection ? @"" : @"No agents are available. You can connect one later in Settings.";
  self.subscriptionDetailLabel.hidden = hasSelection;
  [self.subscriptionNextButton.superview.superview layoutSubtreeIfNeeded];
  [self refreshBottomNavigationState];
}

- (void)connectSubscriptionProvider:(id)sender {
  NSString* provider = @"";
  if ([sender respondsToSelector:@selector(identifier)]) {
    provider = [(NSButton*)sender identifier] ?: @"";
  }
  if (provider.length == 0 || !self.subscriptionOptionButtons[provider]) return;
  EmitNuxAnalyticsInteraction(@"subscription_provider_selected", @{
    @"harnessId" : provider,
  });
  [self selectSubscriptionProviderId:provider];
}

- (void)connectSelectedSubscriptionProvider:(id)sender {
  (void)sender;
  NSString* provider = self.selectedSubscriptionProvider ?: @"";
  if (provider.length == 0) return;
  if (![self isSubscriptionProviderAuthenticated:provider]) {
    self.pendingHarnessId = provider;
    [self showAuthMethodModalForSelectedProvider];
    return;
  }
  [self updateSubscriptionDeviceCode:@"" url:@"" provider:@""];
  EmitNuxActionPayload(@{
    @"type" : @"subscription-continued",
    @"harnessId" : provider,
  });
  EmitNuxActionPayload(@{@"type":@"start-import"});
}

- (void)connectSubscriptionWithApiKey:(id)sender {
  (void)sender;
  [self updateSubscriptionDeviceCode:@"" url:@"" provider:@""];
  self.subscriptionApiKeyMode = YES;
  [self renderSubscriptionScene];
}

- (void)connectSubscriptionWithLogin:(id)sender {
  (void)sender;
  [self updateSubscriptionDeviceCode:@"" url:@"" provider:@""];
  self.subscriptionApiKeyMode = NO;
  [self renderSubscriptionScene];
}

- (void)skipSubscription:(id)sender {
  (void)sender;
  EmitNuxAnalyticsInteraction(@"subscription_skip_selected", nil);
  [self showSkipSubscriptionConfirmation];
}

- (void)showSkipSubscriptionConfirmation {
  BOOL animated = !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  [self.skipSubscriptionOverlay removeFromSuperview];

  NSView* parentView = self.currentSceneContainer ?: self.sceneView;
  if (!parentView) return;
  [self clearSubscriptionOptionHoverStates];

  RadiusNuxDismissibleScrimView* overlay = [[RadiusNuxDismissibleScrimView alloc] initWithFrame:parentView.bounds];
  overlay.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  overlay.wantsLayer = YES;
  overlay.layer.backgroundColor = RadiusOnboardingScrimColor().CGColor;
  overlay.alphaValue = animated ? 0.0 : 1.0;
  overlay.dismissalTarget = self;
  overlay.dismissalAction = @selector(dismissSkipSubscriptionConfirmation:);
  [parentView addSubview:overlay positioned:NSWindowAbove relativeTo:nil];
  self.skipSubscriptionOverlay = overlay;

  const CGFloat modalWidth = 500.0;
  const CGFloat modalHeight = 202.0;
  FlippedView* modal = [[FlippedView alloc] initWithFrame:NSMakeRect(floor((NSWidth(overlay.bounds) - modalWidth) / 2.0),
                                                            floor((NSHeight(overlay.bounds) - modalHeight) / 2.0),
                                                            modalWidth,
                                                            modalHeight)];
  modal.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
  modal.wantsLayer = YES;
  RadiusSettingsGroupView* background = RadiusSettingsGroup(modal.bounds, YES);
  background.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [modal addSubview:background];
  modal.layer.cornerRadius = RadiusSettingsGroupRadius;
  modal.layer.shadowColor = [[NSColor blackColor] colorWithAlphaComponent:0.20].CGColor;
  modal.layer.shadowOpacity = 1.0;
  modal.layer.shadowRadius = 22.0;
  modal.layer.shadowOffset = NSMakeSize(0.0, -8.0);
  modal.alphaValue = animated ? 0.0 : 1.0;
  [overlay addSubview:modal];
  self.skipSubscriptionModal = modal;

  NSTextField* title = RadiusNuxLabel(@"Skip agent setup?",
    NSMakeRect(28.0, 28.0, modalWidth - 56.0, 28.0),
    [NSFont systemFontOfSize:17 weight:NSFontWeightSemibold],
    NSColor.labelColor,
    NSTextAlignmentLeft);
  title.maximumNumberOfLines = 1;
  [modal addSubview:title];

  NSString* bodyText = @"Chat and agent features need a connected provider. You can connect one later in Settings.";
  NSTextField* body = [NSTextField wrappingLabelWithString:bodyText];
  body.frame = NSMakeRect(28.0, 67.0, modalWidth - 56.0, 48.0);
  body.font = [NSFont systemFontOfSize:13 weight:NSFontWeightRegular];
  body.textColor = NSColor.secondaryLabelColor;
  body.lineBreakMode = NSLineBreakByWordWrapping;
  [modal addSubview:body];

  const CGFloat buttonGap = 12.0;
  RadiusSettingsActionButton* skipButton = RadiusOnboardingAction(@"Skip for now", self, @selector(confirmSkipSubscription:), NO);
  RadiusSettingsActionButton* chooseProviderButton = RadiusOnboardingAction(@"Choose an agent", self, @selector(dismissSkipSubscriptionConfirmation:), YES);
  const CGFloat skipButtonWidth = skipButton.preferredActionWidth;
  const CGFloat chooseProviderButtonWidth = chooseProviderButton.preferredActionWidth;
  const CGFloat buttonGroupWidth = skipButtonWidth + buttonGap + chooseProviderButtonWidth;
  const CGFloat buttonX = modalWidth - 28.0 - buttonGroupWidth;
  const CGFloat buttonY = modalHeight - 64.0;
  skipButton.frame = NSMakeRect(buttonX, buttonY, skipButtonWidth, 36.0);
  [modal addSubview:skipButton];

  chooseProviderButton.frame = NSMakeRect(buttonX + skipButtonWidth + buttonGap, buttonY, chooseProviderButtonWidth, 36.0);
  chooseProviderButton.keyEquivalentModifierMask = 0;
  [modal addSubview:chooseProviderButton];

  [self refreshBottomNavigationState];
  if (animated) {
    [NSAnimationContext
      runAnimationGroup:^(NSAnimationContext* context) {
        context.duration = RadiusInteractionDuration;
        context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
        overlay.animator.alphaValue = 1.0;
        modal.animator.alphaValue = 1.0;
      }
      completionHandler:nil];
  }
}

- (void)hideSkipSubscriptionConfirmationAnimated:(BOOL)animated {
  ModalScrimView* overlay = self.skipSubscriptionOverlay;
  if (!overlay) return;

  void (^removeOverlay)(void) = ^{
    [overlay removeFromSuperview];
    if (self.skipSubscriptionOverlay == overlay) {
      self.skipSubscriptionOverlay = nil;
      self.skipSubscriptionModal = nil;
      [self refreshBottomNavigationState];
    }
  };

  if (!animated || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    removeOverlay();
    return;
  }

  [NSAnimationContext
    runAnimationGroup:^(NSAnimationContext* context) {
      context.duration = RadiusInteractionDuration;
      context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
      overlay.animator.alphaValue = 0.0;
    }
    completionHandler:removeOverlay];
}

- (void)dismissSkipSubscriptionConfirmation:(id)sender {
  (void)sender;
  EmitNuxAnalyticsInteraction(@"subscription_skip_cancelled", nil);
  [self hideSkipSubscriptionConfirmationAnimated:YES];
}

- (void)confirmSkipSubscription:(id)sender {
  (void)sender;
  [self hideSkipSubscriptionConfirmationAnimated:NO];
  [self updateSubscriptionDeviceCode:@"" url:@"" provider:@""];
  EmitNuxActionPayload(@{@"type" : @"subscription-skipped"});
  EmitNuxActionPayload(@{@"type":@"start-import"});
}

// Obsolete NUX controls may still have queued actions after a phase change.
// Never turn a removed onboarding screen into an implicit preference write.
- (void)choosePrivacyOption:(id)sender {}
- (void)selectPrivacyChoice:(NSString*)choice {}
- (void)updatePrivacyNextButtonState {}
- (void)confirmPrivacyChoice:(id)sender {}

- (void)chooseDefaultBrowserOption:(id)sender {
  NSString* choice = @"";
  if ([sender respondsToSelector:@selector(identifier)]) {
    choice = [(NSButton*)sender identifier] ?: @"";
  }
  if (choice.length == 0 && [sender isKindOfClass:RadiusNuxDefaultBrowserOptionButton.class]) {
    choice = ((RadiusNuxDefaultBrowserOptionButton*)sender).identifier ?: @"";
  }

  EmitNuxAnalyticsInteraction(@"default_browser_option_selected", @{
    @"enabled" : @([choice isEqualToString:@"yes"]),
  });
  [self selectDefaultBrowserChoice:choice];
}

- (void)selectDefaultBrowserChoice:(NSString*)choice {
  NSString* normalizedChoice = choice ?: @"";
  if (normalizedChoice.length > 0 && !self.defaultBrowserOptionButtons[normalizedChoice]) {
    normalizedChoice = @"";
  }

  self.selectedDefaultBrowserChoice = normalizedChoice;
  for (NSString* optionId in self.defaultBrowserOptionButtons) {
    RadiusSettingsActionButton* option = self.defaultBrowserOptionButtons[optionId];
    option.state = [optionId isEqualToString:normalizedChoice] ? NSControlStateValueOn : NSControlStateValueOff; option.needsDisplay = YES;
  }
  [self updateDefaultBrowserNextButtonState];
  [self refreshBottomNavigationState];
}

- (void)updateDefaultBrowserNextButtonState {
  if (!self.defaultBrowserNextButton) return;
  BOOL hasSelection = (self.selectedDefaultBrowserChoice ?: @"").length > 0;
  self.defaultBrowserNextButton.enabled = hasSelection;
  self.defaultBrowserNextButton.alphaValue = hasSelection ? 1.0 : 0.42;
}

- (void)confirmDefaultBrowserChoice:(id)sender {
  (void)sender;
  NSString* choice = self.selectedDefaultBrowserChoice ?: @"";
  if (choice.length == 0) return;
  EmitNuxAnalyticsInteraction(@"default_browser_continue_selected", @{
    @"enabled" : @([choice isEqualToString:@"yes"]),
  });
  if ([choice isEqualToString:@"yes"]) {
    EmitNuxActionPayload(@{@"type" : @"set-default-browser"});
    return;
  }
  EmitNuxActionPayload(@{@"type" : @"close"});
}

- (void)clearSubscriptionOptionHoverStates {
  for (RadiusSettingsOnboardingChoice* option in self.subscriptionOptionButtons.allValues) {
    if (!option.hovered) continue;
    option.hovered = NO;
    option.needsDisplay = YES;
  }
}

- (void)setAgentAccountLoginBusy:(BOOL)busy {
  _agentAccountLoginBusy = busy;
  [self updateHarnessConnectionBusy:busy error:@""];
  self.accountLoginButton.title = busy
                                    ? @"Opening browser..."
                                    : (self.accountLoginButtonDefaultTitle.length > 0 ? self.accountLoginButtonDefaultTitle : @"Sign in");
  [self layoutNuxAccountAuthModal];
}

- (void)layoutNuxApiKeyActions {
  if (!self.apiKeyModal || !self.apiKeyConnectButton) return;
  RadiusSettingsActionButton* connect = (RadiusSettingsActionButton*)self.apiKeyConnectButton;
  RadiusSettingsActionButton* cancel = (RadiusSettingsActionButton*)self.apiKeyCancelButton;
  const CGFloat inset = 28.0, gap = 12.0, height = 38.0;
  CGFloat y = NSHeight(self.apiKeyModal.bounds) - 62.0;
  connect.frame = NSMakeRect(NSWidth(self.apiKeyModal.bounds) - inset - connect.preferredActionWidth,
    y, connect.preferredActionWidth, height);
  cancel.frame = NSMakeRect(NSMinX(connect.frame) - gap - cancel.preferredActionWidth,
    y, cancel.preferredActionWidth, height);
}

- (void)updateHarnessConnectionBusy:(BOOL)busy error:(NSString*)error {
  _harnessConnectionBusy = busy;
  if (!busy) _agentAccountLoginBusy = NO;
  self.accountLoginButton.enabled = !busy;
  self.accountApiKeyButton.enabled = !busy;
  if (!busy && self.accountLoginButton) {
    self.accountLoginButton.title = self.accountLoginButtonDefaultTitle.length > 0
                                      ? self.accountLoginButtonDefaultTitle
                                      : @"Sign in";
  }
  self.apiKeyField.enabled = !busy;
  self.apiKeyCancelButton.enabled = self.agentAccountLoginBusy || !busy;
  self.apiKeyConnectButton.enabled = !busy;
  self.apiKeyCancelButton.alphaValue = self.apiKeyCancelButton.enabled ? 1.0 : 0.42;
  self.apiKeyConnectButton.alphaValue = busy ? 0.42 : 1.0;
  self.apiKeyConnectButton.title = busy && !self.agentAccountLoginBusy ? @"Connecting…" : @"Connect";
  [self.apiKeyConnectButton setNeedsDisplay:YES];
  NSString* normalizedError = error ?: @"";
  self.apiKeyErrorLabel.stringValue = normalizedError;
  self.apiKeyErrorLabel.hidden = normalizedError.length == 0;
  [self layoutNuxAccountAuthModal];
  [self layoutNuxApiKeyActions];
}

- (void)layoutNuxAccountAuthModal {
  if(![self.apiKeyModal.identifier isEqual:@"nux-account-auth-modal"]||!self.apiKeyOverlay)return;
  CGFloat width=NSWidth(self.apiKeyModal.bounds),inset=24,gap=12;
  CGFloat errorHeight=self.apiKeyErrorLabel.hidden?0:48;
  CGFloat height=180+errorHeight,buttonY=height-inset-36;
  self.apiKeyModal.frame=NSMakeRect(floor((NSWidth(self.apiKeyOverlay.bounds)-width)/2),
    floor((NSHeight(self.apiKeyOverlay.bounds)-height)/2),width,height);
  self.apiKeyErrorLabel.frame=NSMakeRect(inset,104,width-inset*2,40);
  RadiusSettingsActionButton* primary=(RadiusSettingsActionButton*)self.accountLoginButton;
  RadiusSettingsActionButton* cancel=(RadiusSettingsActionButton*)self.apiKeyCancelButton;
  CGFloat cancelWidth=[cancel preferredActionWidth];
  CGFloat keyWidth=self.accountApiKeyButton?[self.accountApiKeyButton preferredActionWidth]:0;
  CGFloat primaryWidth=MIN([primary preferredActionWidth],MAX(0,width-inset*2-cancelWidth-gap-(keyWidth?keyWidth+gap:0)));
  primary.frame=NSMakeRect(width-inset-primaryWidth,buttonY,primaryWidth,36);
  cancel.frame=NSMakeRect(NSMinX(primary.frame)-gap-cancelWidth,buttonY,cancelWidth,36);
  if(self.accountApiKeyButton)self.accountApiKeyButton.frame=NSMakeRect(inset,buttonY,
    MIN([self.accountApiKeyButton preferredActionWidth],MAX(0,NSMinX(cancel.frame)-gap-inset)),36);
}

- (void)addHarnessHelpButtonForHarness:(NSDictionary*)harness toModal:(NSView*)modal frame:(NSRect)frame {
  NSString* helpDescription = NativeString(DictionaryValue(harness, @"helpDescription"), @"");
  NSString* docsUrl = NativeString(DictionaryValue(harness, @"docsUrl"), @"");
  if (helpDescription.length == 0 && docsUrl.length == 0) return;

  RadiusSettingsActionButton* helpButton = RadiusOnboardingAction(@"", self, @selector(showSelectedHarnessHelp:), NO);
  helpButton.frame = NSInsetRect(frame, -3, -3);
  helpButton.plain = YES;
  helpButton.identifier = NativeString(DictionaryValue(harness, @"id"), @"");
  helpButton.toolTip = @"Authentication help";
  helpButton.accessibilityLabel = @"Authentication help";
  helpButton.imagePosition = NSImageOnly;
  helpButton.image = [NSImage imageWithSystemSymbolName:@"questionmark.circle" accessibilityDescription:nil];
  helpButton.contentTintColor = NSColor.secondaryLabelColor;
  [modal addSubview:helpButton];
}

- (void)showSelectedHarnessHelp:(id)sender {
  NSString* harnessId = [sender respondsToSelector:@selector(identifier)] ? [(NSButton*)sender identifier] : @"";
  NSDictionary* harness = [self agentHarnessForId:harnessId];
  if (!harness) return;
  NSString* helpDescription = NativeString(DictionaryValue(harness, @"helpDescription"), @"");
  NSString* docsUrl = NativeString(DictionaryValue(harness, @"docsUrl"), @"");
  if (helpDescription.length == 0 && docsUrl.length == 0) return;
  EmitNuxAnalyticsInteraction(@"harness_help_opened", @{
    @"harnessId" : harnessId,
  });

  const CGFloat popoverWidth = 360.0;
  const CGFloat popoverHeight = docsUrl.length > 0 ? 154.0 : 112.0;
  NSViewController* controller = [[NSViewController alloc] init];
  FlippedView* content = [[FlippedView alloc] initWithFrame:NSMakeRect(0.0, 0.0, popoverWidth, popoverHeight)];
  NSTextField* helpLabel = [NSTextField wrappingLabelWithString:helpDescription.length > 0 ? helpDescription : @"Open the provider documentation for authentication details."];
  helpLabel.frame = NSMakeRect(18.0, 16.0, popoverWidth - 36.0, docsUrl.length > 0 ? 78.0 : 82.0);
  helpLabel.font = RadiusNuxSansFont(13.0, NSFontWeightRegular);
  helpLabel.textColor = [NSColor labelColor];
  helpLabel.lineBreakMode = NSLineBreakByWordWrapping;
  [content addSubview:helpLabel];

  if (docsUrl.length > 0) {
    NSButton* docsButton = [NSButton buttonWithTitle:@"Read docs" target:self action:@selector(openSelectedHarnessDocs:)];
    docsButton.frame = NSMakeRect(popoverWidth - 112.0, popoverHeight - 46.0, 94.0, 28.0);
    docsButton.bezelStyle = NSBezelStyleRounded;
    docsButton.identifier = docsUrl;
    [content addSubview:docsButton];
  }

  controller.view = content;
  NSPopover* popover = [[NSPopover alloc] init];
  popover.contentViewController = controller;
  popover.behavior = NSPopoverBehaviorTransient;
  popover.contentSize = NSMakeSize(popoverWidth, popoverHeight);
  self.harnessHelpPopover = popover;
  [popover showRelativeToRect:[(NSView*)sender bounds] ofView:(NSView*)sender preferredEdge:NSMaxYEdge];
}

- (void)openSelectedHarnessDocs:(id)sender {
  NSString* docsUrl = [sender respondsToSelector:@selector(identifier)] ? [(NSButton*)sender identifier] : @"";
  if (docsUrl.length == 0) return;
  [self.harnessHelpPopover close];
  self.harnessHelpPopover = nil;
  EmitNuxActionPayload(@{
    @"type" : @"open-harness-docs",
    @"url" : docsUrl,
  });
}

- (void)chooseSelectedAgentAccountAuth:(id)sender {
  if(sender!=self.accountLoginButton||self.harnessConnectionBusy||!self.accountLoginButton.enabled||
     !self.apiKeyOverlay||![self.apiKeyModal.identifier isEqual:@"nux-account-auth-modal"]||
     self.apiKeyOverlay.superview!=self.currentSceneContainer)return;
  NSString* harnessId = self.pendingHarnessId ?: @"";
  NSString* setupLaneId = self.selectedAccountSetupLaneId ?: @"";
  if (harnessId.length == 0 || setupLaneId.length == 0) return;
  EmitNuxAnalyticsInteraction(@"harness_connect_submit_selected", @{
    @"harnessId" : harnessId,
    @"setupLaneId" : setupLaneId,
  });
  [self setAgentAccountLoginBusy:YES];
  EmitNuxActionPayload(@{
    @"type" : @"connect-harness",
    @"harnessId" : harnessId,
    @"setupLaneId" : setupLaneId,
  });
}

- (void)showAuthMethodModalForSelectedProvider {
  NSString* harnessId=self.pendingHarnessId?:@"";
  NSDictionary* harness=[self agentHarnessForId:harnessId];if(!harness)return;
  NSDictionary* accountLane=[self setupLaneForHarness:harness credentialType:@"ambient"]?:[self setupLaneForHarness:harness credentialType:@"oauth"];
  NSDictionary* apiKeyLane=[self setupLaneForHarness:harness credentialType:@"api-key"];
  self.selectedAccountSetupLaneId=NativeString(accountLane[@"id"],@"");
  self.selectedApiKeySetupLaneId=NativeString(apiKeyLane[@"id"],@"");
  if(!accountLane){if(apiKeyLane)[self showApiKeyModalForSelectedProvider];return;}
  [self.apiKeyOverlay removeFromSuperview];
  self.apiKeyField=nil;self.apiKeyConnectButton=nil;self.accountApiKeyButton=nil;
  ModalScrimView* overlay=[[ModalScrimView alloc] initWithFrame:self.currentSceneContainer.bounds];
  overlay.autoresizingMask=NSViewWidthSizable|NSViewHeightSizable;overlay.wantsLayer=YES;
  overlay.layer.backgroundColor=RadiusOnboardingScrimColor().CGColor;
  [self.currentSceneContainer addSubview:overlay];self.apiKeyOverlay=overlay;
  CGFloat width=456,height=180;
  RadiusSettingsGroupView* modal=RadiusSettingsGroup(NSMakeRect(floor((NSWidth(overlay.bounds)-width)/2),floor((NSHeight(overlay.bounds)-height)/2),width,height),YES);
  modal.identifier=@"nux-account-auth-modal";
  modal.autoresizingMask=NSViewMinXMargin|NSViewMaxXMargin|NSViewMinYMargin|NSViewMaxYMargin;[overlay addSubview:modal];self.apiKeyModal=modal;
  NSString* name=NativeString(harness[@"label"],@"Agent");
  NSTextField* title=RadiusOnboardingLabel([NSString stringWithFormat:@"Connect %@",name],NSMakeRect(24,24,width-76,28),NO);
  title.font=[NSFont systemFontOfSize:17 weight:NSFontWeightSemibold];title.textColor=NSColor.labelColor;[modal addSubview:title];
  [self addHarnessHelpButtonForHarness:harness toModal:modal frame:NSMakeRect(width-52,23,28,28)];
  title.maximumNumberOfLines=1;title.lineBreakMode=NSLineBreakByTruncatingTail;
  NSTextField* detail=RadiusOnboardingLabel(NativeString(accountLane[@"description"],@"Sign in with your existing account."),NSMakeRect(24,62,width-48,40),NO);
  detail.maximumNumberOfLines=2;[modal addSubview:detail];
  if(apiKeyLane){
    RadiusSettingsActionButton* key=RadiusOnboardingAction(@"Use an API key",self,@selector(chooseNuxApiKeyMethod:),NO);
    key.plain=YES;self.accountApiKeyButton=key;[modal addSubview:key];
  }
  self.apiKeyErrorLabel=RadiusOnboardingLabel(@"",NSMakeRect(24,104,width-48,40),NO);
  self.apiKeyErrorLabel.maximumNumberOfLines=2;
  self.apiKeyErrorLabel.textColor=NSColor.systemRedColor;[modal addSubview:self.apiKeyErrorLabel];
  self.apiKeyCancelButton=RadiusOnboardingAction(@"Cancel",self,@selector(cancelApiKeyModal:),NO);
  [modal addSubview:self.apiKeyCancelButton];
  NSString* label=NativeString(accountLane[@"primaryActionLabel"],@"Sign in");
  if([label isEqual:@"CLI"])label=@"Connect";
  self.accountLoginButton=RadiusOnboardingAction(label,self,@selector(chooseSelectedAgentAccountAuth:),YES);
  self.accountLoginButtonDefaultTitle=label;[modal addSubview:self.accountLoginButton];
  self.accountApiKeyButton.nextKeyView=self.apiKeyCancelButton;
  self.apiKeyCancelButton.nextKeyView=self.accountLoginButton;
  self.accountLoginButton.nextKeyView=self.accountApiKeyButton?:self.apiKeyCancelButton;
  [self updateHarnessConnectionBusy:NO error:@""];
  if(!NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    overlay.wantsLayer=YES;CATransition* fade=[CATransition animation];fade.type=kCATransitionFade;fade.duration=RadiusInteractionDuration;
    [overlay.layer addAnimation:fade forKey:@"settings-modal"];
  }
  [self.panel makeFirstResponder:self.accountLoginButton];
}
- (void)chooseNuxApiKeyMethod:(id)sender {
  if(self.harnessConnectionBusy||!self.accountApiKeyButton||sender!=self.accountApiKeyButton||!self.apiKeyOverlay||
    self.apiKeyOverlay.superview!=self.currentSceneContainer)return;
  [self showApiKeyModalForSelectedProvider];
}

- (void)showApiKeyModalForSelectedProvider {
  BOOL animated = !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  NSString* harnessId = self.pendingHarnessId ?: @"";
  NSDictionary* harness = [self agentHarnessForId:harnessId];
  NSDictionary* apiKeyLane = [self setupLaneForHarness:harness credentialType:@"api-key"];
  self.selectedApiKeySetupLaneId = NativeString(DictionaryValue(apiKeyLane, @"id"), @"");
  if (!harness || self.selectedApiKeySetupLaneId.length == 0) return;
  [self.apiKeyOverlay removeFromSuperview];
  self.accountLoginButton = nil;
  self.accountLoginButtonDefaultTitle = @"";
  self.accountApiKeyButton = nil;
  self.agentAccountLoginBusy = NO;

  NSView* parentView = self.currentSceneContainer ?: self.sceneView;
  if (!parentView) return;
  [self clearSubscriptionOptionHoverStates];

  ModalScrimView* overlay = [[ModalScrimView alloc] initWithFrame:parentView.bounds];
  overlay.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  overlay.wantsLayer = YES;
  overlay.layer.backgroundColor = RadiusOnboardingScrimColor().CGColor;
  overlay.alphaValue = animated ? 0.0 : 1.0;
  [parentView addSubview:overlay positioned:NSWindowAbove relativeTo:nil];
  self.apiKeyOverlay = overlay;

  const CGFloat modalWidth = 456.0;
  const CGFloat modalHeight = 310.0;
  FlippedView* modal = [[FlippedView alloc] initWithFrame:NSMakeRect(floor((NSWidth(overlay.bounds) - modalWidth) / 2.0),
                                                            floor((NSHeight(overlay.bounds) - modalHeight) / 2.0),
                                                            modalWidth,
                                                            modalHeight)];
  modal.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
  modal.wantsLayer = YES;
  RadiusSettingsGroupView* background = RadiusSettingsGroup(modal.bounds, YES);
  background.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [modal addSubview:background];
  modal.layer.cornerRadius = RadiusSettingsGroupRadius;
  modal.layer.shadowColor = [[NSColor blackColor] colorWithAlphaComponent:0.20].CGColor;
  modal.layer.shadowOpacity = 1.0;
  modal.layer.shadowRadius = 22.0;
  modal.layer.shadowOffset = NSMakeSize(0.0, -8.0);
  modal.alphaValue = animated ? 0.0 : 1.0;
  [overlay addSubview:modal];
  self.apiKeyModal = modal;

  NSString* providerLabel = NativeString(DictionaryValue(harness, @"label"), @"Agent");
  NSTextField* title = RadiusNuxLabel([NSString stringWithFormat:@"Connect %@", providerLabel],
    NSMakeRect(28.0, 26.0, modalWidth - 92.0, 30.0),
    [NSFont systemFontOfSize:17 weight:NSFontWeightSemibold],
    NSColor.labelColor,
    NSTextAlignmentLeft);
  title.maximumNumberOfLines = 1;
  [modal addSubview:title];
  [self addHarnessHelpButtonForHarness:harness
                               toModal:modal
                                 frame:NSMakeRect(modalWidth - 54.0, 27.0, 26.0, 26.0)];

  self.apiKeyField = [self authTextFieldWithFrame:NSMakeRect(28.0, 68.0, modalWidth - 56.0, 56.0)
                                      placeholder:NativeString(DictionaryValue(apiKeyLane, @"apiKeyPlaceholder"), @"API key")
                                           secure:YES
                                           parent:modal];
  if ([self.apiKeyField.superview isKindOfClass:RadiusNuxAuthFieldHost.class]) {
    __weak RadiusNuxAuthFieldHost* weakApiKeyHost = (RadiusNuxAuthFieldHost*)self.apiKeyField.superview;
    NSString* analyticsHarnessId = [harnessId copy];
    weakApiKeyHost.onRevealToggled = ^(BOOL reveals) {
      EmitNuxAnalyticsInteraction(@"harness_api_key_visibility_toggled", @{
        @"harnessId" : analyticsHarnessId ?: @"",
        @"enabled" : @(reveals),
      });
      [weakApiKeyHost applyRevealsSecureText:reveals];
    };
  }

  NSString* apiDescription = NativeString(DictionaryValue(apiKeyLane, @"description"), @"Paste your API key.");
  NSString* bodyCopy = [NSString stringWithFormat:@"%@ Saved on this Mac.", apiDescription];
  NSTextField* body = [NSTextField wrappingLabelWithString:bodyCopy];
  body.frame = NSMakeRect(28.0, 128.0, modalWidth - 56.0, 42.0);
  body.font = [NSFont systemFontOfSize:13 weight:NSFontWeightRegular];
  body.textColor = NSColor.secondaryLabelColor;
  body.lineBreakMode = NSLineBreakByWordWrapping;
  [modal addSubview:body];

  NSTextField* errorLabel = [NSTextField wrappingLabelWithString:@""];
  errorLabel.frame = NSMakeRect(28.0, 174.0, modalWidth - 56.0, 56.0);
  errorLabel.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
  errorLabel.textColor = [NSColor systemRedColor];
  errorLabel.hidden = YES;
  [modal addSubview:errorLabel];
  self.apiKeyErrorLabel = errorLabel;

  RadiusSettingsActionButton* cancelButton = RadiusOnboardingAction(@"Cancel", self, @selector(cancelApiKeyModal:), NO);
  [modal addSubview:cancelButton];
  self.apiKeyCancelButton = cancelButton;

  RadiusSettingsActionButton* connectButton = RadiusOnboardingAction(@"Connect", self, @selector(submitApiKeyModal:), YES);
  connectButton.accessibilityLabel = @"Connect";
  connectButton.keyEquivalent = @"\r";
  connectButton.keyEquivalentModifierMask = 0;
  [modal addSubview:connectButton];
  self.apiKeyConnectButton = connectButton;
  [self updateHarnessConnectionBusy:NO error:@""];

  if (animated) {
    [NSAnimationContext
      runAnimationGroup:^(NSAnimationContext* context) {
        context.duration = RadiusInteractionDuration;
        context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
        overlay.animator.alphaValue = 1.0;
        modal.animator.alphaValue = 1.0;
      }
      completionHandler:nil];
  }

  dispatch_async(dispatch_get_main_queue(), ^{
    [self.apiKeyField.window makeFirstResponder:self.apiKeyField];
    [self.apiKeyField selectText:self];
  });
}

- (void)hideApiKeyModalAnimated:(BOOL)animated {
  ModalScrimView* overlay = self.apiKeyOverlay;
  if (!overlay) return;
  [self.harnessHelpPopover close];
  self.harnessHelpPopover = nil;

  void (^removeOverlay)(void) = ^{
    [overlay removeFromSuperview];
    if (self.apiKeyOverlay == overlay) {
      self.apiKeyOverlay = nil;
      self.apiKeyModal = nil;
      self.apiKeyField = nil;
      self.apiKeyErrorLabel = nil;
      self.accountLoginButton = nil;
      self.accountLoginButtonDefaultTitle = @"";
      self.accountApiKeyButton = nil;
      self.agentAccountLoginBusy = NO;
      self.harnessConnectionBusy = NO;
      self.apiKeyCancelButton = nil;
      self.apiKeyConnectButton = nil;
    }
  };

  if (!animated || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    removeOverlay();
    return;
  }

  [NSAnimationContext
    runAnimationGroup:^(NSAnimationContext* context) {
      context.duration = RadiusInteractionDuration;
      context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
      overlay.animator.alphaValue = 0.0;
    }
    completionHandler:removeOverlay];
}

- (void)cancelApiKeyModal:(id)sender {
  (void)sender;
  if (self.harnessConnectionBusy && !self.agentAccountLoginBusy) return;
  EmitNuxAnalyticsInteraction(@"harness_connect_modal_cancelled", @{
    @"harnessId" : self.pendingHarnessId ?: @"",
  });
  if (self.agentAccountLoginBusy) {
    [self setAgentAccountLoginBusy:NO];
    if (self.pendingHarnessId.length > 0 && self.selectedAccountSetupLaneId.length > 0) {
      EmitNuxActionPayload(@{
        @"type" : @"cancel-harness-connect",
        @"harnessId" : self.pendingHarnessId,
        @"setupLaneId" : self.selectedAccountSetupLaneId,
      });
    }
  }
  [self hideApiKeyModalAnimated:YES];
  self.pendingHarnessId = @"";
}

- (void)submitApiKeyModal:(id)sender {
  (void)sender;
  NSString* harnessId = self.pendingHarnessId ?: @"";
  NSString* setupLaneId = self.selectedApiKeySetupLaneId ?: @"";
  NSString* apiKey = [self.apiKeyField.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] ?: @"";
  if (harnessId.length == 0 || setupLaneId.length == 0 || self.harnessConnectionBusy) return;
  EmitNuxAnalyticsInteraction(@"harness_connect_submit_selected", @{
    @"harnessId" : harnessId,
    @"setupLaneId" : setupLaneId,
  });
  if (apiKey.length == 0) {
    [self updateHarnessConnectionBusy:NO error:@"Paste an API key to continue."];
    return;
  }

  self.agentAccountLoginBusy = NO;
  [self updateHarnessConnectionBusy:YES error:@""];
  EmitNuxActionPayload(@{
    @"type" : @"connect-harness",
    @"harnessId" : harnessId,
    @"setupLaneId" : setupLaneId,
    @"apiKey" : apiKey,
  });
}

@end
