#define main NuxExistingSuiteMain
#import "nux-settings-components.mm"
#undef main

int main(int argc,char** argv){@autoreleasepool{
  [NSApplication sharedApplication];[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
  setenv("RADIUS_NUX_APPLE_PASSWORDS", "1", 1);
  Require(RadiusNuxLoadExistingPreview(),@"Production preview loads");
  actions=[NSMutableArray array];gNuxCallbackEnv=reinterpret_cast<napi_env>(1);gNuxOnActionRef=reinterpret_cast<napi_ref>(1);
  for(NSString* appearance in @[NSAppearanceNameAqua,NSAppearanceNameDarkAqua])for(NSNumber* width in @[@960,@1180]){@autoreleasepool{
    [actions removeAllObjects];
    RadiusNuxWindowController* c=Controller(NSMakeSize(width.doubleValue,720),appearance);
    [c renderSplashScene];RadiusSettingsOnboardingPage* page=CheckPage(c,@"splash");
    NSTextField* title = (id)ViewsOfClass(page.tutorialGlass, NSTextField.class).firstObject;
    Check([title.accessibilityLabel isEqual:@"Start with Command + L"] && [title.stringValue containsString:@"\uFFFC"] &&
            page.titleLabel.hidden && page.brandLabel.hidden && page.tutorialKeys.hidesCaption,
      @"Command-L comes first as native keycaps in the glass heading");
    [c.nuxTutorialDemo applyPlaybackFrame:RadiusNuxCommandPaletteIntroFrame(1,NO)];
    [page.tutorialKeys showCue:RadiusNuxCommandPaletteIntroFrame(1,NO)];
    Check(![[c.nuxTutorialDemo.prototypeView valueForKey:@"nativePickerView"]isHidden],@"The first lesson opens the real command palette");
    NSArray* stages = @[ @-1, @0, @1, @2, @5, @7, @9, @12 ];
    for(NSNumber* stage in stages){
      NSInteger beat=stage.integerValue;
      if(beat>=0){c.nuxTutorialStep=beat;[c renderIntroScene];page=CheckPage(c,@"intro");
        NSDictionary* frame=RadiusNuxTutorialFrame(beat,beat==8?1:RadiusNuxTutorialHold(beat),NO);
        [c.nuxTutorialDemo applyPlaybackFrame:frame];[page.tutorialKeys showCue:frame];}
      RadiusSettingsNuxBrowserDemo* demo=c.nuxTutorialDemo;
      for(RadiusNuxExamplePage* webpage in ViewsOfClass(demo,RadiusNuxExamplePage.class)){
        Check(webpage.layer.masksToBounds&&webpage.content.superview==webpage,@"Example content always has its own clipping viewport");
        Check(NSContainsRect(demo.demoCanvas.bounds,webpage.frame),@"The viewport stays inside the browser");
        Check(NSEqualRects(webpage.content.frame,webpage.bounds),@"Unshown/reduced motion uses the final native viewport size");
      }
      if(beat==5){
        NSArray<NSValue*>* frames=[demo.prototypeView valueForKey:@"splitContentFrames"];
        Check(NSEqualRects(demo.projectPage.frame,frames[0].rectValue)&&NSEqualRects(demo.chatView.frame,frames[1].rectValue),
          @"Page and chat exactly match their native split content rectangles");
        Check([(RadiusNuxExamplePage*)demo.projectPage content].githubIcon!=nil,@"GitHub example uses its bundled recognizable icon");
        NSArray<NSView*>* headers = [demo.prototypeView valueForKey:@"nativeSplitHeaderViews"];
        Require(headers.lastObject != nil, @"The tutorial renders a native chat header");
        [headers.lastObject layoutSubtreeIfNeeded];
        NSImageView* chatFavicon = (id)ViewsOfClass(headers.lastObject, NSImageView.class).firstObject;
        Check(chatFavicon.image != nil && NSEqualSizes(chatFavicon.image.size, NSMakeSize(32, 32)),
          @"The chat header loads the same 32-point conversation favicon as the browser");
        for(NSView* view in Descendants(demo.prototypeView))if([NSStringFromClass(view.class)hasSuffix:@".RadiusNativeTabFaviconView"]){
          [view layoutSubtreeIfNeeded];
          for(NSImageView* icon in ViewsOfClass(view,NSImageView.class))
            Check(icon.layer.masksToBounds&&icon.layer.cornerRadius>0,@"Imported split/sidebar favicons use rounded image clipping");
        }
      }
      if (beat == 7) {
        NSTextField* title = (id)ViewsOfClass(page.tutorialGlass, NSTextField.class).firstObject;
        Check([title.accessibilityLabel isEqual:@"Run terminals next to your tabs"], @"The terminal section introduces its action on glass");
      }
      [page layoutSubtreeIfNeeded];
      NSTextField* heading = (id)ViewsOfClass(page.tutorialGlass, NSTextField.class).firstObject;
      if (beat == 0) {
        NSUInteger iconsIndex = [heading.stringValue rangeOfString:@"\uFFFC"].location;
        Check([heading.accessibilityLabel isEqual:@"Search for anything, just like a browser"] &&
                iconsIndex != NSNotFound,
          @"The search title embeds the browser app icons and speaks its full text");
        if (iconsIndex != NSNotFound) {
          NSTextAttachment* icons = [heading.attributedStringValue attribute:NSAttachmentAttributeName
                                                                     atIndex:iconsIndex
                                                              effectiveRange:nil];
          Check(icons.bounds.size.width < 2 * icons.bounds.size.height &&
                  [heading.stringValue containsString:@"\njust like a browser"],
            @"The browser cards form a compact deck beside the second line");
        }
      } else if (beat == -1 || beat == 1 || beat == 5) {
        Check([[heading.stringValue componentsSeparatedByString:@"\uFFFC"] count] == 2,
          @"The shortcut heading displays one inline keycap group");
      } else if (beat == 2 || beat == 7) {
        NSString* firstWord = beat == 2 ? @"Open" : @"Run";
        NSString* prefix = [@"\uFFFC\u00A0" stringByAppendingString:firstWord];
        Check([heading.stringValue hasPrefix:prefix],
          @"The folder and terminal artwork stay inline with the first word");
        if (beat == 2) {
          NSTextAttachment* folder = [heading.attributedStringValue attribute:NSAttachmentAttributeName
                                                                      atIndex:0
                                                               effectiveRange:nil];
          Check([heading.accessibilityLabel isEqual:@"Open your projects"] &&
                  folder.image != nil,
            @"Projects shows the native project-folder artwork");
        }
      } else if (beat == 12) {
        Check([heading.accessibilityLabel isEqual:@"Stay organized with spaces"] &&
                [heading.stringValue isEqual:@"\uFFFC\u00A0Stay organized\nwith spaces"],
          @"Spaces places its artwork before Stay and keeps with spaces on the second line");
      }
      NSAttributedString* headingCopy = heading.attributedStringValue;
      NSRange attachment = [headingCopy.string rangeOfString:@"\uFFFC"];
      if (beat != 9 && attachment.location != NSNotFound) {
        NSParagraphStyle* style = [headingCopy attribute:NSParagraphStyleAttributeName atIndex:attachment.location effectiveRange:nil];
        if (beat == 7) {
          Check(style.tailIndent < 0 && style.firstLineHeadIndent == 0 &&
                  [headingCopy.string containsString:@"\nnext\u00A0to\u00A0your\u00A0tabs"],
            @"The terminal heading balances its leading icon and wraps before the final phrase");
        } else {
          Check(style.firstLineHeadIndent == 0 && style.tailIndent == 0,
            @"The other headings retain their original spacing around inline artwork");
        }
      }
      if (beat == 9) Check(page.tutorialGlass.hidden, @"The terminal result holds without another title transition");
      if(argc>1){
        page.tutorialGlass.alphaValue = 1;
        [page layoutSubtreeIfNeeded];
        NSBitmapImageRep* bitmap=[page bitmapImageRepForCachingDisplayInRect:page.bounds];[page cacheDisplayInRect:page.bounds toBitmapImageRep:bitmap];
        NSString* path=[[NSString stringWithUTF8String:argv[1]]stringByAppendingPathComponent:[NSString stringWithFormat:@"lesson-%ld-%@-%@.png",(long)beat,[appearance isEqual:NSAppearanceNameAqua]?@"light":@"dark",width]];
        Check([[bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}]writeToFile:path atomically:YES],@"Approved design preview saved");
      }
    }
    NoAction(@"Design previews emit no real actions");
    Class faviconClass=NSClassFromString(@"RadiusNativeTabs.RadiusNativeTabFaviconView");
    // Preview dylib module names vary; use an existing split header's class.
    if(!faviconClass){
      c.nuxTutorialStep=5;[c renderIntroScene];[c.nuxTutorialDemo applyPlaybackFrame:RadiusNuxTutorialFrame(5,100,YES)];
      for(NSView* candidate in Descendants(c.nuxTutorialDemo.prototypeView))
        if([NSStringFromClass(candidate.class)hasSuffix:@".RadiusNativeTabFaviconView"]){faviconClass=candidate.class;break;}
    }
    Require(faviconClass!=Nil,@"Native favicon class is available for size regression checks");
    for(NSNumber* size in @[@12,@16,@18,@24,@32]){
      NSView* favicon=[[faviconClass alloc]initWithFrame:NSMakeRect(0,0,size.doubleValue,size.doubleValue)];
      [favicon layout];NSArray* images=ViewsOfClass(favicon,NSImageView.class);
      Require(images.count==1,@"Favicon has one image-only clipping surface");
      NSImageView* image=images.firstObject;
      Check(image.layer.masksToBounds&&image.layer.cornerRadius>0&&image.layer.cornerRadius<=size.doubleValue/2,
        @"Favicon image remains rounded at every supported size");
      Check(!favicon.layer.masksToBounds,@"Activity indicators are not clipped by the favicon image mask");
    }
    [c renderAuthFormSceneWithMode:@"signup" email:@"" error:@"" busy:NO];page=CheckPage(c,@"auth");
    Check(!page.brandLabel.hidden && [page.brandLabel.stringValue isEqual:@"Radius"] && page.progress.total == 7,
      @"Account setup keeps the Radius wordmark and the opted-in seven-step flow");
    Check(page.brandMark.image.isTemplate && !NSIsEmptyRect(page.brandMark.frame),
      @"Account setup loads the bundled filled logo without configured assets");
    [page.effectiveAppearance performAsCurrentDrawingAppearance:^{
      NSColor* tint = [page.brandMark.contentTintColor colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
      BOOL dark = [appearance isEqual:NSAppearanceNameDarkAqua];
      Check(tint != nil && (dark ? tint.redComponent > 0.7 : tint.redComponent < 0.3),
        @"The filled logo is light in Dark Mode and dark in Light Mode");
    }];
    Dispose(c);
  }}
  printf("Approved design: %lu checks, %lu failures\n",(unsigned long)checks,(unsigned long)failures);return failures?1:0;
}}
