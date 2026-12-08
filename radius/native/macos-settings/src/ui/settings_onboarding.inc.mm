// Onboarding composes the same native page, groups and controls as Settings.
// Shared native onboarding layout and controls.
// Shared, input-independent page transition. Keep the final model sharp and
// clear the filter after its animation; never defer navigation or focus.
static void RadiusOnboardingBlur(NSView* view, BOOL incoming) {
  // Blur words only. Filtering an entire native browser/WebKit hierarchy
  // forces a large offscreen surface and makes unchanged chrome pulse.
  if(view&&![view isKindOfClass:NSTextField.class]){
    for(NSView* child in view.subviews)
      if([child isKindOfClass:NSTextField.class]||[child.identifier isEqual:@"settings-onboarding-page"])RadiusOnboardingBlur(child,incoming);
    return;
  }
  if(!view || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion ||
      NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency)return;
  view.wantsLayer=YES;
  CIFilter* blur=[CIFilter filterWithName:@"CIGaussianBlur"];
  if(!blur)return;
  blur.name=@"nuxPageBlur";[blur setValue:@0 forKey:kCIInputRadiusKey];
  view.layer.filters=@[blur];
  CABasicAnimation* animation=[CABasicAnimation animationWithKeyPath:@"filters.nuxPageBlur.inputRadius"];
  animation.fromValue=incoming?@2:@0;animation.toValue=incoming?@0:@2;
  animation.duration=RadiusNuxWordsDuration;
  animation.timingFunction=[CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
  CALayer* layer=view.layer;
  [CATransaction begin];
  [CATransaction setCompletionBlock:^{if(![layer animationForKey:@"nux-page-blur"])layer.filters=nil;}];
  [layer addAnimation:animation forKey:@"nux-page-blur"];
  [CATransaction commit];
}

static void RadiusOnboardingReplaceWords(NSTextField* label, NSString* text) {
  if([label.stringValue isEqual:text])return;
  BOOL animate=label.window.visible&&!NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  label.wantsLayer=YES;
  label.stringValue=text;
  if(animate){
    CATransition* fade=[CATransition animation];fade.type=kCATransitionFade;
    fade.duration=RadiusNuxWordsDuration;fade.timingFunction=RadiusNuxNarrativeTiming();
    [label.layer addAnimation:fade forKey:@"nux-words"];
    RadiusOnboardingBlur(label,YES);
  }
}

static NSColor* RadiusOnboardingScrimColor(void) {
  return [NSColor.blackColor colorWithAlphaComponent:0.30];
}

// Inline artwork shares the heading's baseline, centering and accessibility
// name. Reuse the attributed value between beats; never flash a plain heading.
static void RadiusOnboardingTitleWithLogo(NSTextField* label,NSString* title,NSString* word,NSImage* logo) {
  NSMutableParagraphStyle* paragraph=[NSMutableParagraphStyle new];paragraph.alignment=label.alignment;
  NSDictionary* attributes=@{NSFontAttributeName:label.font,NSForegroundColorAttributeName:label.textColor,
    NSParagraphStyleAttributeName:paragraph};
  NSMutableAttributedString* value=[[NSMutableAttributedString alloc]initWithString:title attributes:attributes];
  NSRange wordRange=[title rangeOfString:word];
  if(logo&&wordRange.location!=NSNotFound){
    NSTextAttachment* attachment=[NSTextAttachment new];attachment.image=logo;
    CGFloat height=label.font.pointSize;
    attachment.bounds=NSMakeRect(0,-3,height*logo.size.width/MAX(1,logo.size.height),height);
    NSMutableAttributedString* icon=[[NSMutableAttributedString alloc]initWithAttributedString:[NSAttributedString attributedStringWithAttachment:attachment]];
    [icon appendAttributedString:[[NSAttributedString alloc]initWithString:@" " attributes:attributes]];
    [value insertAttributedString:icon atIndex:wordRange.location];
  }
  if(![label.attributedStringValue isEqualToAttributedString:value])label.attributedStringValue=value;
  label.accessibilityLabel=title;
}

// Explicit development opt-in; hiding the page never enables credential import.
static BOOL RadiusNuxApplePasswordsEnabled(void) {
  const char* value=getenv("RADIUS_NUX_APPLE_PASSWORDS");
  return value && strcmp(value,"1")==0;
}

static NSTextField* RadiusOnboardingLabel(NSString* text, NSRect frame, BOOL heading) {
  NSTextField* label = [NSTextField wrappingLabelWithString:text ?: @""];
  label.frame = frame;
  label.font = [NSFont systemFontOfSize:heading ? 24 : 13 weight:heading ? NSFontWeightSemibold : NSFontWeightRegular];
  label.textColor = heading ? NSColor.labelColor : NSColor.secondaryLabelColor;
  label.selectable = YES;
  return label;
}

static RadiusSettingsActionButton* RadiusOnboardingAction(NSString* title, id target, SEL action, BOOL prominent) {
  RadiusSettingsActionButton* button = [RadiusSettingsActionButton buttonWithTitle:title ?: @"" target:target action:action];
  button.prominent = prominent;
  button.onboardingStyle = YES;
  button.showsReturnKeyBadge = prominent;
  button.animateTitleChanges = YES;
  button.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
  button.accessibilityLabel = title;
  if (prominent) button.keyEquivalent = @"\r";
  [button sizeToFit];
  return button;
}

@interface RadiusSettingsOnboardingProgress : NSView
@property(nonatomic) NSUInteger step;
@property(nonatomic) NSUInteger total;
@end
@implementation RadiusSettingsOnboardingProgress
- (void)drawRect:(NSRect)dirtyRect {
  NSUInteger total = MIN(MAX(self.total, 1), 12);
  CGFloat gap = 5, width = MIN(13, MAX(3, (NSWidth(self.bounds) - (total - 1) * gap) / total));
  CGFloat start = floor((NSWidth(self.bounds) - total*width - (total-1)*gap)/2);
  for (NSUInteger i = 0; i < total; i++) {
    [(i <= self.step ? NSColor.labelColor : NSColor.quaternaryLabelColor) setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(start + i * (width + gap), floor(NSMidY(self.bounds)) - 2, width, 4) xRadius:2 yRadius:2] fill];
  }
}
- (void)viewDidChangeEffectiveAppearance { [super viewDidChangeEffectiveAppearance]; self.needsDisplay = YES; }
@end

