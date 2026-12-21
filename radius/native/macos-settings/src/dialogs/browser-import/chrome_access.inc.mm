- (void)installChromeAccessViewInView:(FlippedView*)parentView retry:(BOOL)retry {
  parentView.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
  const CGFloat leftWidth = 560.0;
  const CGFloat contentInset = 34.0;
  const CGFloat contentWidth = leftWidth - 2.0 * contentInset;
  const CGFloat bodyWidth = leftWidth - 84.0;

  NSTextField* title = [NSTextField wrappingLabelWithString:BrowserImportDisplayTitleText(@"Give Radius access to Google Chrome")];
  title.font = BrowserImportDisplayTitleFont(26.0, NSFontWeightSemibold);
  title.textColor = NSColor.labelColor;
  title.preferredMaxLayoutWidth = contentWidth;
  title.frame = NSMakeRect(contentInset, 40.0, contentWidth, 34.0);
  [parentView addSubview:title];

  NSTextField* intro = [NSTextField wrappingLabelWithString:@"Radius can securely import logins from your previous browser, so you don't have to enter all of your passwords again."];
  intro.font = BrowserImportSansFont(15, NSFontWeightRegular);
  intro.textColor = NSColor.secondaryLabelColor;
  intro.preferredMaxLayoutWidth = bodyWidth;
  intro.frame = NSMakeRect(contentInset, 89.0, bodyWidth, 58.0);
  [parentView addSubview:intro];

  const CGFloat instructionBoxHeight = 72.0;
  FlippedView* instructionBox = [[FlippedView alloc] initWithFrame:NSMakeRect(contentInset, 166.0, contentWidth, instructionBoxHeight)];
  instructionBox.wantsLayer = YES;
  instructionBox.layer.backgroundColor = HexColor(0xF5F5F6).CGColor;
  instructionBox.layer.cornerRadius = 8.0;
  [parentView addSubview:instructionBox];

  NSImageView* infoIcon = [[NSImageView alloc] initWithFrame:NSMakeRect(20.0, floor((instructionBoxHeight - 20.0) / 2.0), 20.0, 20.0)];
  NSImage* infoImage = [NSImage imageWithSystemSymbolName:@"info.circle" accessibilityDescription:nil];
  NSImageSymbolConfiguration* infoConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:16.0 weight:NSFontWeightRegular];
  infoIcon.image = [infoImage imageWithSymbolConfiguration:infoConfiguration] ?: infoImage;
  infoIcon.imageScaling = NSImageScaleProportionallyDown;
  infoIcon.contentTintColor = HexColor(0x6C6C70);
  [instructionBox addSubview:infoIcon];

  NSTextField* instructions = [NSTextField wrappingLabelWithString:@"Click ‘Continue’, then ‘Allow Access’ to let Radius fetch your profiles from Google Chrome"];
  instructions.font = intro.font;
  instructions.textColor = HexColor(0x303033);
  const CGFloat instructionTextWidth = contentWidth - 72.0;
  instructions.preferredMaxLayoutWidth = instructionTextWidth;
  CGFloat instructionTextHeight = MIN(ceil([instructions.cell cellSizeForBounds:NSMakeRect(0.0, 0.0, instructionTextWidth, instructionBoxHeight)].height), instructionBoxHeight - 28.0);
  instructions.frame = NSMakeRect(56.0, floor((instructionBoxHeight - instructionTextHeight) / 2.0), instructionTextWidth, instructionTextHeight);
  [instructionBox addSubview:instructions];

  NSImage* artwork = SettingsAssetImage(@"settings/browser-import/chrome-import-access-hero.png");
  BrandImportHeroView* heroView = [[BrandImportHeroView alloc]
    initWithFrame:NSMakeRect(leftWidth, 0.0, NSWidth(parentView.bounds) - leftWidth, NSHeight(parentView.bounds))
            image:artwork];
  // The supplied artwork has transparent corners; blend them into the card.
  heroView.backgroundColor = NSColor.whiteColor;
  heroView.autoresizingMask = NSViewHeightSizable | NSViewMinXMargin;
  heroView.accessibilityElement = NO;
  [parentView addSubview:heroView];

  self.chromeAccessErrorLabel = [NSTextField wrappingLabelWithString:retry
                                                                       ? @"Radius still couldn't read Google Chrome data. Click Continue to try again."
                                                                       : @""];
  self.chromeAccessErrorLabel.font = BrowserImportSansFont(13, NSFontWeightRegular);
  self.chromeAccessErrorLabel.textColor = NSColor.secondaryLabelColor;
  self.chromeAccessErrorLabel.preferredMaxLayoutWidth = contentWidth;
  self.chromeAccessErrorLabel.frame = NSMakeRect(contentInset, 282.0, contentWidth, 54.0);
  [parentView addSubview:self.chromeAccessErrorLabel];

  NSButton* skipButton = [NSButton buttonWithTitle:@"Skip Importing" target:self action:@selector(skipChromeImport:)];
  skipButton.bordered = NO;
  skipButton.focusRingType = NSFocusRingTypeNone;
  skipButton.font = BrowserImportSansFont(16.5, NSFontWeightSemibold);
  skipButton.wantsLayer = YES;
  skipButton.layer.cornerRadius = 8.0;
  skipButton.layer.backgroundColor = HexColor(0xF0F1F3).CGColor;
  skipButton.contentTintColor = HexColor(0x4E5258);
  skipButton.frame = NSMakeRect(contentInset, 482.0, 146.0, 38.0);
  [parentView addSubview:skipButton];

  NSButton* continueButton = [NSButton buttonWithTitle:@"Continue" target:self action:@selector(requestChromeAccess:)];
  continueButton.bordered = NO;
  continueButton.focusRingType = NSFocusRingTypeNone;
  continueButton.font = BrowserImportSansFont(16.5, NSFontWeightSemibold);
  continueButton.wantsLayer = YES;
  continueButton.layer.cornerRadius = 8.0;
  continueButton.layer.backgroundColor = NSColor.blackColor.CGColor;
  continueButton.contentTintColor = NSColor.whiteColor;
  continueButton.keyEquivalent = @"\r";
  continueButton.frame = NSMakeRect(leftWidth - contentInset - 124.0, 482.0, 124.0, 38.0);
  [parentView addSubview:continueButton];
  self.chromeAccessContinueButton = continueButton;
  skipButton.nextKeyView = continueButton;
  continueButton.nextKeyView = skipButton;
}

