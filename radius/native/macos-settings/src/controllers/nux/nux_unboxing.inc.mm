typedef NS_ENUM(NSInteger, RadiusNuxUnboxingReveal) {
  RadiusNuxUnboxingRevealFocus,
  RadiusNuxUnboxingRevealCurtain,
  RadiusNuxUnboxingRevealIris,
};

struct RadiusNuxOutputVolume {
  uint32_t device = 0;
  float level = 0;
};

static RadiusNuxOutputVolume RadiusNuxReadOutputVolume(void) {
  RadiusNuxOutputVolume volume;
  if (RadiusNuxPreviewOutputVolume) volume.device = RadiusNuxPreviewOutputVolume(&volume.level);
  return volume;
}

static CGFloat RadiusNuxUnboxingUnit(CGFloat value) {
  return MIN(1, MAX(0, value));
}

static NSArray<NSString*>* RadiusNuxUnboxingLines(void) {
  return @[
    @"Welcome to Radius",
    @"the super app for work",
    @"All of your work, finally in one place",
  ];
}

// Shared by startup and Unboxing Studio. The live tutorial owns its own view tree;
// this cover only renders a frozen copy of its opening frame and the welcome copy.
static const CGFloat RadiusNuxUnboxingDefaultBlur = 28.0;
static const NSTimeInterval RadiusNuxUnboxingOpeningBlurDuration = 0.55;
static const NSTimeInterval RadiusNuxUnboxingRevealDuration = 0.8;

static NSTimeInterval RadiusNuxUnboxingRevealStart(void) {
  return RadiusNuxUnboxingLines().count * RadiusNuxIntroBeatDuration;
}

static NSTimeInterval RadiusNuxUnboxingHeadlineEnd(void) {
  return RadiusNuxUnboxingRevealStart() - RadiusInteractionDuration;
}

static CGFloat RadiusNuxUnboxingRevealProgress(NSTimeInterval time, NSTimeInterval duration) {
  CGFloat linear = RadiusNuxUnboxingUnit((time - RadiusNuxUnboxingRevealStart()) / duration);
  return linear * linear * (3 - 2 * linear);
}

@interface RadiusNuxUnboxingView : FlippedView
@property(nonatomic, readonly) NSTextField* headline;
@property(nonatomic, readonly) CALayer* frost;
@property(nonatomic, readonly) id tutorialFrostContents;
@property(nonatomic, readonly) BOOL reduceMotion;
@property(nonatomic) RadiusNuxUnboxingReveal reveal;
@property(nonatomic) CGFloat blurRadius;
- (instancetype)initWithFrame:(NSRect)frame;
- (BOOL)captureOpeningFrame:(NSView*)stage;
- (void)applyTime:(NSTimeInterval)time duration:(NSTimeInterval)duration playing:(BOOL)playing;
- (void)prepareTakeoverForTarget:(NSRect)target;
- (void)applyTakeoverFade:(CGFloat)surroundingsFade;
- (void)applyOpeningBlurAtTime:(NSTimeInterval)time;
@end

@interface RadiusNuxUnboxingView ()
@property(nonatomic, readwrite) NSTextField* headline;
@property(nonatomic, readwrite) CALayer* frost;
@property(nonatomic, strong) CAGradientLayer* revealMask;
@property(nonatomic, strong) CALayer* openingBlurBlend;
@property(nonatomic, copy) NSArray* openingBlurFrames;
@property(nonatomic, strong) id finalTakeoverImage;
@property(nonatomic, readwrite) id tutorialFrostContents;
@property(nonatomic) NSRect takeoverTarget;
@property(nonatomic, strong) CIContext* imageContext;
@property(nonatomic, strong) CIImage* openingFrame;
@property(nonatomic) CGFloat backingScale;
@property(nonatomic) NSTimeInterval time;
@property(nonatomic) NSInteger visibleLine;
@end

