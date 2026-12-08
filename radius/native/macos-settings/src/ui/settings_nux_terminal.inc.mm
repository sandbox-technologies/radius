#pragma once
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

static BOOL RadiusNuxPassiveWebViewRejectFocus(id self,SEL selector){return NO;}
static NSView* RadiusNuxPassiveWebViewRejectHit(id self,SEL selector,NSPoint point){return nil;}
static void RadiusNuxPassiveWebViewIgnoreInput(id self,SEL selector,id value){}
static NSString* RadiusNuxPreviewReplaceRootAttribute(NSString* html,NSString* target,NSString* replacement) {
  // Bundled chat components contain HTML examples. Mutating those examples
  // would change the script bytes and invalidate its CSP hash.
  NSRange start=[html rangeOfString:@"<html "];
  if(start.location==NSNotFound)return html;
  NSRange end=[html rangeOfString:@">" options:0 range:NSMakeRange(start.location,html.length-start.location)];
  if(end.location==NSNotFound)return html;
  NSRange rootTag=NSMakeRange(start.location,NSMaxRange(end)-start.location);
  return [html stringByReplacingOccurrencesOfString:target withString:replacement options:0 range:rootTag];
}
static Class RadiusNuxPassiveWebViewClass(void) {
  static Class cls;static dispatch_once_t once;
  dispatch_once(&once,^{
    Class base=NSClassFromString(@"WKWebView");if(!base)return;
    cls=objc_allocateClassPair(base,"RadiusNuxPassiveWebView",0);
    if(!cls){cls=NSClassFromString(@"RadiusNuxPassiveWebView");return;}
    for(NSString* name in @[@"acceptsFirstResponder",@"canBecomeKeyView"])
      class_addMethod(cls,NSSelectorFromString(name),(IMP)RadiusNuxPassiveWebViewRejectFocus,"B@:");
    class_addMethod(cls,@selector(hitTest:),(IMP)RadiusNuxPassiveWebViewRejectHit,"@@:{CGPoint=dd}");
    for(NSString* name in @[@"keyDown:",@"keyUp:",@"paste:",@"copy:",@"cut:"])
      class_addMethod(cls,NSSelectorFromString(name),(IMP)RadiusNuxPassiveWebViewIgnoreInput,"v@:@");
    objc_registerClassPair(cls);
  });return cls;
}

// The actual Ghostty renderer, with no browser-shell bridge, PTY, storage,
// navigation, clipboard or input. Only the bundled in-memory transcript runs.
@interface RadiusSettingsNuxTerminalView : FlippedView <WKNavigationDelegate>
@property(nonatomic,strong) WKWebView* webView;
@property(nonatomic,strong) NSTextField* unavailableLabel;
@property(nonatomic) BOOL loadedDark;
@property(nonatomic) BOOL terminalReady;
@property(nonatomic,strong) WKNavigation* activeNavigation;
@property(nonatomic) NSUInteger loadGeneration;
@property(nonatomic) BOOL awaitingInitialNavigation;
- (void)loadTerminal;
- (void)showTerminalFailure;
- (void)checkTerminalState;
- (NSString*)previewDocumentName;
- (NSString*)previewReadyTitle;
- (NSString*)previewFailureTitle;
- (NSString*)previewStateKey;
- (NSString*)previewUnavailableText;
- (NSString*)preparePreviewHTML:(NSString*)html;
@end

