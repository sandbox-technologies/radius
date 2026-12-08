#define main NuxComponentsMain
#import "nux-settings-components.mm"
#undef main

// Exercise the native host over a browser-like sibling using real AppKit
// dispatch/tracking. Only activation and physical window movement are isolated.
@interface NuxInputWindow : NSWindow
@property(nonatomic) NSUInteger drags;
@end
@implementation NuxInputWindow
- (BOOL)canBecomeKeyWindow { return YES; }
- (void)makeKeyAndOrderFront:(id)sender { [self orderFront:sender];[self makeKeyWindow]; }
- (void)performWindowDragWithEvent:(NSEvent*)event { self.drags++; }
@end

@interface NuxInputActionProbe : NSObject
@property(nonatomic) NSUInteger count;
- (void)invoke:(id)sender;
@end
@implementation NuxInputActionProbe
- (void)invoke:(id)sender { self.count++; }
@end

@interface NuxInputBrowserView : NSView
@property(nonatomic) NSUInteger clicks;
@end
@implementation NuxInputBrowserView
- (BOOL)acceptsFirstResponder { return YES; }
- (void)mouseDown:(NSEvent*)event { self.clicks++; }
@end

static void Click(NSView* view,NSPoint point,BOOL outside=NO,NSTimeInterval settle=.1,BOOL held=NO) {
  NSWindow* window=view.window;
  NSPoint start=[view convertPoint:point toView:nil];
  NSPoint end=outside?[view convertPoint:NSMakePoint(-20,-20) toView:nil]:NSMakePoint(start.x+.2,start.y+.2);
  for(NSNumber* kind in @[@(NSEventTypeLeftMouseDown),@(NSEventTypeLeftMouseDragged),@(NSEventTypeLeftMouseUp)]){
    NSEventType type=(NSEventType)kind.integerValue;
    NSEvent* event=[NSEvent mouseEventWithType:type location:type==NSEventTypeLeftMouseDown?start:end
      modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
      context:nil eventNumber:1 clickCount:1 pressure:type==NSEventTypeLeftMouseUp?0:1];
    if(held&&type!=NSEventTypeLeftMouseDown){
      NSTimer* timer=[NSTimer timerWithTimeInterval:type==NSEventTypeLeftMouseDragged?.04:.08 repeats:NO block:^(NSTimer* timer){[NSApp postEvent:event atStart:NO];}];
      [NSRunLoop.mainRunLoop addTimer:timer forMode:NSRunLoopCommonModes];
    }else [NSApp postEvent:event atStart:NO];
  }
  NSDate* deadline=[NSDate dateWithTimeIntervalSinceNow:settle];
  NSEvent* next;
  while((next=[NSApp nextEventMatchingMask:NSEventMaskLeftMouseDown|NSEventMaskLeftMouseDragged|NSEventMaskLeftMouseUp
    untilDate:deadline inMode:NSDefaultRunLoopMode dequeue:YES]))[NSApp sendEvent:next];
}

