- (void)addSafariStepToView:(NSView*)view
                      index:(NSUInteger)index
                       text:(NSString*)text
                          y:(CGFloat)y {
  NSView* badge = [[NSView alloc] initWithFrame:NSMakeRect(0.0, y + 1.0, 18.0, 18.0)];
  badge.wantsLayer = YES;
  badge.layer.cornerRadius = 9.0;
  badge.layer.backgroundColor = NSColor.blackColor.CGColor;
  [view addSubview:badge];

  NSTextField* numberLabel = [NSTextField labelWithString:[NSString stringWithFormat:@"%lu", (unsigned long)index]];
  numberLabel.font = BrowserImportSansFont(11.0, NSFontWeightBold);
  numberLabel.textColor = NSColor.whiteColor;
  numberLabel.alignment = NSTextAlignmentCenter;
  numberLabel.frame = NSMakeRect(0.0, 1.0, 18.0, 15.0);
  [badge addSubview:numberLabel];

  NSTextField* stepLabel = [NSTextField labelWithString:text];
  stepLabel.font = BrowserImportSansFont(14.5, NSFontWeightRegular);
  stepLabel.textColor = BrowserImportLightSecondaryTextColor();
  stepLabel.lineBreakMode = NSLineBreakByTruncatingTail;
  stepLabel.frame = NSMakeRect(30.0, y - 1.0, 430.0, 36.0);
  [view addSubview:stepLabel];
}

- (void)installSafariImportViewInView:(FlippedView*)parentView
                            imagePath:(NSString*)imagePath
                        targetAppName:(NSString*)targetAppName {
  self.targetAppName = targetAppName.length > 0 ? targetAppName : @"Radius";

  NSTextField* title = [NSTextField labelWithString:BrowserImportDisplayTitleText(@"Import from Safari")];
  title.font = BrowserImportDisplayTitleFont(25.0, NSFontWeightSemibold);
  title.textColor = BrowserImportLightPrimaryTextColor();
  title.frame = NSMakeRect(35.0, 56.0, 420.0, 34.0);
  [parentView addSubview:title];

  NSString* introText = [NSString stringWithFormat:@"Open Safari, export your browsing data, and bring passwords, history, and bookmarks into %@.", self.targetAppName ?: @"Radius"];
  NSTextField* intro = [NSTextField wrappingLabelWithString:introText];
  intro.font = BrowserImportSansFont(16.0, NSFontWeightRegular);
  intro.textColor = BrowserImportLightSecondaryTextColor();
  intro.preferredMaxLayoutWidth = 438.0;
  intro.frame = NSMakeRect(35.0, 112.0, 438.0, 56.0);
  [parentView addSubview:intro];

  FlippedView* steps = [[FlippedView alloc] initWithFrame:NSMakeRect(35.0, 185.0, 470.0, 140.0)];
  steps.wantsLayer = YES;
  steps.layer.backgroundColor = NSColor.clearColor.CGColor;
  [parentView addSubview:steps];
  [self addSafariStepToView:steps index:1 text:@"Open Safari" y:0.0];
  [self addSafariStepToView:steps index:2 text:@"Open File menu and click Export Browsing Data to File..." y:38.0];
  [self addSafariStepToView:steps index:3 text:@"Click Download and save the file" y:76.0];
  [self addSafariStepToView:steps index:4 text:[NSString stringWithFormat:@"Upload the .zip file to %@", self.targetAppName ?: @"Radius"] y:114.0];

  SafariArchiveDropZoneView* dropZone = [[SafariArchiveDropZoneView alloc] initWithFrame:NSMakeRect(35.0, 346.0, 487.0, 120.0)];
  dropZone.target = self;
  dropZone.chooseAction = @selector(safariChooseArchive:);
  dropZone.dropAction = @selector(safariArchiveDropped:);
  [parentView addSubview:dropZone];
  self.safariDropZone = dropZone;

  NSImage* image = imagePath.length > 0 ? [[NSImage alloc] initWithContentsOfFile:imagePath] : nil;
  if (image) {
    NSImageView* imageView = [[NSImageView alloc] initWithFrame:NSMakeRect(600.0, 34.0, 370.0, 442.0)];
    imageView.image = image;
    imageView.imageScaling = NSImageScaleProportionallyUpOrDown;
    imageView.wantsLayer = YES;
    imageView.layer.minificationFilter = kCAFilterTrilinear;
    imageView.layer.magnificationFilter = kCAFilterLinear;
    [parentView addSubview:imageView];
  }

  NSButton* cancelButton = [NSButton buttonWithTitle:@"Cancel" target:self action:@selector(safariCancel:)];
  cancelButton.bordered = NO;
  cancelButton.font = BrowserImportSansFont(13.0, NSFontWeightMedium);
  cancelButton.wantsLayer = YES;
  cancelButton.layer.cornerRadius = 9.0;
  cancelButton.layer.backgroundColor = HexColor(0xE8E8EA).CGColor;
  cancelButton.contentTintColor = BrowserImportLightSecondaryTextColor();
  cancelButton.frame = NSMakeRect(35.0, 482.0, 70.0, 38.0);
  [parentView addSubview:cancelButton];

  NSButton* chooseButton = [NSButton buttonWithTitle:@"Choose File... ↩" target:self action:@selector(safariChooseArchive:)];
  chooseButton.bordered = NO;
  chooseButton.font = BrowserImportSansFont(14.5, NSFontWeightSemibold);
  chooseButton.wantsLayer = YES;
  chooseButton.layer.cornerRadius = 8.0;
  chooseButton.layer.backgroundColor = HexColor(0x242424).CGColor;
  chooseButton.contentTintColor = NSColor.whiteColor;
  chooseButton.keyEquivalent = @"\r";
  chooseButton.frame = NSMakeRect(386.0, 482.0, 136.0, 38.0);
  AdjustTrailingReturnGlyphForButton(chooseButton, -1.0);
  [parentView addSubview:chooseButton];
}