@implementation RadiusNuxUnboxingView
- (instancetype)initWithFrame:(NSRect)frame {
  if (!(self = [super initWithFrame:frame])) return nil;
  self.identifier = @"nux-unboxing";
  self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  self.wantsLayer = YES;
  self.layer.masksToBounds = YES;
  self.frost = [CALayer layer];
  self.frost.contentsGravity = kCAGravityResizeAspectFill;
  [self.layer addSublayer:self.frost];

  self.headline = RadiusOnboardingLabel(@"", NSZeroRect, NO);
  self.headline.identifier = @"nux-unboxing-headline";
  self.headline.selectable = NO;
  self.headline.alignment = NSTextAlignmentCenter;
  self.headline.layerUsesCoreImageFilters = YES;
  [self addSubview:self.headline];

  _blurRadius = RadiusNuxUnboxingDefaultBlur;
  self.visibleLine = -1;
  return self;
}

- (void)layout {
  [super layout];
  NSRect bounds = self.bounds;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.frost.frame = bounds;
  self.openingBlurBlend.frame = bounds;
  self.headline.frame = NSMakeRect(32, NSMidY(bounds) - 38, MAX(0, NSWidth(bounds) - 64), 76);
  [CATransaction commit];
}

- (BOOL)reduceMotion {
  return NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
}

- (BOOL)captureOpeningFrame:(NSView*)stage {
  if (NSIsEmptyRect(stage.bounds)) return NO;
  [stage layoutSubtreeIfNeeded];
  NSBitmapImageRep* snapshot = [stage bitmapImageRepForCachingDisplayInRect:stage.bounds];
  if (!snapshot) return NO;
  [stage cacheDisplayInRect:stage.bounds toBitmapImageRep:snapshot];
  if (!snapshot.CGImage) return NO;
  self.openingFrame = [CIImage imageWithCGImage:snapshot.CGImage];
  self.backingScale = snapshot.pixelsWide / NSWidth(stage.bounds);
  self.frost.contentsScale = self.backingScale;
  if (!self.imageContext) self.imageContext = [CIContext context];
  [stage.effectiveAppearance performAsCurrentDrawingAppearance:^{ [self refreshFrost]; }];
  return self.frost.contents != nil;
}

- (void)applyTime:(NSTimeInterval)time duration:(NSTimeInterval)duration playing:(BOOL)playing {
  self.time = time;
  self.hidden = time >= RadiusNuxUnboxingRevealStart() + duration;
  if (self.hidden) return;
  CGFloat progress = RadiusNuxUnboxingRevealProgress(time, duration);
  [self layoutSubtreeIfNeeded];
  [self updateFrost:progress];

  NSArray<NSString*>* lines = RadiusNuxUnboxingLines();
  NSInteger line = MIN(lines.count - 1, (NSUInteger)(time / RadiusNuxIntroBeatDuration));
  if (line != self.visibleLine) {
    self.headline.attributedStringValue = RadiusNuxLandingHeadline(lines[line], nil, 38, NSColor.labelColor);
    self.visibleLine = line;
  }
  BOOL finalLine = line == lines.count - 1;
  NSTimeInterval fadeDuration = self.reduceMotion ? RadiusInteractionDuration : RadiusNuxIntroPixelateOutDuration;
  CGFloat opacity = finalLine ? RadiusNuxUnboxingUnit((RadiusNuxUnboxingHeadlineEnd() - time) / fadeDuration) : 1;
  self.headline.hidden = opacity == 0;
  [self updateHeadlineGlitchForLine:line opacity:opacity playing:playing];
}

- (void)prepareTakeoverForTarget:(NSRect)target {
  self.takeoverTarget = target;
  self.frost.contentsGravity = kCAGravityResize;
  self.openingBlurBlend = [CALayer layer];
  self.openingBlurBlend.contentsGravity = kCAGravityResize;
  self.openingBlurBlend.opacity = 0;
  [self.layer insertSublayer:self.openingBlurBlend above:self.frost];
}