@implementation RadiusSettingsNuxTerminalView
- (NSString*)previewDocumentName{return @"TerminalPreview.html";}
- (NSString*)previewReadyTitle{return @"RadiusTerminalReady";}
- (NSString*)previewFailureTitle{return @"RadiusTerminalFailed";}
- (NSString*)previewStateKey{return @"nuxTerminalState";}
- (NSString*)previewUnavailableText{return @"Terminal preview unavailable";}
- (NSString*)preparePreviewHTML:(NSString*)html{return html;}
- (instancetype)initWithFrame:(NSRect)frame {
  self=[super initWithFrame:frame];if(!self)return nil;
  self.identifier=@"nux-demo-terminal-opened";
  self.wantsLayer=YES;self.layer.cornerRadius=10;self.layer.masksToBounds=YES;
  static dispatch_once_t once;
  dispatch_once(&once,^{dlopen("/System/Library/Frameworks/WebKit.framework/WebKit",RTLD_NOW|RTLD_LOCAL);});
  WKWebViewConfiguration* config=[NSClassFromString(@"WKWebViewConfiguration") new];
  config.websiteDataStore=[NSClassFromString(@"WKWebsiteDataStore") nonPersistentDataStore];
  self.webView=[[RadiusNuxPassiveWebViewClass() alloc] initWithFrame:self.bounds configuration:config];
  if(self.webView){
    self.webView.navigationDelegate=self;
    [self.webView addObserver:self forKeyPath:@"title" options:NSKeyValueObservingOptionNew context:nil];
    self.webView.autoresizingMask=NSViewNotSizable;
    [self addSubview:self.webView];
  }
  self.unavailableLabel=RadiusOnboardingLabel([self previewUnavailableText],NSMakeRect(20,20,MAX(0,NSWidth(frame)-40),30),NO);
  self.unavailableLabel.hidden=YES;[self addSubview:self.unavailableLabel];
  return self;
}
- (BOOL)acceptsFirstResponder{return NO;}
- (NSView*)hitTest:(NSPoint)point{return nil;}
- (void)setFrameSize:(NSSize)size {
  [super setFrameSize:size];
  // Autoresizing rounds fractional split-pane bounds. Keep WebKit flush with
  // the native viewport at every size, without a one-frame edge/gutter.
  self.webView.frame=self.bounds;
}
- (void)setFrame:(NSRect)frame {
  [super setFrame:frame];
  self.webView.frame=self.bounds;
}
- (void)viewDidMoveToWindow {
  [super viewDidMoveToWindow];
  if(self.window&&!self.activeNavigation)[self loadTerminal];
}
- (void)loadTerminal {
  self.loadGeneration++;
  self.terminalReady=NO;
  BOOL dark=[[self.effectiveAppearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua,NSAppearanceNameDarkAqua]] isEqual:NSAppearanceNameDarkAqua];
  self.loadedDark=dark;
  NSString* file = RadiusNuxPreviewResourcePath([self previewDocumentName]);
  NSString* html=[NSString stringWithContentsOfFile:file encoding:NSUTF8StringEncoding error:nil];
  if(!html.length||!self.webView){self.unavailableLabel.hidden=NO;self.webView.hidden=YES;return;}
  html=RadiusNuxPreviewReplaceRootAttribute(html,@"data-radius-theme=\"light\"",dark?@"data-radius-theme=\"dark\"":@"data-radius-theme=\"light\"");
  html=RadiusNuxPreviewReplaceRootAttribute(html,@"<html ",[NSString stringWithFormat:@"<html data-radius-generation=\"%lu\" ",(unsigned long)self.loadGeneration]);
  html=[self preparePreviewHTML:html];
  self.unavailableLabel.hidden=YES;self.webView.hidden=NO;
  self.webView.underPageBackgroundColor=dark?[NSColor colorWithWhite:10.0/255 alpha:1]:NSColor.whiteColor;
  self.awaitingInitialNavigation=YES;
  self.activeNavigation=[self.webView loadHTMLString:html baseURL:nil];
}
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance];
  BOOL dark=[[self.effectiveAppearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua,NSAppearanceNameDarkAqua]] isEqual:NSAppearanceNameDarkAqua];
  if(self.window&&self.loadedDark!=dark)[self loadTerminal];
}
- (void)webView:(WKWebView*)webView decidePolicyForNavigationAction:(WKNavigationAction*)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
  // Host loadHTMLString documents only. An appearance change may supersede a
  // pending load before its policy callback arrives, so a one-shot boolean here
  // would consume the new load's permission on the cancelled request. Document
  // generation and WKNavigation identity fence every readiness/failure callback.
  BOOL initial=(self.activeNavigation||self.awaitingInitialNavigation) && action.targetFrame.mainFrame && action.navigationType==WKNavigationTypeOther && [action.request.URL.absoluteString isEqual:@"about:blank"];
  decisionHandler(initial?WKNavigationActionPolicyAllow:WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView*)webView didFinishNavigation:(WKNavigation*)navigation {
  if(!navigation||navigation!=self.activeNavigation)return;
  self.awaitingInitialNavigation=NO;
  [self checkTerminalState];
}
- (void)checkTerminalState {
  if(!self.activeNavigation)return;
  NSUInteger generation=self.loadGeneration;
  WKNavigation* navigation=self.activeNavigation;
  __weak RadiusSettingsNuxTerminalView* owner=self;
  NSString* stateScript=[NSString stringWithFormat:@"({generation: document.documentElement.dataset.radiusGeneration, state: document.documentElement.dataset.%@})",[self previewStateKey]];
  [self.webView evaluateJavaScript:stateScript completionHandler:^(id value,NSError* error){
    if(owner.loadGeneration!=generation||owner.activeNavigation!=navigation)return;
    if(error||![value isKindOfClass:NSDictionary.class]||[value[@"generation"] integerValue]!=(NSInteger)generation)return;
    if([value[@"state"] isEqual:@"ready"])owner.terminalReady=YES;
    else if([value[@"state"] isEqual:@"error"])[owner showTerminalFailure];
  }];
}
- (void)observeValueForKeyPath:(NSString*)keyPath ofObject:(id)object change:(NSDictionary*)change context:(void*)context {
  if(object==self.webView&&[keyPath isEqual:@"title"]){
    if([self.webView.title isEqual:[self previewFailureTitle]]||[self.webView.title isEqual:[self previewReadyTitle]])[self checkTerminalState];
    return;
  }
  [super observeValueForKeyPath:keyPath ofObject:object change:change context:context];
}
- (void)webView:(WKWebView*)webView didFailNavigation:(WKNavigation*)navigation withError:(NSError*)error {
  if(navigation==self.activeNavigation)[self showTerminalFailure];
}
- (void)webView:(WKWebView*)webView didFailProvisionalNavigation:(WKNavigation*)navigation withError:(NSError*)error {
  if(navigation==self.activeNavigation)[self showTerminalFailure];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView*)webView {[self showTerminalFailure];}