int main(){@autoreleasepool{
  setenv("BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION","1",1);
  [NSApplication sharedApplication];[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
  NSString* display=NSProcessInfo.processInfo.environment[@"CODEX_VIRTUAL_DISPLAY_ID"];
  Require(display.length>0,@"Visible input tests require an isolated display");
  NSScreen* screen=nil;
  for(NSScreen* candidate in NSScreen.screens)
    if([candidate.deviceDescription[@"NSScreenNumber"]unsignedIntValue]==display.intValue)screen=candidate;
  Require(screen!=nil,@"Exact leased display exists");
  Require(RadiusNuxLoadExistingPreview(),@"Native preview library loads");
  actions=[NSMutableArray array];gNuxCallbackEnv=reinterpret_cast<napi_env>(1);gNuxOnActionRef=reinterpret_cast<napi_ref>(1);
  for(NSString* appearance in @[NSAppearanceNameAqua,NSAppearanceNameDarkAqua]){
    for(NSNumber* width in @[@960,@1180]){
      RadiusNuxWindowController* c=Controller(NSMakeSize(width.doubleValue,720),appearance);
      [c renderAuthFormSceneWithMode:@"signup" email:@"" error:@"" busy:NO];
      // Initial rendering announces startup completion, before pointer tests.
      [actions removeAllObjects];
      NSPanel* old=c.panel;
      NSRect bounds=NSMakeRect(NSMinX(screen.frame)+20,NSMinY(screen.frame)+20,width.doubleValue,720);
      Require(NSContainsRect(screen.frame,bounds),@"Window is isolated before it is shown");
      NuxInputWindow* window=[[NuxInputWindow alloc]initWithContentRect:bounds styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskFullSizeContentView backing:NSBackingStoreBuffered defer:NO];
      window.movableByWindowBackground=YES;window.titlebarAppearsTransparent=YES;window.titleVisibility=NSWindowTitleHidden;
      window.releasedWhenClosed=NO;window.appearance=[NSAppearance appearanceNamed:appearance];
      NuxInputBrowserView* browser=[[NuxInputBrowserView alloc]initWithFrame:window.contentView.bounds];[window.contentView addSubview:browser];
      RadiusNuxBrowserHost* host=[[RadiusNuxBrowserHost alloc]initWithBrowserView:browser];
      [host.overlay addSubview:c.sceneView];c.sceneView.frame=host.overlay.bounds;
      c.sceneView.wantsLayer=YES;
      c.sceneView.autoresizingMask=NSViewWidthSizable|NSViewHeightSizable;
      c.panel=(id)window;[old close];[window orderFront:nil];[window makeKeyWindow];
      [window.contentView layoutSubtreeIfNeeded];[window displayIfNeeded];
      NuxInputActionProbe* probe=[NuxInputActionProbe new];
      NSButton* provider=c.authGoogleButton;
      id providerTarget=provider.target;SEL providerAction=provider.action;
      provider.target=probe;provider.action=@selector(invoke:);
      [window makeFirstResponder:browser];[window resignKeyWindow];
      NSUInteger providerBefore=probe.count;Click(provider,NSMakePoint(NSWidth(provider.bounds)-20,22),NO,.1,YES);
      Check(probe.count==providerBefore+1&&browser.clicks==0,@"First click beside provider text belongs to NUX even with browser focus");
      [window makeKeyWindow];provider.target=providerTarget;provider.action=providerAction;
      // Test both modes at every part of the painted provider rectangle, not
      // only the text/icon or a settled midpoint. Keep a field editor active
      // before the provider click, as in the real auth flow.
      for(NSUInteger mode=0;mode<2;mode++){
        NSArray<NSView*>* shared=@[c.authGoogleButton,c.authGithubButton,c.authEmailHost,c.authPasswordHost];
        NSMutableArray<NSValue*>* sharedFrames=[NSMutableArray array];
        for(NSView* view in shared)[sharedFrames addObject:[NSValue valueWithRect:[view convertRect:view.bounds toView:nil]]];
        if(mode)Click(c.authModeButton,NSMakePoint(20,16),NO,.001);
        Check(c.authSignupMode==(mode==0),@"A real mode-button click changes the auth mode immediately");
        for(NSUInteger index=0;index<shared.count;index++){
          NSView* view=shared[index];
          Check(NSEqualRects(sharedFrames[index].rectValue,[view convertRect:view.bounds toView:nil]),
            @"Switching auth mode keeps provider and credential targets anchored");
        }
        NSRect googleBefore=[c.authGoogleButton convertRect:c.authGoogleButton.bounds toView:nil];
        [window.contentView layoutSubtreeIfNeeded];[window displayIfNeeded];
        Check(NSEqualRects(googleBefore,[c.authGoogleButton convertRect:c.authGoogleButton.bounds toView:nil]),
          @"Auth button geometry remains stable when AppKit settles after switching mode");
        for(NSButton* button in @[c.authGoogleButton,c.authGithubButton]){
          id target=button.target;SEL action=button.action;button.target=probe;button.action=@selector(invoke:);
          CGFloat titleWidth=[button.title sizeWithAttributes:@{NSFontAttributeName:button.font}].width;
          CGFloat besideTitle=floor((NSWidth(button.bounds)-titleWidth-22)/2)+22+titleWidth+3;
          for(CGFloat x : {2.0,NSWidth(button.bounds)*.25,NSWidth(button.bounds)*.5,besideTitle,NSWidth(button.bounds)-2}){
            for(CGFloat y : {2.0,NSHeight(button.bounds)*.25,NSHeight(button.bounds)*.5,NSHeight(button.bounds)-2}){
              Click(c.authPasswordHost,NSMakePoint(2,2),NO,.001);
              NSUInteger before=probe.count;Click(button,NSMakePoint(x,y),NO,.001,YES);
              Check(probe.count==before+1,[NSString stringWithFormat:@"%@ mode %lu click %.1f,%.1f invokes once",button.title,(unsigned long)mode,x,y]);
            }
          }
          button.target=target;button.action=action;
        }
      }
      [c renderAuthFormSceneWithMode:@"signup" email:@"" error:@"" busy:NO];
      for(NSUInteger attempt=0;attempt<4;attempt++){
        [c updateWithData:@{@"phase":@"auth",@"busy":@NO,@"error":@"Sign-in was canceled."}];
        if(attempt%2)Click(c.authModeButton,NSMakePoint(20,16),NO,.001);
        [actions removeAllObjects];
        NSButton* google=c.authGoogleButton;
        CGFloat textWidth=[google.title sizeWithAttributes:@{NSFontAttributeName:google.font}].width;
        CGFloat beside=floor((NSWidth(google.bounds)-textWidth-22)/2)+22+textWidth+3;
        Click(google,NSMakePoint(beside,22),NO,.001,YES);
        ExpectAction(@{@"type":@"auth-oauth",@"provider":@"GoogleOAuth",@"mode":c.authSignupMode?@"signup":@"signin",@"email":@""},
          @"Click beside Google text dispatches real auth after cancellation and mode changes");
        [c setAuthBusy:NO];
      }
      [c renderAuthFormSceneWithMode:@"signup" email:@"" error:@"" busy:NO];
      for(NSButton* button in @[c.authGoogleButton,c.authGithubButton,c.authSubmitButton,c.authModeButton,c.navigationBackButton]){
        id target=button.target;SEL action=button.action;button.target=probe;button.action=@selector(invoke:);
        for(CGFloat x : {1.0,NSWidth(button.bounds)/2,NSWidth(button.bounds)-1}){
          NSUInteger before=probe.count;Click(button,NSMakePoint(x,NSHeight(button.bounds)/2));
          Check(probe.count==before+1,@"One pointer sequence invokes exactly one action across the button");
        }
        NSUInteger before=probe.count;Click(button,NSMakePoint(2,2),YES);
        Check(probe.count==before,@"Press then drag/release outside cancels the action");
        button.enabled=NO;Click(button,NSMakePoint(2,2));Check(probe.count==before,@"Disabled buttons do not fire");
        button.enabled=YES;button.target=target;button.action=action;
      }
      for(RadiusNuxAuthFieldHost* field in @[c.authEmailHost,c.authPasswordHost,c.authConfirmHost]){
        for(CGFloat x : {2.0,NSWidth(field.bounds)/2})for(CGFloat y : {2.0,28.0,54.0}){
          [window makeFirstResponder:nil];Click(field,NSMakePoint(x,y));
          Check(field.activeInputField.currentEditor==window.firstResponder,@"A single padding/label click focuses the field editor");
        }
        if(field.secureEntry){
          BOOL revealed=field.revealsSecureText;Click(field.revealButton,NSMakePoint(1,1));
          Check(field.revealsSecureText!=revealed,@"The eye corner toggles visibility on the first real click");
        }
      }
      Check(window.drags==0,@"Control/field clicks were never consumed as a window drag");
      // The shared button owns decorative children, not the label/image beneath the pointer.
      RadiusSettingsActionButton* composite=[[RadiusSettingsActionButton alloc]initWithFrame:NSMakeRect(20,120,100,40)];
      composite.title=@"Test";composite.target=probe;composite.action=@selector(invoke:);
      NSTextField* label=[NSTextField labelWithString:@"Decoration"];label.frame=composite.bounds;[composite addSubview:label];[host.overlay addSubview:composite];
      NSUInteger before=probe.count;Click(label,NSMakePoint(20,20));Check(probe.count==before+1,@"Decorative descendants retain the button's action ownership");
      NSView* scrim=[[NSView alloc]initWithFrame:host.overlay.bounds];scrim.wantsLayer=YES;scrim.layer.zPosition=1000000;
      [host.overlay.superview addSubview:scrim positioned:NSWindowAbove relativeTo:nil];
      before=probe.count;Click(composite,NSMakePoint(20,20));Check(probe.count==before,@"Higher modal layer blocks underlying action");
      [scrim removeFromSuperview];
      for(NSUInteger i=0;i<4;i++){
        Click(c.authModeButton,NSMakePoint(2,2));
        Check([c.authFormPane.layer animationForKey:@"nux-auth-position"]==nil,@"Interactive paint and hit geometry stay aligned during rapid toggles");
        Click(c.authPasswordHost,NSMakePoint(2,2));
        Check(((RadiusNuxAuthFieldHost*)c.authPasswordHost).activeInputField.currentEditor==window.firstResponder,@"Field remains clickable immediately after mode changes");
      }
      // Cover shared controls on the other real onboarding renderers without
      // granting their network/import actions. Target/action is restored after
      // each tracking check; page construction and input routing are production.
      for(NSString* renderer in @[@"renderIntroScene",@"renderSubscriptionScene",
          @"renderSettingsAppearanceScene",@"renderPasswordSetupScene",@"renderSettingsDefaultBrowserScene"]){
        fprintf(stderr,"[input-test] render %s\n",renderer.UTF8String);
        if([renderer isEqual:@"renderPasswordSetupScene"]){
          setenv("RADIUS_NUX_APPLE_PASSWORDS","1",1);
          NSMutableDictionary* config=[c.configuration mutableCopy];
          config[@"passwordSetup"]=@{@"sessionId":@"input-test",@"canContinue":@YES};c.configuration=config;
        }
        [c clearScene];((void(*)(id,SEL))objc_msgSend)(c,NSSelectorFromString(renderer));
        [c invalidateTimers];[window.contentView layoutSubtreeIfNeeded];[window displayIfNeeded];
        for(NSView* view in Descendants(c.currentSceneContainer)){
          if(![NSStringFromClass(view.class) hasSuffix:@".RadiusImportSidebarView"])continue;
          NSArray* children=[view.subviews copy];
          for(NSUInteger pass=0;pass<3;pass++){view.needsLayout=YES;[view layoutSubtreeIfNeeded];}
          Check([children isEqualToArray:view.subviews],@"Settled preview layout preserves native control identity");
        }
        NSUInteger tested=0;
        NSButton* lastTestedButton = nil;
        for(NSButton* button in ViewsOfClass(c.currentSceneContainer,RadiusSettingsActionButton.class)){
          if(button.isHiddenOrHasHiddenAncestor||!button.enabled||NSIsEmptyRect(button.visibleRect))continue;
          NSRect visible=button.visibleRect;
          if(!NSContainsRect(visible,NSInsetRect(button.bounds,1,1)))continue;
          id target=button.target;SEL action=button.action;button.target=probe;button.action=@selector(invoke:);
          NSUInteger before=probe.count;Click(button,NSMakePoint(2,NSHeight(button.bounds)/2));
          Check(probe.count==before+1,[renderer stringByAppendingString:@": visible action padding dispatches exactly once"]);
          button.target=target;button.action=action;tested++;
          lastTestedButton = button;
        }
        if ([renderer isEqual:@"renderIntroScene"])
          Check(tested == 1 && [lastTestedButton.identifier isEqual:@"nux-skip-tutorial"] && [c isGlassTutorialActive],
            @"Skip tutorial is the only visible clickable autoplay control");
        else Check(tested > 0, [renderer stringByAppendingString:@": checks actual visible shared controls"]);
        if([renderer isEqual:@"renderSubscriptionScene"]){
          [c mergeConfigurationWithData:@{@"agentHarnesses":@[
            @{@"id":@"input-fixture",@"label":@"Test agent",@"setupLanes":@[
              @{@"id":@"test-key",@"credentialType":@"api-key",@"label":@"API key"}]}]}];
          c.pendingHarnessId=@"input-fixture";[c showApiKeyModalForSelectedProvider];
          Require(c.apiKeyOverlay!=nil,@"Real connect modal is mounted");
          RadiusNuxAuthFieldHost* field=(id)c.apiKeyField.superview;
          Click(field,NSMakePoint(2,2));
          Check(field.activeInputField.currentEditor==window.firstResponder,@"Real modal field padding focuses its native editor");
          for(NSButton* button in @[c.apiKeyConnectButton,c.apiKeyCancelButton]){
            id target=button.target;SEL action=button.action;button.target=probe;button.action=@selector(invoke:);
            NSUInteger before=probe.count;Click(button,NSMakePoint(2,NSHeight(button.bounds)/2));
            Check(probe.count==before+1,@"Connect/Cancel padding invokes one action in the real modal");
            button.target=target;button.action=action;
          }
          NSButton* behind=c.navigationBackButton;
          id target=behind.target;SEL action=behind.action;behind.target=probe;behind.action=@selector(invoke:);
          NSUInteger before=probe.count;Click(behind,NSMakePoint(2,2));
          Check(probe.count==before,@"Connect scrim prevents clicks reaching the underlying Back control");
          behind.target=target;behind.action=action;
          [c hideApiKeyModalAnimated:NO];
        }
        if([renderer isEqual:@"renderPasswordSetupScene"])unsetenv("RADIUS_NUX_APPLE_PASSWORDS");
      }
      // Resize and scroll without changing coordinate conventions or bypassing
      // the clip view. A button hidden by clipping must not receive a click.
      NSScrollView* scroll=[[NSScrollView alloc]initWithFrame:NSMakeRect(30,180,180,120)];
      fprintf(stderr,"[input-test] scroll/resize\n");
      FlippedView* document=[[FlippedView alloc]initWithFrame:NSMakeRect(0,0,180,500)];scroll.documentView=document;
      RadiusSettingsActionButton* row=[[RadiusSettingsActionButton alloc]initWithFrame:NSMakeRect(8,240,150,32)];
      row.title=@"Scrolled action";row.target=probe;row.action=@selector(invoke:);[document addSubview:row];
      [host.overlay addSubview:scroll];[scroll.contentView scrollToPoint:NSMakePoint(0,220)];[scroll reflectScrolledClipView:scroll.contentView];
      before=probe.count;Click(row,NSMakePoint(2,16));Check(probe.count==before+1,@"Scrolled action uses clipped native coordinates");
      [window setContentSize:NSMakeSize(width.doubleValue-40,680)];[host keepOverlayAboveBrowser];
      before=probe.count;Click(row,NSMakePoint(2,16));Check(probe.count==before+1,@"The same control is clickable after resizing the native host");
      [scroll removeFromSuperview];
      // Unknown custom surfaces must be protected even with no mouseDown
      // override (e.g. a gesture-driven view introduced in a later NUX page).
      NSView* unknown=[RadiusNuxConfettiOverlayView new];[host.overlay addSubview:unknown];
      Check(!RadiusNuxCanDragFromView(unknown,host.overlay),@"Unknown custom view cannot implicitly become a window drag target");
      [unknown removeFromSuperview];
      Check(window.drags==0,@"All visible interactions preserved their owners across pages and resize");
      Click(host.overlay,NSMakePoint(5,5));
      Check(window.drags==1,@"Explicitly passive background still supports window dragging");
      [host detach];c.panel=nil;[window close];
      for(NSDictionary* action in SemanticActions())fprintf(stderr,"[input-test] unexpected action=%s\n",[action[@"type"] UTF8String]);
      NoAction(@"Pointer routing checks never invoke authentication, import, or external actions");
    }
  }
  printf("Visible native input: %lu checks, %lu failures\n",(unsigned long)checks,(unsigned long)failures);
  return failures?1:0;
}}