enum class RadiusNuxGlassCurve { smooth,
  linear,
  easeOut };

struct RadiusNuxGlassTransition {
  NSTimeInterval fadeIn = 0.60;
  NSTimeInterval hold = 2.7;
  NSTimeInterval fadeOut = RadiusNuxNarrativeDuration;
  RadiusNuxGlassCurve curve = RadiusNuxGlassCurve::smooth;

  NSTimeInterval duration(BOOL reduced) const { return reduced ? hold : fadeIn + hold + fadeOut; }

  CGFloat eased(CGFloat fraction) const {
    if (curve == RadiusNuxGlassCurve::linear) return fraction;
    if (curve == RadiusNuxGlassCurve::easeOut) {
      CGFloat remaining = 1 - fraction;
      return 1 - remaining * remaining * remaining;
    }
    return fraction * fraction * (3 - 2 * fraction);
  }

  CGFloat opacity(NSTimeInterval time, BOOL reduced) const {
    if (time < 0 || time >= duration(reduced)) return 0;
    if (reduced) return 1;
    if (time < fadeIn) return eased(time / fadeIn);
    if (time < fadeIn + hold) return 1;
    return 1 - eased((time - fadeIn - hold) / fadeOut);
  }
};
static constexpr RadiusNuxGlassTransition RadiusNuxDefaultGlassTransition{};

@protocol RadiusNuxTutorialGlass
- (void)setTitleText:(NSString*)title subtitleText:(NSString*)subtitle
       shortcutRange:(NSRange)range
       shortcutImage:(NSImage*)image
  accessibilityTitle:(NSString*)accessibilityTitle;
- (void)setShortcutImage:(NSImage*)image;
- (void)setLessonArtwork:(NSString*)lesson;
- (void)setTutorialHeadingFont:(NSFont*)heading subtitleFont:(NSFont*)subtitle;
@end

@protocol RadiusNuxTutorialPalette
- (CGFloat)terminalCueTopInView:(NSView*)view;
@end

