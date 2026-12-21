- (void)installProfileSelectionOverlayInView:(NSView*)parentView targetAppName:(NSString*)targetAppName {
  self.targetAppName = targetAppName.length > 0 ? targetAppName : @"Radius";

  ModalScrimView* overlay = [[ModalScrimView alloc] initWithFrame:parentView.bounds];
  overlay.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  overlay.wantsLayer = YES;
  overlay.layer.backgroundColor = [[NSColor blackColor] colorWithAlphaComponent:0.32].CGColor;
  overlay.hidden = YES;
  overlay.alphaValue = 1.0;
  [parentView addSubview:overlay];
  self.profileSelectionOverlay = overlay;

  const CGFloat modalWidth = 456.0;
  const CGFloat modalHeight = 415.0;
  NSRect overlayBounds = overlay.bounds;
  FlippedView* modal = [[FlippedView alloc] initWithFrame:NSMakeRect(
                                                            floor((NSWidth(overlayBounds) - modalWidth) / 2.0),
                                                            floor((NSHeight(overlayBounds) - modalHeight) / 2.0),
                                                            modalWidth,
                                                            modalHeight)];
  modal.wantsLayer = YES;
  modal.layer.backgroundColor = NSColor.whiteColor.CGColor;
  modal.layer.cornerRadius = 14.0;
  modal.layer.masksToBounds = YES;
  [overlay addSubview:modal];
  self.profileSelectionModal = modal;

  NSTextField* title = [NSTextField labelWithString:@"Import from browser"];
  title.font = BrowserImportSansFont(23, NSFontWeightSemibold);
  title.textColor = BrowserImportLightPrimaryTextColor();
  title.lineBreakMode = NSLineBreakByTruncatingTail;
  title.frame = NSMakeRect(28, 27, 396, 30);
  [modal addSubview:title];
  self.profileSelectionTitle = title;

  NSTextField* subtitle = [NSTextField labelWithString:@""];
  subtitle.font = BrowserImportSansFont(14, NSFontWeightRegular);
  subtitle.textColor = BrowserImportLightSecondaryTextColor();
  subtitle.lineBreakMode = NSLineBreakByTruncatingTail;
  subtitle.frame = NSMakeRect(28, 60, 396, 22);
  [modal addSubview:subtitle];
  self.profileSelectionSubtitle = subtitle;

  NSScrollView* scroll = [[NSScrollView alloc] initWithFrame:NSMakeRect(28, 95, 396, 240)];
  scroll.drawsBackground = NO;
  scroll.hasVerticalScroller = YES;
  scroll.autohidesScrollers = YES;
  scroll.borderType = NSNoBorder;
  [modal addSubview:scroll];

  FlippedView* list = [[FlippedView alloc] initWithFrame:NSMakeRect(0, 0, 380, 240)];
  list.wantsLayer = YES;
  list.layer.backgroundColor = NSColor.clearColor.CGColor;
  scroll.documentView = list;
  self.profileSelectionList = list;

  NSButton* doneButton = [NSButton buttonWithTitle:@"Done ↩" target:self action:@selector(hideProfileSelection:)];
  doneButton.bordered = NO;
  doneButton.keyEquivalent = @"\r";
  doneButton.font = BrowserImportSansFont(14.5, NSFontWeightSemibold);
  doneButton.wantsLayer = YES;
  doneButton.layer.cornerRadius = 8.0;
  doneButton.layer.backgroundColor = HexColor(0x242424).CGColor;
  doneButton.contentTintColor = NSColor.whiteColor;
  doneButton.frame = NSMakeRect(343, 354, 82, 38);
  AdjustTrailingReturnGlyphForButton(doneButton, -1.0);
  [modal addSubview:doneButton];
}

- (void)centerProfileSelectionModal {
  if (!self.profileSelectionOverlay || !self.profileSelectionModal) return;
  NSRect frame = self.profileSelectionModal.frame;
  NSRect bounds = self.profileSelectionOverlay.bounds;
  frame.origin.x = floor((NSWidth(bounds) - NSWidth(frame)) / 2.0);
  frame.origin.y = floor((NSHeight(bounds) - NSHeight(frame)) / 2.0);
  self.profileSelectionModal.frame = frame;
}

