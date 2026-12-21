- (NSArray<NSDictionary*>*)arcProfiles {
  return self.browserProfiles[@"arc"] ?: @[];
}

- (NSArray<NSDictionary*>*)selectedArcProfilesInOrder {
  NSArray<NSDictionary*>* profiles = [self arcProfiles];
  NSSet<NSString*>* selectedIds = self.selectedProfileIdsByBrowser[@"arc"] ?: [NSSet set];
  NSMutableArray<NSDictionary*>* selectedProfiles = [NSMutableArray array];
  for (NSDictionary* profile in profiles) {
    NSString* profileId = NativeString(DictionaryValue(profile, @"id"), @"");
    if (profileId.length > 0 && [selectedIds containsObject:profileId]) {
      [selectedProfiles addObject:profile];
    }
  }
  return selectedProfiles;
}

- (void)addTrafficDotToView:(NSView*)view x:(CGFloat)x color:(NSColor*)color {
  NSView* dot = [[NSView alloc] initWithFrame:NSMakeRect(x, 17.0, 11.0, 11.0)];
  dot.wantsLayer = YES;
  dot.layer.cornerRadius = 5.5;
  dot.layer.backgroundColor = color.CGColor;
  [view addSubview:dot];
}

- (void)addShortcutTileToView:(NSView*)view
                         item:(NSDictionary*)item
                        frame:(NSRect)frame {
  NSView* tile = [[NSView alloc] initWithFrame:frame];
  tile.wantsLayer = YES;
  tile.layer.backgroundColor = HexColor(0xF0F0F1).CGColor;
  tile.layer.cornerRadius = 7.0;
  [view addSubview:tile];

  NSString* faviconDataUrl = NativeString(DictionaryValue(item, @"faviconDataUrl"), @"");
  NSImage* faviconImage = [self imageFromDataUrl:faviconDataUrl];
  if (faviconImage) {
    CGFloat iconSize = 18.0;
    NSImageView* imageView = [[NSImageView alloc] initWithFrame:NSMakeRect((frame.size.width - iconSize) / 2.0,
                                                                  (frame.size.height - iconSize) / 2.0,
                                                                  iconSize,
                                                                  iconSize)];
    imageView.image = faviconImage;
    imageView.imageScaling = NSImageScaleProportionallyUpOrDown;
    imageView.wantsLayer = YES;
    imageView.layer.minificationFilter = kCAFilterTrilinear;
    imageView.layer.magnificationFilter = kCAFilterLinear;
    [tile addSubview:imageView];
    return;
  }

  NSString* title = NativeString(DictionaryValue(item, @"title"), @"");
  NSString* fallbackText = title.length > 0 ? [[title substringToIndex:1] uppercaseString] : @"•";
  NSTextField* label = [NSTextField labelWithString:fallbackText];
  label.font = BrowserImportSansFont(15.0, NSFontWeightSemibold);
  label.textColor = HexColor(0x4C4C4E);
  label.alignment = NSTextAlignmentCenter;
  label.frame = NSMakeRect(0, (frame.size.height - 20.0) / 2.0, frame.size.width, 20.0);
  [tile addSubview:label];
}