- (void)showSafariImportScreen {
  [self showImportStepView:self.safariContent direction:1.0 animated:YES];
}

- (void)finishSafariArchiveSelection:(NSString*)path fromWindow:(NSWindow*)panel {
  if (path.length == 0) return;
  self.safariArchivePath = path;
  [self.safariDropZone setArchivePath:path];
  [self finishWithResponse:kBrowserImportSafariArchiveResponse panel:panel closePanel:NO importPasswords:NO];
}

- (void)safariChooseArchive:(id)sender {
  if (self.cancellationRequested || self.safariArchivePanel) return;
  NSWindow* panel = [sender window];
  NSOpenPanel* openPanel = [NSOpenPanel openPanel];
  openPanel.canChooseFiles = YES;
  openPanel.canChooseDirectories = NO;
  openPanel.allowsMultipleSelection = NO;
  UTType* zipType = [UTType typeWithFilenameExtension:@"zip"];
  if (zipType) {
    openPanel.allowedContentTypes = @[ zipType ];
  }
  openPanel.prompt = @"Choose File";
  self.safariArchivePanel = openPanel;
  NSModalResponse response;
  @try { response = [self runModalForImportWindow:openPanel]; }
  @finally { self.safariArchivePanel = nil; }
  if (!self.cancellationRequested && response == NSModalResponseOK) {
    [self finishSafariArchiveSelection:openPanel.URL.path fromWindow:panel];
  }
}

- (void)safariArchiveDropped:(NSString*)path {
  if (self.cancellationRequested) return;
  [self finishSafariArchiveSelection:path fromWindow:self.safariContent.window];
}

- (void)safariCancel:(id)sender {
  NSWindow* panel = [sender window];
  [self finishWithResponse:NSModalResponseCancel panel:panel closePanel:YES importPasswords:NO];
}

- (NSArray<NSDictionary*>*)visibleImportItemsForBrowserId:(NSString*)browserId
                                           includeSecrets:(BOOL)includeSecrets
                                            importItemIds:(NSArray<NSString*>*)importItemIds {
  NSArray<NSDictionary*>* storedItems = self.browserImportItems[browserId] ?: @[];
  NSMutableArray<NSDictionary*>* visibleItems = [NSMutableArray array];
  NSSet<NSString*>* allowedItemIds = importItemIds.count > 0 ? [NSSet setWithArray:importItemIds] : nil;
  for (NSDictionary* item in storedItems) {
    NSString* itemId = NativeString(DictionaryValue(item, @"id"), @"");
    if (allowedItemIds && ![allowedItemIds containsObject:itemId]) continue;
    BOOL requiresPasswordImport = [DictionaryValue(item, @"requiresPasswordImport") respondsToSelector:@selector(boolValue)]
                                    ? [DictionaryValue(item, @"requiresPasswordImport") boolValue]
                                    : NO;
    if (requiresPasswordImport && !includeSecrets) continue;
    [visibleItems addObject:item];
  }
  return visibleItems;
}

- (NSArray<NSDictionary*>*)visibleImportItemsForBrowserId:(NSString*)browserId includeSecrets:(BOOL)includeSecrets {
  return [self visibleImportItemsForBrowserId:browserId includeSecrets:includeSecrets importItemIds:nil];
}

