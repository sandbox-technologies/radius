
static NSInteger const kBrowserImportNextResponse = 1001;
static NSInteger const kBrowserImportBackResponse = 1002;
static NSInteger const kBrowserImportArcSpacesResponse = 1003;
static NSInteger const kBrowserImportSafariArchiveResponse = 1004;
static NSInteger const kBrowserImportRediscoverResponse = 1005;
static NSInteger const kBrowserImportChromeAccessGrantedResponse = 1006;
static NSInteger const kBrowserImportSkipResponse = 1007;
static const void* kBrowserImportBrowserIdKey = &kBrowserImportBrowserIdKey;
static const void* kBrowserImportOverlayGenerationKey = &kBrowserImportOverlayGenerationKey;
static NSString* const kBrowserImportManualPasswordsChoiceId = @"__manual_passwords__";

static BOOL BrowserImportIsPlainReturnOrEnterKeyEvent(NSEvent* event) {
  if (!event || event.type != NSEventTypeKeyDown || event.isARepeat) return NO;
  NSEventModifierFlags disallowedModifiers = NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagShift;
  if ((event.modifierFlags & disallowedModifiers) != 0) return NO;
  NSString* characters = event.charactersIgnoringModifiers ?: event.characters ?: @"";
  return [characters isEqualToString:@"\r"] || [characters isEqualToString:@"\n"] || event.keyCode == 36 || event.keyCode == 76;
}

@interface BrowserImportDialogHelper : NSObject <NSWindowDelegate>
@property(nonatomic, assign) NSModalResponse modalResponse;
@property(nonatomic, assign) BOOL importPasswords;
@property(nonatomic, strong) NSMutableArray<NSString*>* selectedBrowserIds;
@property(nonatomic, strong) NSMutableSet<NSString*>* selectedBrowserIdSet;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSButton*>* browserCardButtons;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSView*>* browserSelectorRings;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSView*>* browserSelectorDots;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSNumber*>* browserProfileCounts;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSArray<NSDictionary*>*>* browserProfiles;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSArray<NSDictionary*>*>* browserImportItems;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSString*>* browserIconPaths;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSMutableSet<NSString*>*>* selectedProfileIdsByBrowser;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSString*>* browserNames;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSString*>* browserProfileUnits;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSButton*>* browserProfileButtons;
@property(nonatomic, strong) NSButton* nextButton;
@property(nonatomic, strong) FlippedView* sourceContent;
@property(nonatomic, strong) FlippedView* arcSpacesContent;
@property(nonatomic, strong) FlippedView* safariContent;
@property(nonatomic, strong) FlippedView* chromeAccessContent;
@property(nonatomic, assign) BOOL chromeAccessRequired;
@property(nonatomic, strong) NSButton* chromeAccessContinueButton;
@property(nonatomic, strong) NSTextField* chromeAccessErrorLabel;
@property(nonatomic, strong) NSOpenPanel* chromeAccessPanel;
@property(nonatomic, strong) NSOpenPanel* safariArchivePanel;
@property(nonatomic, strong) NSWindow* importPromptPanel;
@property(nonatomic, copy) NSString* importOwnerId;
@property(nonatomic) BOOL cancellationRequested;
@property(nonatomic, strong) NSMutableArray<NSWindow*>* importModalWindows;
- (NSModalResponse)runModalForImportWindow:(NSWindow*)window;
- (void)requestImportCancellation;
- (BOOL)importCancellationDrained;
@property(nonatomic, assign) NSUInteger importStepTransitionGeneration;
@property(nonatomic, strong) FlippedView* passwordContent;
@property(nonatomic, strong) FlippedView* importContent;
@property(nonatomic, strong) FlippedView* currentImportStepContent;
@property(nonatomic, strong) ImportFlowAnimationView* importFlowView;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSButton*>* arcSpaceCheckboxes;
@property(nonatomic, strong) FlippedView* arcSpacesList;
@property(nonatomic, strong) FlippedView* arcSpacesPreviewContainer;
@property(nonatomic, strong) NSButton* arcSpacesImportButton;
@property(nonatomic, assign) BOOL arcSpacesSelectionPrepared;
@property(nonatomic, strong) SafariArchiveDropZoneView* safariDropZone;
@property(nonatomic, copy) NSString* safariArchivePath;
@property(nonatomic, strong) FlippedView* profileSelectionOverlay;
@property(nonatomic, strong) FlippedView* profileSelectionModal;
@property(nonatomic, strong) NSTextField* profileSelectionTitle;
@property(nonatomic, strong) NSTextField* profileSelectionSubtitle;
@property(nonatomic, strong) NSView* profileSelectionList;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSButton*>* profileSelectionCheckboxes;
@property(nonatomic, copy) NSString* profileSelectionBrowserId;
@property(nonatomic, strong) FlippedView* overwriteConfirmationOverlay;
@property(nonatomic, assign) BOOL overwriteConfirmationAccepted;
@property(nonatomic, copy) NSString* targetAppName;
- (NSArray<NSDictionary*>*)arcProfiles;
- (void)installArcSpacesViewInView:(FlippedView*)parentView targetAppName:(NSString*)targetAppName;
- (void)showArcSpacesSelectionScreen;
- (void)installSafariImportViewInView:(FlippedView*)parentView
                            imagePath:(NSString*)imagePath
                        targetAppName:(NSString*)targetAppName;