@interface RadiusSettingsOnboardingPage : RadiusSettingsPageView
@property(nonatomic, strong) FlippedView* body;
@property(nonatomic, strong) FlippedView* footer;
@property(nonatomic, strong) NSTextField* titleLabel;
@property(nonatomic, strong) NSTextField* subtitleLabel;
@property(nonatomic, strong) NSTextField* brandLabel;
@property(nonatomic, strong) NSImageView* brandMark;
@property(nonatomic, strong) NSScrollView* bodyScroll;
@property(nonatomic, strong) RadiusSettingsOnboardingProgress* progress;
@property(nonatomic, strong) NSButton* primaryButton;
@property(nonatomic, strong) NSButton* secondaryButton;
@property(nonatomic, strong) NSButton* tutorialSpeedButton;
@property(nonatomic, strong) RadiusSettingsActionButton* tutorialSkipButton;
@property(nonatomic) CGFloat documentHeight;
@property(nonatomic) BOOL browserFocusedLayout;
@property(nonatomic,strong) RadiusNuxKeycapStrip* tutorialKeys;
@property(nonatomic, strong) RadiusNuxKeycapCaption* tutorialKeycapCaption;
@property(nonatomic, weak) NSView<RadiusNuxTutorialPalette>* tutorialPalette;
- (void)layoutTutorialKeycaps;
@property(nonatomic, copy) NSArray<NSString*>* tutorialHeadingKeys;
@property(nonatomic,strong) NSView* browserPreview;
@property(nonatomic, strong) NSView<RadiusNuxTutorialGlass>* tutorialGlass;
- (instancetype)initWithFrame:(NSRect)frame title:(NSString*)title subtitle:(NSString*)subtitle step:(NSUInteger)step total:(NSUInteger)total;
- (void)setDocumentHeight:(CGFloat)height;
- (void)placePrimaryButton:(NSButton*)primary secondaryButton:(NSButton*)secondary;
@end

@implementation RadiusSettingsOnboardingPage
- (instancetype)initWithFrame:(NSRect)frame title:(NSString*)title subtitle:(NSString*)subtitle step:(NSUInteger)step total:(NSUInteger)total {
  self = [super initWithFrame:frame]; if (!self) return nil;
  self.identifier = @"settings-onboarding-page";
  self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  self.brandLabel = RadiusOnboardingLabel(@"Radius", NSZeroRect, NO);
  self.brandLabel.selectable=NO;
  self.brandLabel.font = [NSFont systemFontOfSize:14 weight:NSFontWeightSemibold];
  self.brandLabel.textColor = NSColor.labelColor;
  self.brandLabel.alignment = NSTextAlignmentCenter;
  self.titleLabel = RadiusOnboardingLabel(title, NSZeroRect, YES);
  self.titleLabel.selectable=NO;
  self.titleLabel.alignment = NSTextAlignmentCenter;
  self.subtitleLabel = RadiusOnboardingLabel(subtitle, NSZeroRect, NO);
  self.subtitleLabel.selectable=NO;
  self.subtitleLabel.alignment = NSTextAlignmentCenter;
  [self addSubview:self.brandLabel]; [self addSubview:self.titleLabel]; [self addSubview:self.subtitleLabel];
  self.bodyScroll = [[NSScrollView alloc] initWithFrame:NSZeroRect];
  self.bodyScroll.drawsBackground = NO; self.bodyScroll.hasVerticalScroller = YES;
  self.bodyScroll.autohidesScrollers = YES; self.bodyScroll.hasHorizontalScroller = NO;
  self.body = [[FlippedView alloc] initWithFrame:NSZeroRect];
  self.bodyScroll.documentView = self.body; [self addSubview:self.bodyScroll];
  self.footer = [[FlippedView alloc] initWithFrame:NSZeroRect]; [self addSubview:self.footer];
  self.progress = [[RadiusSettingsOnboardingProgress alloc] initWithFrame:NSZeroRect];
  if(total==8) {
    // The default-browser choice now finishes setup; there is no stamp page.
    total=7;
    if(!RadiusNuxApplePasswordsEnabled()) { total--; if(step>5)step--; }
    step=MIN(step,total-1);
  }
  self.progress.step = step; self.progress.total = total;
  self.progress.accessibilityElement = YES; self.progress.accessibilityRole = NSAccessibilityProgressIndicatorRole;
  self.progress.accessibilityLabel = [NSString stringWithFormat:@"Setup step %lu of %lu", (unsigned long)MIN(step + 1,total), (unsigned long)total];
  [self.footer addSubview:self.progress];
  [self layout]; return self;
}
- (void)setDocumentHeight:(CGFloat)height { _documentHeight = MAX(0,height); [self layout]; }
- (void)setBrowserFocusedLayout:(BOOL)value {
  _browserFocusedLayout=value;
  self.titleLabel.font=[NSFont systemFontOfSize:value?20:24 weight:NSFontWeightSemibold];
  [self layout];
}
- (void)placePrimaryButton:(NSButton*)primary secondaryButton:(NSButton*)secondary {
  if (self.primaryButton != primary) [self.primaryButton removeFromSuperview];
  if (self.secondaryButton != secondary) [self.secondaryButton removeFromSuperview];
  self.primaryButton = primary; self.secondaryButton = secondary;
  if (primary) [self.footer addSubview:primary]; if (secondary) [self.footer addSubview:secondary];
  [self layout];
}
- (void)layoutTutorialKeycaps {
  if (!self.tutorialKeys || !self.browserPreview) return;
  NSRect browser = [self.browserPreview convertRect:self.browserPreview.bounds toView:self];
  CGFloat cueWidth = MIN(600, MAX(0, NSWidth(browser) - 32));
  CGFloat keyTop = NSMidY(browser) - 26;
  if (!self.tutorialKeycapCaption.hidden && self.tutorialPalette)
    keyTop = [self.tutorialPalette terminalCueTopInView:self] + 27;
  self.tutorialKeys.frame = NSMakeRect(NSMidX(browser) - cueWidth / 2, keyTop, cueWidth, 72);
  self.tutorialKeycapCaption.frame = NSMakeRect(NSMinX(self.tutorialKeys.frame), keyTop - 27, cueWidth, 24);
}