- (NSView*)importStatusCardForItem:(NSDictionary*)item
                             frame:(NSRect)frame {
  FlippedView* card = [[FlippedView alloc] initWithFrame:frame];
  card.wantsLayer = YES;
  card.layer.backgroundColor = HexColor(0xFFFFFF).CGColor;
  card.layer.cornerRadius = 12.0;
  card.layer.borderColor = HexColor(0xE1E1E3).CGColor;
  card.layer.borderWidth = 1.0;

  NSString* label = NativeString(DictionaryValue(item, @"label"), @"Import Data");
  NSString* symbolName = NativeString(DictionaryValue(item, @"symbolName"), @"square.and.arrow.down");
  NSImage* symbolImage = nil;
  if (@available(macOS 11.0, *)) {
    symbolImage = [NSImage imageWithSystemSymbolName:symbolName accessibilityDescription:label];
    NSImageSymbolConfiguration* symbolConfig = [NSImageSymbolConfiguration configurationWithPointSize:21 weight:NSFontWeightRegular];
    symbolImage = [symbolImage imageWithSymbolConfiguration:symbolConfig];
  }
  NSImageView* symbolView = [[NSImageView alloc] initWithFrame:NSMakeRect(20, 21, 24, 24)];
  symbolView.image = symbolImage;
  symbolView.imageScaling = NSImageScaleProportionallyUpOrDown;
  symbolView.contentTintColor = HexColor(0x747474);
  [card addSubview:symbolView];

  NSTextField* labelField = [NSTextField labelWithString:label];
  labelField.font = BrowserImportSansFont(15, NSFontWeightSemibold);
  labelField.textColor = BrowserImportLightPrimaryTextColor();
  labelField.lineBreakMode = NSLineBreakByTruncatingTail;
  labelField.frame = NSMakeRect(20, 56, frame.size.width - 40, 22);
  [card addSubview:labelField];

  NSProgressIndicator* spinner = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(frame.size.width - 40, 36, 18, 18)];
  spinner.style = NSProgressIndicatorStyleSpinning;
  spinner.controlSize = NSControlSizeSmall;
  spinner.indeterminate = YES;
  [spinner startAnimation:nil];
  [card addSubview:spinner];

  return card;
}

- (void)showImportProgressWithPasswords:(BOOL)includeSecrets {
  [self showImportProgressWithPasswords:includeSecrets importItemIds:nil];
}