- (void)showProfileSelection:(id)sender {
  NSString* browserId = objc_getAssociatedObject(sender, kBrowserImportBrowserIdKey);
  if (browserId.length == 0) return;
  if ([browserId isEqualToString:@"arc"]) {
    [self setBrowserId:browserId selected:YES];
    return;
  }
  if (![self.selectedBrowserIdSet containsObject:browserId]) {
    [self setBrowserId:browserId selected:YES];
    return;
  }
  [self setBrowserId:browserId selected:YES];
  self.profileSelectionBrowserId = browserId;

  NSString* browserName = self.browserNames[browserId] ?: @"Browser";
  self.profileSelectionTitle.stringValue = [NSString stringWithFormat:@"Import from %@", browserName];
  self.profileSelectionSubtitle.stringValue = [NSString stringWithFormat:@"Choose which profiles to bring into %@.", self.targetAppName ?: @"Radius"];

  for (NSView* subview in [self.profileSelectionList.subviews copy]) {
    [subview removeFromSuperview];
  }
  [self.profileSelectionCheckboxes removeAllObjects];

  NSArray<NSDictionary*>* profiles = self.browserProfiles[browserId] ? self.browserProfiles[browserId] : @[];
  const CGFloat rowWidth = 380.0;
  const CGFloat rowHeight = 58.0;
  const CGFloat rowGap = 10.0;
  CGFloat docHeight = MAX(240.0, profiles.count * (rowHeight + rowGap) - rowGap);
  self.profileSelectionList.frame = NSMakeRect(0, 0, rowWidth, docHeight);
  NSSet<NSString*>* selectedProfileIds = self.selectedProfileIdsByBrowser[browserId] ? self.selectedProfileIdsByBrowser[browserId] : [NSSet set];

  for (NSUInteger index = 0; index < profiles.count; index++) {
    NSDictionary* profile = profiles[index];
    NSString* profileId = NativeString(DictionaryValue(profile, @"id"), @"");
    NSString* profileName = NativeString(DictionaryValue(profile, @"name"), @"Profile");
    NSString* profileDetail = NativeString(DictionaryValue(profile, @"detail"), @"");
    CGFloat y = index * (rowHeight + rowGap);

    NSButton* row = [[NSButton alloc] initWithFrame:NSMakeRect(0, y, rowWidth, rowHeight)];
    row.title = @"";
    row.bordered = NO;
    row.focusRingType = NSFocusRingTypeNone;
    [row setButtonType:NSButtonTypeMomentaryChange];
    row.target = self;
    row.action = @selector(toggleProfileSelection:);
    row.wantsLayer = YES;
    row.layer.backgroundColor = HexColor(0xF5F5F6).CGColor;
    row.layer.cornerRadius = 12.0;
    objc_setAssociatedObject(row, "browserId", browserId, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    objc_setAssociatedObject(row, "profileId", profileId, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [self.profileSelectionList addSubview:row];

    NSButton* checkbox = [NSButton checkboxWithTitle:@"" target:self action:@selector(toggleProfileSelection:)];
    checkbox.frame = NSMakeRect(16, 17, 24, 24);
    checkbox.state = [selectedProfileIds containsObject:profileId] ? NSControlStateValueOn : NSControlStateValueOff;
    if (@available(macOS 11.0, *)) {
      checkbox.contentTintColor = NSColor.blackColor;
    }
    objc_setAssociatedObject(checkbox, "browserId", browserId, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    objc_setAssociatedObject(checkbox, "profileId", profileId, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [row addSubview:checkbox];
    if (profileId.length > 0) self.profileSelectionCheckboxes[profileId] = checkbox;

    NSTextField* nameLabel = [NSTextField labelWithString:profileName];
    nameLabel.font = BrowserImportSansFont(15, NSFontWeightSemibold);
    nameLabel.textColor = BrowserImportLightPrimaryTextColor();
    nameLabel.lineBreakMode = NSLineBreakByTruncatingTail;
    CGFloat nameWidth = profileDetail.length > 0 ? MIN(120.0, MAX(68.0, profileName.length * 8.0)) : 300.0;
    nameLabel.frame = NSMakeRect(52, 18, nameWidth, 22);
    [row addSubview:nameLabel];

    if (profileDetail.length > 0) {
      NSTextField* detailLabel = [NSTextField labelWithString:profileDetail];
      detailLabel.font = BrowserImportSansFont(14, NSFontWeightRegular);
      detailLabel.textColor = BrowserImportLightSecondaryTextColor();
      detailLabel.lineBreakMode = NSLineBreakByTruncatingTail;
      detailLabel.frame = NSMakeRect(52 + nameWidth + 8, 18, rowWidth - nameWidth - 72, 22);
      [row addSubview:detailLabel];
    }
  }

  [self centerProfileSelectionModal];
  [self showImportOverlay:self.profileSelectionOverlay modal:self.profileSelectionModal animated:YES];
  ClearCustomHoverStateInView(self.profileSelectionOverlay.superview);
}

- (void)hideProfileSelection:(id)sender {
  self.profileSelectionBrowserId = nil;
  [self hideImportOverlay:self.profileSelectionOverlay
                    modal:self.profileSelectionModal
                 animated:YES
               completion:^{}];
}

- (NSString*)overwriteConfirmationDetailForProfileNames:(NSArray<NSString*>*)profileNames
                                          targetAppName:(NSString*)targetAppName {
  NSMutableArray<NSString*>* cleanedNames = [NSMutableArray array];
  for (NSString* name in profileNames) {
    if (![name isKindOfClass:[NSString class]]) continue;
    NSString* trimmed = [name stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (trimmed.length > 0 && ![cleanedNames containsObject:trimmed]) {
      [cleanedNames addObject:trimmed];
    }
  }

  NSString* appName = targetAppName.length > 0 ? targetAppName : (self.targetAppName ?: @"Radius");
  NSString* plural = cleanedNames.count == 1 ? @"profile" : @"profiles";
  NSString* nameList = @"that name";
  if (cleanedNames.count == 1) {
    nameList = [NSString stringWithFormat:@"\"%@\"", cleanedNames.firstObject];
  } else if (cleanedNames.count > 1 && cleanedNames.count <= 3) {
    NSMutableArray<NSString*>* quoted = [NSMutableArray array];
    for (NSString* name in cleanedNames) {
      [quoted addObject:[NSString stringWithFormat:@"\"%@\"", name]];
    }
    nameList = [quoted componentsJoinedByString:@", "];
  } else if (cleanedNames.count > 3) {
    nameList = [NSString stringWithFormat:@"\"%@\", \"%@\", \"%@\", and %lu more",
      cleanedNames[0],
      cleanedNames[1],
      cleanedNames[2],
      (unsigned long)(cleanedNames.count - 3)];
  }

  return [NSString stringWithFormat:@"%@ already has %@ named %@. Overwrite replaces the old %@ after import succeeds. Add New Profile keeps both.",
    appName,
    plural,
    nameList,
    plural];
}

- (void)addNewProfileFromOverwriteConfirmation:(id)sender {
  self.overwriteConfirmationAccepted = NO;
  [self hideImportOverlay:self.overwriteConfirmationOverlay
                    modal:self.overwriteConfirmationOverlay.subviews.firstObject
                 animated:YES
               completion:^{
                 [NSApp stopModalWithCode:NSModalResponseCancel];
               }];
}

- (void)confirmOverwriteConfirmation:(id)sender {
  self.overwriteConfirmationAccepted = YES;
  [self hideImportOverlay:self.overwriteConfirmationOverlay
                    modal:self.overwriteConfirmationOverlay.subviews.firstObject
                 animated:YES
               completion:^{
                 [NSApp stopModalWithCode:NSModalResponseOK];
               }];
}

- (BOOL)showOverwriteConfirmationWithProfileNames:(NSArray<NSString*>*)profileNames
                                          inPanel:(NSPanel*)panel
                                    targetAppName:(NSString*)targetAppName {
  if (!panel.contentView) return NO;

  [self.overwriteConfirmationOverlay removeFromSuperview];
  self.overwriteConfirmationOverlay = nil;
  self.overwriteConfirmationAccepted = NO;


  NSView* parentView = panel.contentView;
  ClearCustomHoverStateInView(parentView);

  ModalScrimView* overlay = [[ModalScrimView alloc] initWithFrame:parentView.bounds];
  overlay.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  overlay.wantsLayer = YES;
  overlay.layer.backgroundColor = [[NSColor blackColor] colorWithAlphaComponent:0.30].CGColor;
  overlay.hidden = YES;
  [parentView addSubview:overlay positioned:NSWindowAbove relativeTo:nil];
  self.overwriteConfirmationOverlay = overlay;
  ClearCustomHoverStateInView(parentView);

  const CGFloat modalWidth = 456.0;
  const CGFloat modalHeight = 260.0;
  FlippedView* modal = [[FlippedView alloc] initWithFrame:NSMakeRect(
                                                            floor((NSWidth(overlay.bounds) - modalWidth) / 2.0),
                                                            floor((NSHeight(overlay.bounds) - modalHeight) / 2.0),
                                                            modalWidth,
                                                            modalHeight)];
  modal.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
  modal.wantsLayer = YES;
  modal.layer.backgroundColor = NSColor.whiteColor.CGColor;
  modal.layer.cornerRadius = 14.0;
  modal.layer.masksToBounds = YES;
  [overlay addSubview:modal];

  NSTextField* title = [NSTextField labelWithString:@"Overwrite existing profile?"];
  title.font = BrowserImportSansFont(23, NSFontWeightSemibold);
  title.textColor = BrowserImportLightPrimaryTextColor();
  title.lineBreakMode = NSLineBreakByTruncatingTail;
  title.frame = NSMakeRect(28, 28, modalWidth - 56, 30);
  [modal addSubview:title];

  NSTextField* detail = [NSTextField wrappingLabelWithString:[self overwriteConfirmationDetailForProfileNames:profileNames
                                                                                                targetAppName:targetAppName]];
  detail.font = BrowserImportSansFont(14, NSFontWeightRegular);
  detail.textColor = BrowserImportLightSecondaryTextColor();
  detail.preferredMaxLayoutWidth = modalWidth - 56;
  detail.frame = NSMakeRect(28, 77, modalWidth - 56, 86);
  [modal addSubview:detail];

  const CGFloat overwriteButtonWidth = 112.0;
  const CGFloat addNewButtonWidth = 148.0;
  const CGFloat buttonGap = 8.0;
  const CGFloat buttonY = modalHeight - 66.0;
  const CGFloat overwriteButtonX = modalWidth - 28.0 - overwriteButtonWidth;
  const CGFloat addNewButtonX = overwriteButtonX - buttonGap - addNewButtonWidth;

  NSButton* addNewButton = [NSButton buttonWithTitle:@"Add New Profile" target:self action:@selector(addNewProfileFromOverwriteConfirmation:)];
  addNewButton.bordered = NO;
  addNewButton.font = BrowserImportSansFont(14.5, NSFontWeightMedium);
  addNewButton.wantsLayer = YES;
  addNewButton.layer.cornerRadius = 8.0;
  addNewButton.layer.backgroundColor = HexColor(0xE8E8ED).CGColor;
  addNewButton.contentTintColor = BrowserImportLightSecondaryTextColor();
  addNewButton.frame = NSMakeRect(addNewButtonX, buttonY, addNewButtonWidth, 38);
  [modal addSubview:addNewButton];

  NSButton* overwriteButton = [NSButton buttonWithTitle:@"Overwrite" target:self action:@selector(confirmOverwriteConfirmation:)];
  overwriteButton.bordered = NO;
  overwriteButton.font = BrowserImportSansFont(14.5, NSFontWeightSemibold);
  overwriteButton.wantsLayer = YES;
  overwriteButton.layer.cornerRadius = 8.0;
  overwriteButton.layer.backgroundColor = HexColor(0x242424).CGColor;
  overwriteButton.contentTintColor = NSColor.whiteColor;
  overwriteButton.frame = NSMakeRect(overwriteButtonX, buttonY, overwriteButtonWidth, 38);
  [modal addSubview:overwriteButton];

  [self showImportOverlay:overlay modal:modal animated:YES];
  [panel makeKeyAndOrderFront:nil];
  NSModalResponse response = [self runModalForImportWindow:panel];
  BOOL accepted = response == NSModalResponseOK && self.overwriteConfirmationAccepted;
  [overlay removeFromSuperview];
  if (self.overwriteConfirmationOverlay == overlay) {
    self.overwriteConfirmationOverlay = nil;
  }
  self.overwriteConfirmationAccepted = NO;
  return accepted;
}

- (void)toggleProfileSelection:(id)sender {
  NSString* browserId = objc_getAssociatedObject(sender, "browserId");
  NSString* profileId = objc_getAssociatedObject(sender, "profileId");
  if (browserId.length == 0 || profileId.length == 0) return;

  NSMutableSet<NSString*>* selectedProfileIds = self.selectedProfileIdsByBrowser[browserId];
  if (!selectedProfileIds) {
    selectedProfileIds = [NSMutableSet set];
    self.selectedProfileIdsByBrowser[browserId] = selectedProfileIds;
  }
  if ([selectedProfileIds containsObject:profileId]) {
    [selectedProfileIds removeObject:profileId];
  } else {
    [selectedProfileIds addObject:profileId];
  }

  NSButton* checkbox = self.profileSelectionCheckboxes[profileId];
  checkbox.state = [selectedProfileIds containsObject:profileId] ? NSControlStateValueOn : NSControlStateValueOff;
  checkbox.needsDisplay = YES;
  [self updateProfileButtonForBrowserId:browserId];
  [self updateNextButtonState];
}