- (void)addArcSidebarTabRowToView:(NSView*)view
                             item:(NSDictionary*)item
                            frame:(NSRect)frame
                        textColor:(NSColor*)textColor {
  NSString* title = NativeString(DictionaryValue(item, @"title"), @"Site");
  NSString* domain = NativeString(DictionaryValue(item, @"domain"), @"");

  NSView* row = [[NSView alloc] initWithFrame:frame];
  row.wantsLayer = YES;
  row.layer.cornerRadius = 7.0;
  row.layer.backgroundColor = NSColor.clearColor.CGColor;
  [view addSubview:row];

  NSString* faviconDataUrl = NativeString(DictionaryValue(item, @"faviconDataUrl"), @"");
  NSImage* faviconImage = [self imageFromDataUrl:faviconDataUrl];
  if (faviconImage) {
    NSImageView* imageView = [[NSImageView alloc] initWithFrame:NSMakeRect(7.0, 7.0, 18.0, 18.0)];
    imageView.image = faviconImage;
    imageView.imageScaling = NSImageScaleProportionallyUpOrDown;
    imageView.wantsLayer = YES;
    imageView.layer.minificationFilter = kCAFilterTrilinear;
    imageView.layer.magnificationFilter = kCAFilterLinear;
    [row addSubview:imageView];
  } else {
    NSTextField* fallback = [NSTextField labelWithString:title.length > 0 ? [[title substringToIndex:1] uppercaseString] : @"•"];
    fallback.font = BrowserImportSansFont(12.0, NSFontWeightSemibold);
    fallback.textColor = textColor ?: HexColor(0x6A3B50);
    fallback.alignment = NSTextAlignmentCenter;
    fallback.frame = NSMakeRect(7.0, 7.0, 18.0, 18.0);
    [row addSubview:fallback];
  }

  NSTextField* titleLabel = [NSTextField labelWithString:title];
  titleLabel.font = BrowserImportSansFont(12.5, NSFontWeightSemibold);
  titleLabel.textColor = textColor ?: HexColor(0x5F3850);
  titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
  titleLabel.frame = NSMakeRect(34.0, 3.0, frame.size.width - 42.0, 16.0);
  [row addSubview:titleLabel];

  if (domain.length > 0) {
    NSTextField* domainLabel = [NSTextField labelWithString:domain];
    domainLabel.font = BrowserImportSansFont(10.5, NSFontWeightRegular);
    domainLabel.textColor = [(textColor ?: HexColor(0x5F3850)) colorWithAlphaComponent:0.68];
    domainLabel.lineBreakMode = NSLineBreakByTruncatingTail;
    domainLabel.frame = NSMakeRect(34.0, 17.0, frame.size.width - 42.0, 14.0);
    [row addSubview:domainLabel];
  }
}

- (NSImage*)imageFromDataUrl:(NSString*)dataUrl {
  if (dataUrl.length == 0) return nil;
  NSString* base64 = dataUrl;
  NSRange commaRange = [dataUrl rangeOfString:@","];
  if (commaRange.location != NSNotFound) {
    base64 = [dataUrl substringFromIndex:commaRange.location + 1];
  }
  NSData* data = [[NSData alloc] initWithBase64EncodedString:base64 options:NSDataBase64DecodingIgnoreUnknownCharacters];
  NSImage* image = data ? [[NSImage alloc] initWithData:data] : nil;
  return [self imageByTrimmingTransparentPadding:image];
}

- (NSImage*)imageByTrimmingTransparentPadding:(NSImage*)image {
  if (!image) return nil;

  CGImageRef cgImage = [image CGImageForProposedRect:NULL context:nil hints:nil];
  if (!cgImage) return image;

  size_t width = CGImageGetWidth(cgImage);
  size_t height = CGImageGetHeight(cgImage);
  if (width == 0 || height == 0) return image;

  size_t bytesPerPixel = 4;
  size_t bytesPerRow = width * bytesPerPixel;
  NSMutableData* pixelData = [NSMutableData dataWithLength:height * bytesPerRow];
  CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
  CGBitmapInfo bitmapInfo = kCGBitmapByteOrder32Big | (CGBitmapInfo)kCGImageAlphaPremultipliedLast;
  CGContextRef context = CGBitmapContextCreate(pixelData.mutableBytes,
    width,
    height,
    8,
    bytesPerRow,
    colorSpace,
    bitmapInfo);
  CGColorSpaceRelease(colorSpace);
  if (!context) return image;

  CGContextClearRect(context, CGRectMake(0, 0, width, height));
  CGContextDrawImage(context, CGRectMake(0, 0, width, height), cgImage);

  UInt8* pixels = (UInt8*)pixelData.mutableBytes;
  NSInteger minX = (NSInteger)width;
  NSInteger minY = (NSInteger)height;
  NSInteger maxX = -1;
  NSInteger maxY = -1;
  for (NSInteger y = 0; y < (NSInteger)height; y++) {
    for (NSInteger x = 0; x < (NSInteger)width; x++) {
      UInt8 alpha = pixels[y * (NSInteger)bytesPerRow + x * (NSInteger)bytesPerPixel + 3];
      if (alpha <= 10) continue;
      minX = MIN(minX, x);
      minY = MIN(minY, y);
      maxX = MAX(maxX, x);
      maxY = MAX(maxY, y);
    }
  }
  CGContextRelease(context);

  if (maxX < minX || maxY < minY) return image;
  NSInteger padding = MAX(1, (NSInteger)round(MIN(width, height) * 0.03));
  minX = MAX(0, minX - padding);
  minY = MAX(0, minY - padding);
  maxX = MIN((NSInteger)width - 1, maxX + padding);
  maxY = MIN((NSInteger)height - 1, maxY + padding);

  CGRect cropRect = CGRectMake(minX, minY, maxX - minX + 1, maxY - minY + 1);
  if (cropRect.size.width >= width - 1 && cropRect.size.height >= height - 1) return image;

  CGImageRef croppedImage = CGImageCreateWithImageInRect(cgImage, cropRect);
  if (!croppedImage) return image;
  NSImage* trimmedImage = [[NSImage alloc] initWithCGImage:croppedImage
                                                      size:NSMakeSize(CGImageGetWidth(croppedImage), CGImageGetHeight(croppedImage))];
  CGImageRelease(croppedImage);
  return trimmedImage ?: image;
}