- (void)showImportProgressWithPasswords:(BOOL)includeSecrets
                          importItemIds:(NSArray<NSString*>*)importItemIds {
  if (!self.importContent) return;
  // The browser-selection hero can contain large browser artwork near the right
  // edge. Do not crossfade it underneath the progress hero, or that outgoing
  // Chrome mark reads as a mispositioned progress icon.
  [self showImportStepView:self.importContent direction:1.0 animated:NO];

  if (self.importFlowView) {
    [self.importFlowView stopAnimation];
    self.importFlowView = nil;
  }
  for (NSView* subview in [self.importContent.subviews copy]) {
    if ([subview isKindOfClass:[ImportFlowAnimationView class]]) {
      [(ImportFlowAnimationView*)subview stopAnimation];
    }
    [subview removeFromSuperview];
  }

  NSString* browserId = self.selectedBrowserIds.firstObject ?: @"browser";
  NSString* browserName = self.browserNames[browserId] ?: @"Browser";
  NSArray<NSDictionary*>* importItems = [self visibleImportItemsForBrowserId:browserId
                                                              includeSecrets:includeSecrets
                                                               importItemIds:importItemIds];

  const CGFloat leftWidth = 540.0;
  const CGFloat panelHeight = self.importContent.bounds.size.height;
  const CGFloat panelWidth = self.importContent.bounds.size.width;

  ImportFlowAnimationView* flowView = [[ImportFlowAnimationView alloc] initWithFrame:NSMakeRect(leftWidth, 0, panelWidth - leftWidth, panelHeight)];
  flowView.autoresizingMask = NSViewHeightSizable | NSViewMinXMargin;
  NSString* iconPath = self.browserIconPaths[browserId] ?: @"";
  NSImage* browserIcon = iconPath.length > 0 ? [[NSImage alloc] initWithContentsOfFile:iconPath] : nil;
  if (BrowserImportFlowDebugEnabled()) {
    BrowserImportFlowDebugLog(@"show progress browserId=%@ browserName=%@ iconPath=%@ iconLoaded=%d flowFrame=%@ importContentBounds=%@ selectedBrowsers=%@ importItemIds=%@",
                              browserId,
                              browserName,
                              iconPath,
                              browserIcon != nil,
                              NSStringFromRect(flowView.frame),
                              NSStringFromRect(self.importContent.bounds),
                              [self.selectedBrowserIds componentsJoinedByString:@","],
                              [importItemIds componentsJoinedByString:@","]);
  }
  flowView.browserIcon = browserIcon;
  [self.importContent addSubview:flowView];
  self.importFlowView = flowView;

  NSView* divider = [[NSView alloc] initWithFrame:NSMakeRect(leftWidth - 1, 145, 1, panelHeight - 210)];
  divider.wantsLayer = YES;
  divider.layer.backgroundColor = HexColor(0xE9E9EA).CGColor;
  [self.importContent addSubview:divider];

  NSTextField* title = [NSTextField labelWithString:BrowserImportDisplayTitleText([NSString stringWithFormat:@"Importing from %@", browserName])];
  title.font = BrowserImportDisplayTitleFont(23.0, NSFontWeightSemibold);
  title.textColor = BrowserImportLightPrimaryTextColor();
  title.frame = NSMakeRect(55, 72, leftWidth - 94, 30);
  [self.importContent addSubview:title];

  NSProgressIndicator* spinner = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(55, 133, 16, 16)];
  spinner.style = NSProgressIndicatorStyleSpinning;
  spinner.controlSize = NSControlSizeSmall;
  spinner.indeterminate = YES;
  [spinner startAnimation:nil];
  [self.importContent addSubview:spinner];

  NSTextField* status = [NSTextField labelWithString:@"Importing..."];
  status.font = BrowserImportSansFont(16, NSFontWeightMedium);
  status.textColor = BrowserImportLightSecondaryTextColor();
  status.frame = NSMakeRect(78, 130, 180, 22);
  [self.importContent addSubview:status];

  const CGFloat cardWidth = 230.0;
  const CGFloat cardHeight = 92.0;
  const CGFloat cardGap = 12.0;
  const NSUInteger columnCount = 2;
  for (NSUInteger index = 0; index < importItems.count; index++) {
    NSUInteger column = index % columnCount;
    NSUInteger row = index / columnCount;
    CGFloat x = 55.0 + column * (cardWidth + cardGap);
    CGFloat y = 170.0 + row * (cardHeight + cardGap);
    NSView* card = [self importStatusCardForItem:importItems[index]
                                           frame:NSMakeRect(x, y, cardWidth, cardHeight)];
    [self.importContent addSubview:card];
  }
}

- (void)finishWithResponse:(NSModalResponse)response
                     panel:(NSWindow*)panel
                closePanel:(BOOL)closePanel
           importPasswords:(BOOL)importPasswords {
  if (self.cancellationRequested) {
    [self requestImportCancellation];
    return;
  }
  self.modalResponse = response;
  self.importPasswords = importPasswords;
  [NSApp stopModalWithCode:response];
  if (closePanel) {
    [panel orderOut:nil];
    [panel close];
  }
}

- (void)next:(id)sender {
  if (self.selectedBrowserIds.count == 0 || !self.nextButton.enabled) return;
  NSWindow* panel = [sender window];
  [self finishWithResponse:kBrowserImportNextResponse panel:panel closePanel:NO importPasswords:NO];
}

- (void)rediscover:(id)sender {
  NSWindow* panel = [sender window];
  [self finishWithResponse:kBrowserImportRediscoverResponse panel:panel closePanel:YES importPasswords:NO];
}

- (void)cancel:(id)sender {
  NSWindow* panel = [sender window];
  [self finishWithResponse:NSModalResponseCancel panel:panel closePanel:YES importPasswords:NO];
}

- (void)skipPasswordImport:(id)sender {
  NSWindow* panel = [sender window];
  [self finishWithResponse:NSModalResponseOK panel:panel closePanel:NO importPasswords:NO];
}

- (void)confirmPasswordImport:(id)sender {
  NSWindow* panel = [sender window];
  if ([sender respondsToSelector:@selector(setEnabled:)]) {
    [sender setEnabled:NO];
  }
  [self finishWithResponse:NSModalResponseOK panel:panel closePanel:NO importPasswords:YES];
}

- (void)windowWillClose:(NSNotification*)notification {
  if (self.importFlowView) {
    [self.importFlowView stopAnimation];
  }
  // Final drain can close a retained standalone panel after its wait ended.
  // Never stop a foreign or newer modal while releasing that old panel.
  NSWindow* closingWindow = notification.object;
  if (self.modalResponse == NSModalResponseCancel && closingWindow &&
      self.importModalWindows.lastObject == closingWindow && NSApp.modalWindow == closingWindow) {
    [NSApp stopModalWithCode:NSModalResponseCancel];
  }
}

@end