- (void)showSafariImportScreen;
- (void)showImportProgressWithPasswords:(BOOL)includeSecrets
                          importItemIds:(NSArray<NSString*>*)importItemIds;
- (void)showImportStepView:(FlippedView*)targetView
                 direction:(CGFloat)direction
                  animated:(BOOL)animated;
- (void)showImportOverlay:(NSView*)overlay modal:(NSView*)modal animated:(BOOL)animated;
- (void)hideImportOverlay:(NSView*)overlay
                    modal:(NSView*)modal
                 animated:(BOOL)animated
               completion:(dispatch_block_t)completion;
- (BOOL)showOverwriteConfirmationWithProfileNames:(NSArray<NSString*>*)profileNames
                                          inPanel:(NSPanel*)panel
                                    targetAppName:(NSString*)targetAppName;
- (void)rediscover:(id)sender;
- (void)requestChromeAccess:(id)sender;
- (void)requestChromeAccessAtURL:(NSURL*)directoryURL;
- (void)installChromeAccessViewInView:(FlippedView*)parentView retry:(BOOL)retry;
- (void)skipChromeImport:(id)sender;
- (void)finishWithResponse:(NSModalResponse)response
                     panel:(NSWindow*)panel
                closePanel:(BOOL)closePanel
           importPasswords:(BOOL)importPasswords;
@end

@implementation BrowserImportDialogHelper

- (instancetype)init {
  self = [super init];
  if (!self) return nil;
  _modalResponse = NSModalResponseCancel;
  _importModalWindows = [NSMutableArray array];
  _importPasswords = NO;
  _selectedBrowserIds = [NSMutableArray array];
  _selectedBrowserIdSet = [NSMutableSet set];
  _browserCardButtons = [NSMutableDictionary dictionary];
  _browserSelectorRings = [NSMutableDictionary dictionary];
  _browserSelectorDots = [NSMutableDictionary dictionary];
  _browserProfileCounts = [NSMutableDictionary dictionary];
  _browserProfiles = [NSMutableDictionary dictionary];
  _browserImportItems = [NSMutableDictionary dictionary];
  _browserIconPaths = [NSMutableDictionary dictionary];
  _selectedProfileIdsByBrowser = [NSMutableDictionary dictionary];
  _browserNames = [NSMutableDictionary dictionary];
  _browserProfileUnits = [NSMutableDictionary dictionary];
  _browserProfileButtons = [NSMutableDictionary dictionary];
  _arcSpaceCheckboxes = [NSMutableDictionary dictionary];
  _profileSelectionCheckboxes = [NSMutableDictionary dictionary];
  return self;
}