- (void)layout {
  [super layout]; CGFloat width = NSWidth(self.bounds), height = NSHeight(self.bounds);
  self.brandLabel.frame = NSMakeRect(60,20,MAX(0,width-120),22);
  self.titleLabel.frame = NSMakeRect(30,66,MAX(0,width-60),36);
  self.subtitleLabel.frame = NSMakeRect(MAX(24,(width-800)/2),112,MIN(800,MAX(0,width-48)),40);
  self.bodyScroll.frame = NSMakeRect(0,160,width,MAX(0,height-232));
  if(self.browserFocusedLayout){
    self.brandLabel.frame=NSMakeRect(60,12,MAX(0,width-120),20);
    self.titleLabel.frame=NSMakeRect(30,40,MAX(0,width-60),28);
    self.subtitleLabel.frame=NSMakeRect(MAX(24,(width-800)/2),76,MIN(800,MAX(0,width-48)),24);
    self.bodyScroll.frame=NSMakeRect(0,108,width,MAX(0,height-180));
    if(self.tutorialKeys){
      // Shortcut cues overlay the browser; no separate strip below it.
      [self.titleLabel setFrameOrigin:NSMakePoint(NSMinX(self.titleLabel.frame),16)];
      [self.subtitleLabel setFrameOrigin:NSMakePoint(NSMinX(self.subtitleLabel.frame),48)];
      self.bodyScroll.frame=NSMakeRect(0,76,width,MAX(0,height-140));
    }
    if (self.tutorialGlass) self.bodyScroll.frame = NSMakeRect(0, 20, width, MAX(0, height - 40));
  }
  if (self.brandMark) {
    NSRect row = self.brandLabel.frame;
    const CGFloat markWidth = 18, gap = 8;
    NSSize imageSize = self.brandMark.image.size;
    CGFloat markHeight = markWidth * imageSize.height / MAX(1, imageSize.width);
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)self.brandLabel.attributedStringValue);
    CGRect ink = CTLineGetImageBounds(line, nullptr);
    CGFloat advance = CTLineGetTypographicBounds(line, nullptr, nullptr, nullptr);
    CFRelease(line);
    // Center the drawn mark and lettering, excluding the label cell's padding.
    CGFloat labelWidth = ceil(advance) + 10;
    CGFloat inkOffset = (labelWidth - advance) / 2 + NSMinX(ink);
    CGFloat leading = (width - markWidth - gap - NSWidth(ink)) / 2;
    self.brandLabel.frame = NSMakeRect(leading + markWidth + gap - inkOffset, NSMinY(row), labelWidth, NSHeight(row));
    CGFloat baseline = NSMinY(row) + self.brandLabel.firstBaselineOffsetFromTop;
    CGFloat markTop = baseline - NSMidY(ink) - markHeight / 2;
    self.brandMark.frame = NSMakeRect(leading, markTop, markWidth, markHeight);
  }
  CGFloat bodyHeight=self.browserFocusedLayout?self.bodyScroll.contentSize.height:MAX(self.documentHeight,self.bodyScroll.contentSize.height);
  self.body.frame = NSMakeRect(0,0,self.bodyScroll.contentSize.width>0?self.bodyScroll.contentSize.width:width,bodyHeight);
  if(self.browserFocusedLayout && self.browserPreview) {
    CGFloat previewWidth=MIN(960,NSWidth(self.body.bounds)*0.84);
    // The proportional width can be fractional. Keep its matching origin
    // fractional too; flooring only the origin makes the side margins unequal.
    self.browserPreview.frame=NSMakeRect((NSWidth(self.body.bounds)-previewWidth)/2,8,
      previewWidth,MAX(0,bodyHeight-16));
    [self layoutTutorialKeycaps];
  }
  self.tutorialGlass.frame = self.bounds;
  if (self.tutorialSkipButton) {
    const CGFloat heightOfButton = 36;
    CGFloat buttonWidth = [self.tutorialSkipButton preferredActionWidth] + 8;
    self.tutorialSkipButton.frame = NSMakeRect(MAX(0, width - RadiusSettingsPageInset - buttonWidth),
      MAX(0, height - RadiusSettingsPageInset - heightOfButton), buttonWidth, heightOfButton);
    RadiusSettingsUpdateControlBackdrop(self.tutorialSkipButton, heightOfButton / 2);
  }
  self.footer.frame = self.tutorialGlass ? NSMakeRect(0, height, width, 0) : NSMakeRect(0, MAX(0, height - 64), width, 64);
  CGFloat progressWidth = MIN(150, MAX(0, width-152));
  self.progress.frame = NSMakeRect((width-progressWidth)/2,18,progressWidth,28);
  // Reserve the center for progress, independent of the current CTA labels.
  // Back belongs to the leading edge; all forward actions fit the trailing band.
  CGFloat x = width - RadiusSettingsPageInset;
  CGFloat available = MAX(0, x - NSMaxX(self.progress.frame) - RadiusSettingsPageInset);
  NSMutableArray<NSButton*>* buttons = [NSMutableArray array];
  if (self.primaryButton && !self.primaryButton.hidden) [buttons addObject:self.primaryButton];
  if (self.secondaryButton && !self.secondaryButton.hidden) [buttons addObject:self.secondaryButton];
  if (self.tutorialSpeedButton && !self.tutorialSpeedButton.hidden) [buttons addObject:self.tutorialSpeedButton];
  CGFloat gap = buttons.count > 1 ? RadiusSettingsStackGap : 0;
  CGFloat totalGap = gap * (buttons.count > 0 ? buttons.count-1 : 0);
  CGFloat minimum = MIN(self.tutorialSpeedButton?60:92, MAX(0, (available-totalGap)/MAX((NSUInteger)1,buttons.count)));
  CGFloat desiredTotal = 0;
  CGFloat minimumTotal = 0;
  NSMutableArray<NSNumber*>* desiredWidths = [NSMutableArray array];
  NSMutableArray<NSNumber*>* minimumWidths = [NSMutableArray array];
  for (NSButton* button in buttons) {
    CGFloat desired = [button isKindOfClass:RadiusSettingsActionButton.class] ? [(RadiusSettingsActionButton*)button preferredActionWidth] :
      ceil([button.title sizeWithAttributes:@{NSFontAttributeName:button.font ?: [NSFont systemFontOfSize:13]}].width)+32;
    // Secondary labels use the shared control padding, not the primary CTA's minimum width.
    CGFloat buttonMinimum = button == self.secondaryButton ? MIN(minimum,desired) : minimum;
    [minimumWidths addObject:@(buttonMinimum)]; minimumTotal += buttonMinimum;
    desired = MAX(buttonMinimum,desired); [desiredWidths addObject:@(desired)]; desiredTotal += desired;
  }
  CGFloat flexible = MAX(0, desiredTotal - minimumTotal);
  CGFloat room = MAX(0, available-totalGap-minimumTotal);
  for (NSUInteger i = 0; i < buttons.count; i++) {
    NSButton* button = buttons[i]; CGFloat desired = desiredWidths[i].doubleValue;
    CGFloat buttonMinimum = minimumWidths[i].doubleValue;
    CGFloat w = desiredTotal+totalGap <= available ? desired : floor(buttonMinimum+(flexible > 0 ? (desired-buttonMinimum)*room/flexible : 0));
    button.frame = NSMakeRect(x-w,14,w,36); button.cell.lineBreakMode = NSLineBreakByTruncatingTail; x -= w + gap;
  }
}
@end

static NSRect RadiusOnboardingCenteredBodyFrame(RadiusSettingsOnboardingPage* page, CGFloat width, CGFloat height) {
  CGFloat available = NSWidth(page.body.bounds);
  width = MIN(width,MAX(0,available-2*RadiusSettingsPageInset));
  return NSMakeRect(floor((available-width)/2), MAX(8,floor((NSHeight(page.bodyScroll.contentView.bounds)-height)/2)), width, height);
}