- (void)requestChromeAccess:(id)sender {
  [self requestChromeAccessAtURL:ChromeImportDirectoryURL()];
}

- (void)requestChromeAccessAtURL:(NSURL*)directoryURL {
  if (self.cancellationRequested) return;
  NSWindow* window = self.chromeAccessContent.window;
  if (!window || self.chromeAccessPanel || !self.chromeAccessContinueButton.enabled || self.currentImportStepContent != self.chromeAccessContent) return;
  EmitChromeImportAccessEvent(@"requested", 0);
  const double requestedAt = NSProcessInfo.processInfo.systemUptime;
  NSOpenPanel* picker = ChromeImportAccessPanel(directoryURL);
  self.chromeAccessPanel = picker;
  self.chromeAccessContinueButton.enabled = NO;
  self.chromeAccessErrorLabel.stringValue = @"";
  [picker beginSheetModalForWindow:window
                 completionHandler:^(NSModalResponse response) {
                   self.chromeAccessPanel = nil;
                   if (self.cancellationRequested) return;
                   self.chromeAccessContinueButton.enabled = YES;
                   [window makeFirstResponder:self.chromeAccessContinueButton];
                   // Cancellation leaves the permission step and its parent modal session intact.
                   if (response != NSModalResponseOK) {
                     EmitChromeImportAccessEvent(@"cancelled", (NSProcessInfo.processInfo.systemUptime - requestedAt) * 1000.0);
                     return;
                   }
                   NSString* failureReason = nil;
                   NSString* error = SaveChromeImportAccess(picker.URL, directoryURL, &failureReason);
                   if (error) {
                     EmitChromeImportAccessEvent(failureReason, (NSProcessInfo.processInfo.systemUptime - requestedAt) * 1000.0);
                     self.chromeAccessErrorLabel.stringValue = error;
                     return;
                   }
                   EmitChromeImportAccessEvent(@"granted", (NSProcessInfo.processInfo.systemUptime - requestedAt) * 1000.0);
                   self.chromeAccessContinueButton.enabled = NO;
                   [self finishWithResponse:kBrowserImportChromeAccessGrantedResponse
                                      panel:window
                                 closePanel:NO
                            importPasswords:NO];
                 }];
}

- (void)skipChromeImport:(id)sender {
  if (self.chromeAccessPanel || !self.chromeAccessContinueButton.enabled) return;
  EmitChromeImportAccessEvent(@"skipped", 0);
  [self finishWithResponse:kBrowserImportSkipResponse
                     panel:self.chromeAccessContent.window
                closePanel:NO
           importPasswords:NO];
}