// Track exact nested waits. A foreign/provider modal must never be stopped.
- (NSModalResponse)runModalForImportWindow:(NSWindow*)window {
  if (self.cancellationRequested) return NSModalResponseCancel;
  [self.importModalWindows addObject:window];
  NSModalResponse response = NSModalResponseCancel;
  @try {
    response = [window isKindOfClass:NSOpenPanel.class]
      ? [(NSOpenPanel*)window runModal] : [NSApp runModalForWindow:window];
  } @finally {
    [self.importModalWindows removeLastObject];
    if (self.cancellationRequested) [self requestImportCancellation];
  }
  return self.cancellationRequested ? NSModalResponseCancel : response;
}

- (void)requestImportCancellation {
  if (!self.cancellationRequested) {
    self.cancellationRequested = YES;
    self.importStepTransitionGeneration++;
    [self.importFlowView stopAnimation];
  }
  self.modalResponse = NSModalResponseCancel;
  self.importPasswords = NO;
  NSOpenPanel* sheet = self.chromeAccessPanel;
  if (sheet.sheetParent) [sheet.sheetParent endSheet:sheet returnCode:NSModalResponseCancel];
  NSWindow* prompt = self.importPromptPanel;
  if (prompt.sheetParent) [prompt.sheetParent endSheet:prompt returnCode:NSModalResponseCancel];
  NSWindow* owned = self.importModalWindows.lastObject;
  if (owned && NSApp.modalWindow == owned) {
    if ([owned isKindOfClass:NSOpenPanel.class]) [(NSOpenPanel*)owned cancel:nil];
    else [NSApp stopModalWithCode:NSModalResponseCancel];
  }
}

- (BOOL)importCancellationDrained {
  return self.importModalWindows.count == 0 && !self.chromeAccessPanel && !self.safariArchivePanel && !self.importPromptPanel;
}