- (FlippedView*)arcBrowserPreviewWindowWithFrame:(NSRect)frame
                                           title:(NSString*)title
                                    previewItems:(NSArray<NSDictionary*>*)previewItems
                                     folderNames:(NSArray<NSString*>*)folderNames
                                     isPopulated:(BOOL)isPopulated
                                       isSubdued:(BOOL)isSubdued {
  FlippedView* windowView = [[FlippedView alloc] initWithFrame:frame];
  windowView.wantsLayer = YES;
  windowView.layer.backgroundColor = [[NSColor whiteColor] colorWithAlphaComponent:isSubdued ? 0.52 : 0.98].CGColor;
  windowView.layer.cornerRadius = 8.0;
  windowView.layer.borderWidth = 1.0;
  windowView.layer.borderColor = HexColor(0xE4E4E6).CGColor;
  windowView.layer.shadowColor = NSColor.blackColor.CGColor;
  windowView.layer.shadowOpacity = isSubdued ? 0.04 : 0.08;
  windowView.layer.shadowRadius = isSubdued ? 8.0 : 15.0;
  windowView.layer.shadowOffset = NSMakeSize(0, -4);

  const CGFloat sidebarWidth = 230.0;
  FlippedView* sidebar = [[FlippedView alloc] initWithFrame:NSMakeRect(0, 0, sidebarWidth, frame.size.height)];
  sidebar.wantsLayer = YES;
  sidebar.layer.backgroundColor = [[NSColor colorWithWhite:0.98 alpha:1.0] colorWithAlphaComponent:isSubdued ? 0.56 : 0.96].CGColor;
  sidebar.layer.cornerRadius = 8.0;
  [windowView addSubview:sidebar];

  FlippedView* page = [[FlippedView alloc] initWithFrame:NSMakeRect(sidebarWidth, 5.0, frame.size.width - sidebarWidth, frame.size.height - 10.0)];
  page.wantsLayer = YES;
  page.layer.backgroundColor = [[NSColor whiteColor] colorWithAlphaComponent:isSubdued ? 0.62 : 0.96].CGColor;
  page.layer.cornerRadius = 7.0;
  page.layer.borderColor = HexColor(0xE9E9EB).CGColor;
  page.layer.borderWidth = 1.0;
  [windowView addSubview:page];

  [self addTrafficDotToView:sidebar x:16.0 color:HexColor(0xFF453A)];
  [self addTrafficDotToView:sidebar x:34.0 color:HexColor(0xFFD60A)];
  [self addTrafficDotToView:sidebar x:52.0 color:HexColor(0x32D74B)];

  if (isPopulated) {
    NSTextField* titleLabel = [NSTextField labelWithString:title.length > 0 ? title : @"Arc Space"];
    titleLabel.font = BrowserImportSansFont(13.5, NSFontWeightSemibold);
    titleLabel.textColor = HexColor(0x4C4C4E);
    titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
    titleLabel.frame = NSMakeRect(74.0, 15.0, 140.0, 20.0);
    [sidebar addSubview:titleLabel];

    const CGFloat tileSize = 42.0;
    const CGFloat tileGap = 9.0;
    for (NSUInteger index = 0; index < MIN(previewItems.count, 9); index++) {
      NSUInteger column = index % 4;
      NSUInteger row = index / 4;
      NSDictionary* previewItem = previewItems[index];
      CGFloat x = 16.0 + column * (tileSize + tileGap);
      CGFloat y = 53.0 + row * (tileSize + tileGap);
      [self addShortcutTileToView:sidebar
                             item:previewItem
                            frame:NSMakeRect(x, y, tileSize, tileSize)];
    }

    NSString* folderName = folderNames.count > 0 ? NativeString(folderNames.firstObject, @"Imported From Arc") : @"Imported From Arc";
    NSView* folderRow = [[NSView alloc] initWithFrame:NSMakeRect(16.0, 214.0, 204.0, 30.0)];
    folderRow.wantsLayer = YES;
    folderRow.layer.cornerRadius = 7.0;
    folderRow.layer.backgroundColor = HexColor(0xF1F1F2).CGColor;
    [sidebar addSubview:folderRow];

    NSImageView* folderIcon = [[NSImageView alloc] initWithFrame:NSMakeRect(11.0, 7.0, 16.0, 16.0)];
    if (@available(macOS 11.0, *)) {
      folderIcon.image = [NSImage imageWithSystemSymbolName:@"folder.fill" accessibilityDescription:@"Folder"];
      folderIcon.contentTintColor = HexColor(0x87909A);
    }
    folderIcon.imageScaling = NSImageScaleProportionallyUpOrDown;
    [folderRow addSubview:folderIcon];

    NSTextField* folderLabel = [NSTextField labelWithString:folderName];
    folderLabel.font = BrowserImportSansFont(12.0, NSFontWeightSemibold);
    folderLabel.textColor = HexColor(0x626266);
    folderLabel.lineBreakMode = NSLineBreakByTruncatingTail;
    folderLabel.frame = NSMakeRect(36.0, 7.0, 158.0, 17.0);
    [folderRow addSubview:folderLabel];
  }

  return windowView;
}