- (void)showTerminalFailure {
  self.loadGeneration++;self.terminalReady=NO;self.activeNavigation=nil;
  self.awaitingInitialNavigation=NO;self.unavailableLabel.hidden=NO;self.webView.hidden=YES;
}
- (void)dealloc {[self.webView removeObserver:self forKeyPath:@"title"];self.webView.navigationDelegate=nil;[self.webView stopLoading];}
@end

// The tutorial mounts the production chat components without a conversation,
// agent runtime or IPC bridge. The same passive WebKit boundary owns its life.
@interface RadiusSettingsNuxChatView : RadiusSettingsNuxTerminalView
@property(nonatomic) BOOL showsResult;
@property(nonatomic,copy) NSString* draftText;
@property(nonatomic,copy) NSNumber* responseWords;
@property(nonatomic,copy) NSDictionary* playbackMotion;
- (void)updatePreviewState;
- (void)applyPlaybackFrame:(NSDictionary*)frame;
@end
@implementation RadiusSettingsNuxChatView
- (void)applyPlaybackFrame:(NSDictionary*)frame {
  NSDictionary* motion=frame[@"chatMotion"];
  NSNumber* words=[frame[@"responseWords"]isKindOfClass:NSNumber.class]?frame[@"responseWords"]:nil;
  NSString* draft=[frame[@"draft"]isKindOfClass:NSString.class]?frame[@"draft"]:nil;
  BOOL result=[frame[@"visualBeat"]integerValue]==4;
  if(_showsResult==result&&(_playbackMotion==motion||[_playbackMotion isEqual:motion])&&
     (_responseWords==words||[_responseWords isEqual:words])&&(_draftText==draft||[_draftText isEqual:draft]))return;
  // One tutorial frame is one WebKit commit. Separate setters published the
  // new clock with the previous text, then text with the previous run state.
  _playbackMotion=[motion copy];_responseWords=[words copy];_draftText=[draft copy];_showsResult=result;
  [self updatePreviewState];
}
- (void)setPlaybackMotion:(NSDictionary*)value {
  if([_playbackMotion isEqual:value])return;
  _playbackMotion=[value copy];[self updatePreviewState];
}
- (void)setResponseWords:(NSNumber*)value {
  if(_responseWords==value||[_responseWords isEqual:value])return;
  _responseWords=[value copy];[self updatePreviewState];
}
- (void)setDraftText:(NSString*)text {
  if(_draftText==text||[_draftText isEqual:text])return;
  _draftText=[text copy];[self updatePreviewState];
}
- (void)setShowsResult:(BOOL)value {
  if(_showsResult==value)return;_showsResult=value;
  [self updatePreviewState];
}
- (void)updatePreviewState {
  if(!self.activeNavigation)return;
  // Update the passive fixture, not the document. Reloading here cleared the
  // transcript and composer just as the tutorial was explaining the answer.
  NSData* data=[NSJSONSerialization dataWithJSONObject:@{@"state":self.showsResult?@"result":@"working",@"draft":self.draftText?:NSNull.null,@"words":self.responseWords?:NSNull.null,@"motion":self.playbackMotion?:@{}} options:0 error:nil];
  NSString* json=[[NSString alloc]initWithData:data encoding:NSUTF8StringEncoding];
  NSString* script=[NSString stringWithFormat:@"{ const v=%@; const d=document.documentElement.dataset; d.radiusChatState=v.state; d.radiusChatMotion=JSON.stringify(v.motion); if(v.draft===null) delete d.radiusChatDraft; else d.radiusChatDraft=v.draft; if(v.words===null) delete d.radiusChatWords; else d.radiusChatWords=String(v.words); }",json];
  [self.webView evaluateJavaScript:script completionHandler:nil];
}
- (void)webView:(WKWebView*)webView didFinishNavigation:(WKNavigation*)navigation {
  [super webView:webView didFinishNavigation:navigation];
  // A beat can change before the initial document has finished loading.
  if(navigation&&navigation==self.activeNavigation)[self updatePreviewState];
}
- (NSString*)previewDocumentName{return @"ChatPreview.html";}
- (NSString*)previewReadyTitle{return @"RadiusChatReady";}
- (NSString*)previewFailureTitle{return @"RadiusChatFailed";}
- (NSString*)previewStateKey{return @"nuxChatState";}
- (NSString*)previewUnavailableText{return @"Chat preview unavailable";}
- (NSString*)preparePreviewHTML:(NSString*)html {
  if(self.responseWords)html=RadiusNuxPreviewReplaceRootAttribute(html,@"<html ",[NSString stringWithFormat:@"<html data-radius-chat-words=\"%@\" ",self.responseWords]);
  html=RadiusNuxPreviewReplaceRootAttribute(html,@"data-radius-chat-state=\"working\"",self.showsResult?@"data-radius-chat-state=\"result\"":@"data-radius-chat-state=\"working\"");
  if(self.draftText!=nil){
    NSString* escaped=[[[[self.draftText stringByReplacingOccurrencesOfString:@"&" withString:@"&amp;"] stringByReplacingOccurrencesOfString:@"\"" withString:@"&quot;"] stringByReplacingOccurrencesOfString:@"<" withString:@"&lt;"] stringByReplacingOccurrencesOfString:@">" withString:@"&gt;"];
    html=RadiusNuxPreviewReplaceRootAttribute(html,@"<html ",[NSString stringWithFormat:@"<html data-radius-chat-draft=\"%@\" ",escaped]);
  }
  return html;
}
@end