- (void)registerBrowserCard:(NSButton*)card
               selectorRing:(NSView*)selectorRing
                selectorDot:(NSView*)selectorDot
              profileButton:(NSButton*)profileButton
                  browserId:(NSString*)browserId
                browserName:(NSString*)browserName
                profileUnit:(NSString*)profileUnit
                   profiles:(NSArray<NSDictionary*>*)profiles
                importItems:(NSArray<NSDictionary*>*)importItems
                   iconPath:(NSString*)iconPath
               profileCount:(NSInteger)profileCount {
  if (browserId.length == 0) return;
  self.browserCardButtons[browserId] = card;
  if (selectorRing) self.browserSelectorRings[browserId] = selectorRing;
  if (selectorDot) self.browserSelectorDots[browserId] = selectorDot;
  self.browserProfileCounts[browserId] = @(MAX(0, profileCount));
  self.browserProfiles[browserId] = profiles ? profiles : @[];
  self.browserImportItems[browserId] = importItems ? importItems : @[];
  if (iconPath.length > 0) self.browserIconPaths[browserId] = iconPath;
  self.browserNames[browserId] = browserName.length > 0 ? browserName : @"Browser";
  self.browserProfileUnits[browserId] = profileUnit.length > 0 ? profileUnit : @"profile";
  if (profileButton) {
    self.browserProfileButtons[browserId] = profileButton;
  }
  NSMutableSet<NSString*>* selectedProfileIds = [NSMutableSet set];
  for (NSDictionary* profile in profiles) {
    NSString* profileId = NativeString(DictionaryValue(profile, @"id"), @"");
    if (profileId.length > 0) [selectedProfileIds addObject:profileId];
  }
  self.selectedProfileIdsByBrowser[browserId] = selectedProfileIds;
  objc_setAssociatedObject(card, kBrowserImportBrowserIdKey, browserId, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  if (profileButton) {
    objc_setAssociatedObject(profileButton, kBrowserImportBrowserIdKey, browserId, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    profileButton.target = self;
    profileButton.action = @selector(showProfileSelection:);
  }
  if ([selectorRing isKindOfClass:[NSButton class]]) {
    NSButton* selectorButton = (NSButton*)selectorRing;
    selectorButton.target = self;
    selectorButton.action = @selector(toggleBrowserSelection:);
    objc_setAssociatedObject(selectorButton, kBrowserImportBrowserIdKey, browserId, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  }
  [self updateProfileButtonForBrowserId:browserId];
  [self setBrowserId:browserId selected:NO];
}

- (void)setNextButton:(NSButton*)nextButton {
  _nextButton = nextButton;
  [self updateNextButtonState];
}

- (void)setBrowserId:(NSString*)browserId selected:(BOOL)selected {
  if (browserId.length == 0) return;

  if (selected) {
    NSArray<NSString*>* previouslySelected = [self.selectedBrowserIds copy];
    for (NSString* previousBrowserId in previouslySelected) {
      if ([previousBrowserId isEqualToString:browserId]) continue;
      [self.selectedBrowserIdSet removeObject:previousBrowserId];
      [self.selectedBrowserIds removeObject:previousBrowserId];
      [self applyBrowserId:previousBrowserId selected:NO];
    }
  }

  BOOL wasSelected = [self.selectedBrowserIdSet containsObject:browserId];
  if (selected && !wasSelected) {
    [self.selectedBrowserIdSet addObject:browserId];
    [self.selectedBrowserIds addObject:browserId];
  } else if (!selected && wasSelected) {
    [self.selectedBrowserIdSet removeObject:browserId];
    [self.selectedBrowserIds removeObject:browserId];
  }
  [self applyBrowserId:browserId selected:selected];
  [self updateNextButtonState];
}

- (void)applyBrowserId:(NSString*)browserId selected:(BOOL)selected {
  NSButton* card = self.browserCardButtons[browserId];
  NSView* selectorRing = self.browserSelectorRings[browserId];
  NSView* selectorDot = self.browserSelectorDots[browserId];
  if ([card isKindOfClass:[BrowserImportCardButton class]]) {
    [(BrowserImportCardButton*)card setBrowserImportSelected:selected];
  } else if (card.wantsLayer) {
    card.layer.backgroundColor = (selected ? HexColor(0xF1F4F8) : HexColor(0xF5F5F6)).CGColor;
    card.layer.borderColor = (selected ? HexColor(0xC7D2E2) : [NSColor clearColor]).CGColor;
    card.layer.borderWidth = selected ? 1.0 : 0.0;
  }
  if (selectorRing.wantsLayer) {
    selectorRing.layer.borderColor = (selected ? HexColor(0x1D1D1F) : HexColor(0xB9BDC3)).CGColor;
    selectorRing.layer.backgroundColor = NSColor.whiteColor.CGColor;
  }
  selectorDot.hidden = !selected;
  if ([card isKindOfClass:[BrowserImportCardButton class]]) {
    ((BrowserImportCardButton*)card).profileHoverEnabled = selected;
  }
  NSButton* profileButton = self.browserProfileButtons[browserId];
  if ([profileButton isKindOfClass:[HoverPillButton class]]) {
    HoverPillButton* hoverButton = (HoverPillButton*)profileButton;
    hoverButton.hoverEnabled = selected;
  }
}

- (void)updateNextButtonState {
  if (!self.nextButton) return;
  BOOL hasSelection = NO;
  if (self.selectedBrowserIds.count > 0) {
    NSString* browserId = self.selectedBrowserIds.firstObject;
    if ([browserId isEqualToString:kBrowserImportManualPasswordsChoiceId] ||
        (self.chromeAccessRequired && [browserId isEqualToString:@"chrome"])) {
      hasSelection = YES;
    } else {
      hasSelection = [browserId isEqualToString:@"arc"]
                       ? [self.browserProfiles[browserId] count] > 0
                       : [self.selectedProfileIdsByBrowser[browserId] count] > 0;
    }
  }
  self.nextButton.enabled = hasSelection;
  self.nextButton.alphaValue = hasSelection ? 1.0 : 0.42;
}

- (NSString*)profileButtonTitleForBrowserId:(NSString*)browserId {
  NSArray* profiles = self.browserProfiles[browserId] ? self.browserProfiles[browserId] : @[];
  NSUInteger totalCount = profiles.count;
  NSUInteger selectedCount = [self.selectedProfileIdsByBrowser[browserId] count];
  NSString* unit = self.browserProfileUnits[browserId] ?: @"profile";
  NSString* pluralUnit = totalCount == 1 ? unit : [NSString stringWithFormat:@"%@s", unit];
  NSString* countText = selectedCount == totalCount
                          ? [NSString stringWithFormat:@"%lu %@", (unsigned long)totalCount, pluralUnit]
                          : [NSString stringWithFormat:@"%lu/%lu %@", (unsigned long)selectedCount, (unsigned long)totalCount, pluralUnit];
  return countText;
}

- (void)updateProfileButtonForBrowserId:(NSString*)browserId {
  NSButton* button = self.browserProfileButtons[browserId];
  if (!button) return;
  button.title = [self profileButtonTitleForBrowserId:browserId];
  button.enabled = !(self.chromeAccessRequired && [browserId isEqualToString:@"chrome"]);
  NSFont* font = button.font ?: BrowserImportSansFont(12.5, NSFontWeightMedium);
  button.contentTintColor = BrowserImportLightSecondaryTextColor();
  button.attributedTitle = [[NSAttributedString alloc] initWithString:button.title
                                                           attributes:@{
                                                             NSFontAttributeName : font,
                                                             NSForegroundColorAttributeName : BrowserImportLightSecondaryTextColor(),
                                                           }];
  NSDictionary* attributes = @{NSFontAttributeName : font};
  CGFloat textWidth = ceil([button.title sizeWithAttributes:attributes].width);
  NSRect frame = button.frame;
  frame.origin.x = 82.0;
  frame.size.width = MIN(MAX(textWidth + 30.0, 52.0), 112.0);
  frame.size.height = 22.0;
  button.frame = frame;
  NSButton* card = self.browserCardButtons[browserId];
  if ([card isKindOfClass:[BrowserImportCardButton class]]) {
    NSView* hoverBackground = ((BrowserImportCardButton*)card).profileHoverBackground;
    if (hoverBackground) {
      hoverBackground.frame = NSMakeRect(frame.origin.x - 4.0, frame.origin.y, frame.size.width - 6.0, frame.size.height);
    }
  }
}

- (void)toggleBrowserSelection:(id)sender {
  NSString* browserId = objc_getAssociatedObject(sender, kBrowserImportBrowserIdKey);
  if (browserId.length == 0) return;
  if ([self.selectedBrowserIdSet containsObject:browserId]) {
    if (BrowserImportIsPlainReturnOrEnterKeyEvent(NSApp.currentEvent)) {
      [self next:sender];
    }
    return;
  }
  [self setBrowserId:browserId selected:YES];
}

- (NSArray<NSString*>*)selectedProfileIdsForSelectedBrowsers {
  NSMutableArray<NSString*>* selectedProfileIds = [NSMutableArray array];
  for (NSString* browserId in self.selectedBrowserIds) {
    NSArray* profiles = self.browserProfiles[browserId] ? self.browserProfiles[browserId] : @[];
    NSSet<NSString*>* selectedForBrowser = self.selectedProfileIdsByBrowser[browserId] ? self.selectedProfileIdsByBrowser[browserId] : [NSSet set];
    for (NSDictionary* profile in profiles) {
      NSString* profileId = NativeString(DictionaryValue(profile, @"id"), @"");
      if (profileId.length > 0 && [selectedForBrowser containsObject:profileId]) {
        [selectedProfileIds addObject:profileId];
      }
    }
  }
  return selectedProfileIds;
}

- (NSArray<FlippedView*>*)importStepViews {
  NSMutableArray<FlippedView*>* views = [NSMutableArray array];
  if (self.sourceContent) [views addObject:self.sourceContent];
  if (self.arcSpacesContent) [views addObject:self.arcSpacesContent];
  if (self.safariContent) [views addObject:self.safariContent];
  if (self.chromeAccessContent) [views addObject:self.chromeAccessContent];
  if (self.passwordContent) [views addObject:self.passwordContent];
  if (self.importContent) [views addObject:self.importContent];
  return views;
}

- (void)resetImportStepLayer:(NSView*)view {
  view.alphaValue = 1.0;
  if (view.layer) {
    for (NSString* key in @[@"browser-import-step-opacity-in", @"browser-import-step-position-in",
                            @"browser-import-step-opacity-out", @"browser-import-step-position-out"]) {
      [view.layer removeAnimationForKey:key];
    }
    view.layer.opacity = 1.0;
    view.layer.transform = CATransform3DIdentity;
  }
}

- (void)setImportStepView:(NSView*)view visible:(BOOL)visible {
  if (!view) return;
  view.wantsLayer = YES;
  view.hidden = !visible;
  view.alphaValue = visible ? 1.0 : 0.0;
  if (view.layer) {
    view.layer.hidden = !visible;
    view.layer.opacity = visible ? 1.0 : 0.0;
    if (visible) view.layer.transform = CATransform3DIdentity;
  }
}

- (void)showImportOverlay:(NSView*)overlay modal:(NSView*)modal animated:(BOOL)animated {
  if (!overlay) return;
  NSUInteger generation = [objc_getAssociatedObject(overlay, kBrowserImportOverlayGenerationKey) unsignedIntegerValue] + 1;
  objc_setAssociatedObject(overlay, kBrowserImportOverlayGenerationKey, @(generation), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  animated = animated && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  overlay.hidden = NO;
  overlay.wantsLayer = YES;
  modal.wantsLayer = YES;
  overlay.alphaValue = animated ? 0.0 : 1.0;
  if (modal.layer) {
    modal.layer.opacity = 1.0;
    modal.layer.transform = CATransform3DIdentity;
  }
  if (!animated) return;

  CFTimeInterval duration = RadiusInteractionDuration;
  CAMediaTimingFunction* timing = [CAMediaTimingFunction functionWithControlPoints:
                                                                              0.16:1.0
                                                                                  :0.3
                                                                                  :1.0];
  [NSAnimationContext runAnimationGroup:^(NSAnimationContext* context) {
    context.duration = duration;
    context.timingFunction = timing;
    overlay.animator.alphaValue = 1.0;
  }];

  if (modal.layer) {
    CATransform3D startTransform = CATransform3DIdentity;
    startTransform = CATransform3DTranslate(startTransform, 0.0, 8.0, 0.0);
    startTransform = CATransform3DScale(startTransform, 0.975, 0.975, 1.0);

    CABasicAnimation* modalTransform = [CABasicAnimation animationWithKeyPath:@"transform"];
    modalTransform.fromValue = [NSValue valueWithCATransform3D:startTransform];
    modalTransform.toValue = [NSValue valueWithCATransform3D:CATransform3DIdentity];
    modalTransform.duration = duration;
    modalTransform.timingFunction = timing;
    [modal.layer addAnimation:modalTransform forKey:@"browser-import-overlay-modal-in"];

    CABasicAnimation* modalOpacity = [CABasicAnimation animationWithKeyPath:@"opacity"];
    modalOpacity.fromValue = @(0.0);
    modalOpacity.toValue = @(1.0);
    modalOpacity.duration = duration * 0.82;
    modalOpacity.timingFunction = timing;
    [modal.layer addAnimation:modalOpacity forKey:@"browser-import-overlay-modal-opacity-in"];
  }

  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(duration * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    if ([objc_getAssociatedObject(overlay, kBrowserImportOverlayGenerationKey) unsignedIntegerValue] != generation) return;
  });
}

- (void)hideImportOverlay:(NSView*)overlay
                    modal:(NSView*)modal
                 animated:(BOOL)animated
               completion:(dispatch_block_t)completion {
  animated = animated && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  if (!overlay) {
    if (completion) completion();
    return;
  }
  NSUInteger generation = [objc_getAssociatedObject(overlay, kBrowserImportOverlayGenerationKey) unsignedIntegerValue] + 1;
  objc_setAssociatedObject(overlay, kBrowserImportOverlayGenerationKey, @(generation), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  if (!animated) {
    overlay.hidden = YES;
    overlay.alphaValue = 1.0;
    if (completion) completion();
    return;
  }

  overlay.wantsLayer = YES;
  modal.wantsLayer = YES;
  CFTimeInterval duration = RadiusInteractionDuration;
  CAMediaTimingFunction* timing = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];

  if (modal.layer) {
    CABasicAnimation* modalTransform = [CABasicAnimation animationWithKeyPath:@"transform"];
    modalTransform.fromValue = [NSValue valueWithCATransform3D:CATransform3DIdentity];
    modalTransform.toValue = [NSValue valueWithCATransform3D:CATransform3DMakeScale(0.985, 0.985, 1.0)];
    modalTransform.duration = duration;
    modalTransform.timingFunction = timing;
    modal.layer.transform = CATransform3DMakeScale(0.985, 0.985, 1.0);
    [modal.layer addAnimation:modalTransform forKey:@"browser-import-overlay-modal-out"];
  }

  [NSAnimationContext
    runAnimationGroup:^(NSAnimationContext* context) {
      context.duration = duration;
      context.timingFunction = timing;
      overlay.animator.alphaValue = 0.0;
    }
    completionHandler:^{
      // A reopened picker owns its visibility; an old fade must not dismiss it.
      if ([objc_getAssociatedObject(overlay, kBrowserImportOverlayGenerationKey) unsignedIntegerValue] != generation) return;
      overlay.hidden = YES;
      overlay.alphaValue = 1.0;
      if (modal.layer) {
        modal.layer.opacity = 1.0;
        modal.layer.transform = CATransform3DIdentity;
      }
      if (completion) completion();
    }];
}

- (void)showImportStepView:(FlippedView*)targetView
                 direction:(CGFloat)direction
                  animated:(BOOL)animated {
  if (!targetView) return;

  NSArray<FlippedView*>* stepViews = [self importStepViews];
  NSMutableArray<FlippedView*>* outgoingViews = [NSMutableArray array];
  for (FlippedView* view in stepViews) {
    if (view == targetView) continue;
    if (!view.hidden) [outgoingViews addObject:view];
  }

  NSUInteger transitionGeneration = ++self.importStepTransitionGeneration;
  BOOL shouldAnimate = animated && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion &&
    outgoingViews.count > 0 && self.currentImportStepContent != targetView;
  self.currentImportStepContent = targetView;
  if (targetView.superview) {
    [targetView.superview addSubview:targetView positioned:NSWindowAbove relativeTo:nil];
  }
  [self setImportStepView:targetView visible:YES];
  [self resetImportStepLayer:targetView];

  if (BrowserImportFlowDebugEnabled()) {
    NSMutableArray<NSString*>* outgoingNames = [NSMutableArray arrayWithCapacity:outgoingViews.count];
    for (FlippedView* view in outgoingViews) {
      [outgoingNames addObject:[NSString stringWithFormat:@"%p hidden=%d layerHidden=%d alpha=%.2f opacity=%.2f",
                                view,
                                view.hidden,
                                view.layer ? view.layer.hidden : NO,
                                view.alphaValue,
                                view.layer ? view.layer.opacity : 1.0]];
    }
    BrowserImportFlowDebugLog(@"show step target=%p animated=%d shouldAnimate=%d outgoing=[%@]",
                              targetView,
                              animated,
                              shouldAnimate,
                              [outgoingNames componentsJoinedByString:@"; "]);
  }

  if (!shouldAnimate) {
    for (FlippedView* view in stepViews) {
      if (view == targetView) continue;
      [self setImportStepView:view visible:NO];
      [self resetImportStepLayer:view];
    }
    return;
  }

  CGFloat sign = direction < 0.0 ? -1.0 : 1.0;
  CGFloat incomingTravel = 24.0 * sign;
  CGFloat outgoingTravel = -18.0 * sign;
  CFTimeInterval duration = RadiusInteractionDuration;
  CAMediaTimingFunction* timing = [CAMediaTimingFunction functionWithControlPoints:
                                                                              0.16:1.0
                                                                                  :0.3
                                                                                  :1.0];

  CABasicAnimation* incomingOpacity = [CABasicAnimation animationWithKeyPath:@"opacity"];
  incomingOpacity.fromValue = @(0.0);
  incomingOpacity.toValue = @(1.0);
  incomingOpacity.duration = duration;
  incomingOpacity.timingFunction = timing;
  [targetView.layer addAnimation:incomingOpacity forKey:@"browser-import-step-opacity-in"];

  CABasicAnimation* incomingTransform = [CABasicAnimation animationWithKeyPath:@"transform"];
  incomingTransform.fromValue = [NSValue valueWithCATransform3D:CATransform3DMakeTranslation(incomingTravel, 0.0, 0.0)];
  incomingTransform.toValue = [NSValue valueWithCATransform3D:CATransform3DIdentity];
  incomingTransform.duration = duration;
  incomingTransform.timingFunction = timing;
  [targetView.layer addAnimation:incomingTransform forKey:@"browser-import-step-position-in"];

  for (FlippedView* view in outgoingViews) {
    [self setImportStepView:view visible:YES];
    CABasicAnimation* outgoingOpacity = [CABasicAnimation animationWithKeyPath:@"opacity"];
    outgoingOpacity.fromValue = @((CGFloat)view.layer.opacity);
    outgoingOpacity.toValue = @(0.0);
    outgoingOpacity.duration = duration * 0.82;
    outgoingOpacity.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
    view.layer.opacity = 0.0;
    [view.layer addAnimation:outgoingOpacity forKey:@"browser-import-step-opacity-out"];

    CABasicAnimation* outgoingTransform = [CABasicAnimation animationWithKeyPath:@"transform"];
    outgoingTransform.fromValue = [NSValue valueWithCATransform3D:CATransform3DIdentity];
    outgoingTransform.toValue = [NSValue valueWithCATransform3D:CATransform3DMakeTranslation(outgoingTravel, 0.0, 0.0)];
    outgoingTransform.duration = duration * 0.82;
    outgoingTransform.timingFunction = outgoingOpacity.timingFunction;
    view.layer.transform = CATransform3DMakeTranslation(outgoingTravel, 0.0, 0.0);
    [view.layer addAnimation:outgoingTransform forKey:@"browser-import-step-position-out"];
  }

  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(duration * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    if (transitionGeneration != self.importStepTransitionGeneration) return;
    for (FlippedView* view in outgoingViews) {
      if (view != self.currentImportStepContent) {
        [self setImportStepView:view visible:NO];
      }
      [self resetImportStepLayer:view];
    }
  });
}