- (void)renderArcSpacesPreview {
  if (!self.arcSpacesPreviewContainer) return;
  for (NSView* subview in [self.arcSpacesPreviewContainer.subviews copy]) {
    [subview removeFromSuperview];
  }

  NSArray<NSDictionary*>* selectedProfiles = [self selectedArcProfilesInOrder];
  BOOL hasSelection = selectedProfiles.count > 0;
  if (selectedProfiles.count > 1) {
    FlippedView* backWindow = [self arcBrowserPreviewWindowWithFrame:NSMakeRect(120.0, 52.0, 398.0, 467.0)
                                                               title:@""
                                                        previewItems:@[]
                                                         folderNames:@[]
                                                         isPopulated:NO
                                                           isSubdued:YES];
    [self.arcSpacesPreviewContainer addSubview:backWindow];
  }

  NSString* title = @"";
  NSArray<NSDictionary*>* previewItems = @[];
  NSArray<NSString*>* folderNames = @[];
  if (hasSelection) {
    NSDictionary* selectedProfile = selectedProfiles.firstObject;
    title = NativeString(DictionaryValue(selectedProfile, @"name"), @"Arc Space");
    previewItems = NativeArray(DictionaryValue(selectedProfile, @"previewItems")) ?: @[];
    folderNames = NativeArray(DictionaryValue(selectedProfile, @"folderNames")) ?: @[];
  }
  FlippedView* frontWindow = [self arcBrowserPreviewWindowWithFrame:NSMakeRect(50.0, 82.0, 398.0, 467.0)
                                                              title:title
                                                       previewItems:previewItems
                                                        folderNames:folderNames
                                                        isPopulated:hasSelection
                                                          isSubdued:NO];
  [self.arcSpacesPreviewContainer addSubview:frontWindow];
}

- (void)updateArcSpacesSelectionUI {
  NSSet<NSString*>* selectedIds = self.selectedProfileIdsByBrowser[@"arc"] ?: [NSSet set];
  for (NSString* profileId in self.arcSpaceCheckboxes) {
    NSButton* checkbox = self.arcSpaceCheckboxes[profileId];
    checkbox.state = [selectedIds containsObject:profileId] ? NSControlStateValueOn : NSControlStateValueOff;
    checkbox.needsDisplay = YES;
  }

  BOOL hasSelection = selectedIds.count > 0;
  self.arcSpacesImportButton.enabled = hasSelection;
  self.arcSpacesImportButton.alphaValue = hasSelection ? 1.0 : 0.42;
  [self updateProfileButtonForBrowserId:@"arc"];
  [self updateNextButtonState];
  [self renderArcSpacesPreview];
}