- (void)applyTakeoverFade:(CGFloat)surroundingsFade {
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.frost.opacity = 1 - surroundingsFade;
  [CATransaction commit];
}

- (void)applyOpeningBlurAtTime:(NSTimeInterval)time {
  if (!self.openingBlurFrames) return;
  NSTimeInterval duration = self.reduceMotion ? RadiusInteractionDuration : RadiusNuxUnboxingOpeningBlurDuration;
  CGFloat fraction = RadiusNuxUnboxingUnit(time / duration);
  CGFloat eased = fraction * fraction * (3 - 2 * fraction);
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.alphaValue = eased;
  if (fraction >= 1) {
    self.frost.contents = self.finalTakeoverImage;
    self.openingBlurBlend.contents = nil;
    self.openingBlurBlend.opacity = 0;
    self.openingBlurFrames = nil;
  } else if (self.openingBlurFrames.count > 1) {
    CGFloat position = eased * (self.openingBlurFrames.count - 1);
    NSUInteger lower = MIN((NSUInteger)position, self.openingBlurFrames.count - 2);
    self.frost.contents = self.openingBlurFrames[lower];
    self.openingBlurBlend.contents = self.openingBlurFrames[lower + 1];
    self.openingBlurBlend.opacity = position - lower;
  }
  [CATransaction commit];
}

- (void)setBlurRadius:(CGFloat)radius {
  _blurRadius = radius;
  [self refreshFrost];
}