- (void)installArcSpacesViewInView:(FlippedView*)parentView targetAppName:(NSString*)targetAppName {
  self.targetAppName = targetAppName.length > 0 ? targetAppName : @"Radius";
  const CGFloat contentX = 34.0;

  NSTextField* title = [NSTextField labelWithString:BrowserImportDisplayTitleText(@"Select spaces to import")];
  title.font = BrowserImportDisplayTitleFont(25.0, NSFontWeightSemibold);
  title.textColor = BrowserImportLightPrimaryTextColor();
  title.frame = NSMakeRect(contentX, 58.0, 480.0, 34.0);
  [parentView addSubview:title];

  NSString* subtitleText = [NSString stringWithFormat:@"Bring Arc spaces, tabs, and folders into %@.", self.targetAppName ?: @"Radius"];
  NSTextField* subtitle = [NSTextField labelWithString:subtitleText];
  subtitle.font = BrowserImportSansFont(15.0, NSFontWeightRegular);
  subtitle.textColor = BrowserImportLightSecondaryTextColor();
  subtitle.lineBreakMode = NSLineBreakByTruncatingTail;
  subtitle.frame = NSMakeRect(contentX, 111.0, 470.0, 22.0);
  [parentView addSubview:subtitle];

  FlippedView* list = [[FlippedView alloc] initWithFrame:NSMakeRect(contentX, 148.0, 300.0, 170.0)];
  list.wantsLayer = YES;
  list.layer.backgroundColor = NSColor.clearColor.CGColor;
  [parentView addSubview:list];
  self.arcSpacesList = list;

  NSArray<NSDictionary*>* profiles = [self arcProfiles];
  for (NSUInteger index = 0; index < profiles.count; index++) {
    NSDictionary* profile = profiles[index];
    NSString* profileId = NativeString(DictionaryValue(profile, @"id"), @"");
    NSString* profileName = NativeString(DictionaryValue(profile, @"name"), @"Space");
    NSButton* checkbox = [NSButton checkboxWithTitle:profileName target:self action:@selector(toggleArcSpaceSelection:)];
    checkbox.frame = NSMakeRect(0.0, index * 34.0, 260.0, 30.0);
    checkbox.controlSize = NSControlSizeLarge;
    checkbox.font = BrowserImportSansFont(14.5, NSFontWeightSemibold);
    checkbox.attributedTitle = [[NSAttributedString alloc] initWithString:profileName
                                                               attributes:@{
                                                                 NSFontAttributeName : BrowserImportSansFont(14.5, NSFontWeightSemibold),
                                                                 NSForegroundColorAttributeName : HexColor(0x6F6F72),
                                                               }];
    checkbox.contentTintColor = BrowserImportLightPrimaryTextColor();
    objc_setAssociatedObject(checkbox, "profileId", profileId, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [list addSubview:checkbox];
    if (profileId.length > 0) self.arcSpaceCheckboxes[profileId] = checkbox;
  }

  FlippedView* previewContainer = [[FlippedView alloc] initWithFrame:NSMakeRect(500.0, 0.0, 440.0, 545.0)];
  previewContainer.autoresizingMask = NSViewHeightSizable | NSViewMinXMargin;
  previewContainer.wantsLayer = YES;
  previewContainer.layer.backgroundColor = NSColor.clearColor.CGColor;
  [parentView addSubview:previewContainer];
  self.arcSpacesPreviewContainer = previewContainer;

  NSButton* skipButton = [NSButton buttonWithTitle:@"Skip" target:self action:@selector(arcSpacesSkip:)];
  skipButton.bordered = NO;
  skipButton.font = BrowserImportSansFont(13, NSFontWeightMedium);
  skipButton.wantsLayer = YES;
  skipButton.layer.cornerRadius = 9.0;
  skipButton.layer.backgroundColor = HexColor(0xE8E8EA).CGColor;
  skipButton.contentTintColor = BrowserImportLightSecondaryTextColor();
  skipButton.frame = NSMakeRect(contentX, 477.0, 58.0, 38.0);
  [parentView addSubview:skipButton];

  NSButton* backButton = [NSButton buttonWithTitle:@"Import from another browser" target:self action:@selector(arcSpacesBack:)];
  backButton.bordered = NO;
  backButton.font = BrowserImportSansFont(13, NSFontWeightMedium);
  backButton.wantsLayer = YES;
  backButton.layer.cornerRadius = 9.0;
  backButton.layer.borderWidth = 1.0;
  backButton.layer.borderColor = HexColor(0xE3E3E5).CGColor;
  backButton.layer.backgroundColor = NSColor.whiteColor.CGColor;
  backButton.contentTintColor = BrowserImportLightSecondaryTextColor();
  backButton.frame = NSMakeRect(contentX + 66.0, 477.0, 214.0, 38.0);
  [parentView addSubview:backButton];

  NSButton* importButton = [NSButton buttonWithTitle:@"Import ↩" target:self action:@selector(arcSpacesImport:)];
  importButton.bordered = NO;
  importButton.font = BrowserImportSansFont(14.5, NSFontWeightSemibold);
  importButton.wantsLayer = YES;
  importButton.layer.cornerRadius = 8.0;
  importButton.layer.backgroundColor = HexColor(0x242424).CGColor;
  importButton.contentTintColor = NSColor.whiteColor;
  importButton.keyEquivalent = @"\r";
  importButton.frame = NSMakeRect(430.0, 477.0, 91.0, 38.0);
  AdjustTrailingReturnGlyphForButton(importButton, -1.0);
  self.arcSpacesImportButton = importButton;
  [parentView addSubview:importButton];
  [self updateArcSpacesSelectionUI];
}

- (void)showArcSpacesSelectionScreen {
  if (!self.arcSpacesSelectionPrepared) {
    NSMutableSet<NSString*>* selectedIds = self.selectedProfileIdsByBrowser[@"arc"];
    if (!selectedIds) {
      selectedIds = [NSMutableSet set];
      self.selectedProfileIdsByBrowser[@"arc"] = selectedIds;
    }
    for (NSDictionary* profile in [self arcProfiles]) {
      NSString* profileId = NativeString(DictionaryValue(profile, @"id"), @"");
      if (profileId.length > 0) {
        [selectedIds addObject:profileId];
      }
    }
    self.arcSpacesSelectionPrepared = YES;
  }
  [self showImportStepView:self.arcSpacesContent direction:1.0 animated:YES];
  [self updateArcSpacesSelectionUI];
}

- (void)toggleArcSpaceSelection:(id)sender {
  NSString* profileId = objc_getAssociatedObject(sender, "profileId");
  if (profileId.length == 0) return;
  NSMutableSet<NSString*>* selectedIds = self.selectedProfileIdsByBrowser[@"arc"];
  if (!selectedIds) {
    selectedIds = [NSMutableSet set];
    self.selectedProfileIdsByBrowser[@"arc"] = selectedIds;
  }
  if ([sender respondsToSelector:@selector(state)] && [(NSButton*)sender state] == NSControlStateValueOn) {
    [selectedIds addObject:profileId];
  } else {
    [selectedIds removeObject:profileId];
  }
  [self updateArcSpacesSelectionUI];
}

- (void)arcSpacesImport:(id)sender {
  if ([self.selectedProfileIdsByBrowser[@"arc"] count] == 0) return;
  NSWindow* panel = [sender window];
  [self finishWithResponse:kBrowserImportArcSpacesResponse panel:panel closePanel:NO importPasswords:NO];
}

- (void)arcSpacesBack:(id)sender {
  NSWindow* panel = [sender window];
  [self showImportStepView:self.sourceContent direction:-1.0 animated:YES];
  [self finishWithResponse:kBrowserImportBackResponse panel:panel closePanel:NO importPasswords:NO];
}

- (void)arcSpacesSkip:(id)sender {
  NSWindow* panel = [sender window];
  [self finishWithResponse:NSModalResponseCancel panel:panel closePanel:YES importPasswords:NO];
}