- (void)refreshFrost {
  if (!self.openingFrame) return;
  CGFloat amount = self.reduceMotion ? 0 : self.blurRadius;
  NSColor* base = [NSColor.controlBackgroundColor colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
  CIImage* backgroundImage = [CIImage imageWithColor:[[CIColor alloc] initWithColor:base]];
  CIImage* image = [[self.openingFrame imageByCompositingOverImage:backgroundImage]
    imageByCroppingToRect:self.openingFrame.extent];
  NSRect imageRect = self.openingFrame.extent;
  if (!NSIsEmptyRect(self.takeoverTarget)) {
    [self prepareOpeningBlurFramesForImage:image amount:amount];
    return;
  }

  if (amount > 0) image = [[image imageByClampingToExtent] imageByApplyingGaussianBlurWithSigma:amount * self.backingScale];
  NSColor* background = [NSColor.windowBackgroundColor colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
  CIColor* color = [[CIColor alloc] initWithRed:background.redComponent
                                          green:background.greenComponent
                                           blue:background.blueComponent
                                          alpha:0.72];
  image = [[CIImage imageWithColor:color] imageByCompositingOverImage:image];
  CGImageRef result = [self.imageContext createCGImage:image fromRect:imageRect];
  if (result) self.frost.contents = CFBridgingRelease(result);
}

- (void)prepareOpeningBlurFramesForImage:(CIImage*)image amount:(CGFloat)amount {
  NSRect bounds = self.bounds;
  NSRect target = self.takeoverTarget;
  // Give the fullscreen image and the image in the real window the same
  // origin and scale. Extend the edge pixels to fill the rest of the display.
  NSRect output = NSMakeRect((NSMinX(bounds) - NSMinX(target)) * self.backingScale,
    (NSMaxY(target) - NSMaxY(bounds)) * self.backingScale,
    NSWidth(bounds) * self.backingScale,
    NSHeight(bounds) * self.backingScale);
  CIImage* extended = [image imageByClampingToExtent];
  NSArray<NSNumber*>* radii = amount > 0 ? @[ @0, @(amount * 0.4), @(amount) ] : @[ @0 ];
  NSMutableArray* frames = [NSMutableArray arrayWithCapacity:radii.count];
  for (NSNumber* radius in radii) {
    CIImage* frame = radius.doubleValue > 0
                       ? [extended imageByApplyingGaussianBlurWithSigma:radius.doubleValue * self.backingScale]
                       : extended;
    CGImageRef fullImage = [self.imageContext createCGImage:frame fromRect:output];
    if (!fullImage) return;
    [frames addObject:CFBridgingRelease(fullImage)];
    if (frames.count == radii.count) {
      CGImageRef tutorialImage = [self.imageContext createCGImage:frame fromRect:self.openingFrame.extent];
      if (!tutorialImage) return;
      self.tutorialFrostContents = CFBridgingRelease(tutorialImage);
    }
  }
  self.openingBlurFrames = frames;
  self.openingBlurBlend.contentsScale = self.backingScale;
  self.finalTakeoverImage = frames.lastObject;
  self.frost.contents = self.finalTakeoverImage;
}

- (void)updateFrost:(CGFloat)progress {
  RadiusNuxUnboxingReveal style = self.reduceMotion ? RadiusNuxUnboxingRevealFocus : self.reveal;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  if (progress <= 0 || style == RadiusNuxUnboxingRevealFocus) {
    self.frost.mask = nil;
    self.frost.opacity = 1 - progress;
  } else {
    if (!self.revealMask) {
      self.revealMask = [CAGradientLayer layer];
      self.revealMask.colors = @[ (id)NSColor.clearColor.CGColor, (id)NSColor.whiteColor.CGColor ];
    }
    CGFloat width = NSWidth(self.frost.bounds);
    CGFloat height = NSHeight(self.frost.bounds);
    self.revealMask.frame = self.frost.bounds;
    self.revealMask.locations = @[ @0, @1 ];
    if (style == RadiusNuxUnboxingRevealCurtain) {
      CGFloat edge = (width + 64) * progress - 32;
      self.revealMask.type = kCAGradientLayerAxial;
      self.revealMask.startPoint = CGPointMake((edge - 32) / width, 0.5);
      self.revealMask.endPoint = CGPointMake((edge + 32) / width, 0.5);
    } else {
      CGFloat radius = (hypot(width, height) / 2 + 32) * progress;
      self.revealMask.type = kCAGradientLayerRadial;
      self.revealMask.startPoint = CGPointMake(0.5, 0.5);
      self.revealMask.endPoint = CGPointMake(0.5 + radius / width, 0.5 + radius / height);
      self.revealMask.locations = @[ @(radius > 32 ? 1 - 32 / radius : 0), @1 ];
    }
    self.frost.mask = self.revealMask;
    self.frost.opacity = 1;
  }
  [CATransaction commit];
}

- (void)updateHeadlineGlitchForLine:(NSInteger)line opacity:(CGFloat)opacity playing:(BOOL)playing {
  CGFloat strength = 0;
  if (!self.reduceMotion && (self.time > 0 || playing)) {
    NSTimeInterval lineStart = line * RadiusNuxIntroBeatDuration;
    NSTimeInterval lineEnd = line == RadiusNuxUnboxingLines().count - 1
                               ? RadiusNuxUnboxingHeadlineEnd()
                               : lineStart + RadiusNuxIntroBeatDuration;
    CGFloat incoming = 1 - RadiusNuxUnboxingUnit((self.time - lineStart) / RadiusNuxIntroPixelateInDuration);
    CGFloat outgoing = 1 - RadiusNuxUnboxingUnit((lineEnd - self.time) / RadiusNuxIntroPixelateOutDuration);
    strength = MAX(incoming * incoming, outgoing * outgoing);
  }
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  if (strength > 0) {
    CGFloat scale = 1 + strength * (RadiusNuxIntroPixelatePeakScale - 1);
    if (self.headline.layer.filters.count) {
      [self.headline.layer setValue:@(scale) forKeyPath:RadiusNuxIntroPixelateScaleKeyPath];
    } else {
      RadiusNuxInstallIntroPixelateFilter(self.headline, scale);
    }
  } else if (self.headline.layer.filters.count) {
    RadiusNuxClearIntroPixelateFilter(self.headline);
  }
  self.headline.alphaValue = opacity * (1 - strength * (1 - RadiusNuxIntroPixelatePeakOpacity));
  [CATransaction commit];
}

@end
