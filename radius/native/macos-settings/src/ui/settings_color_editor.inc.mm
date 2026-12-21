// Radius-owned Look controls using native semantic colors and original artwork.
static NSColor* RadiusLookColor(NSString* hex) {
  unsigned int rgb=0x7DAFEF;
  if([hex hasPrefix:@"#"]) [[NSScanner scannerWithString:[hex substringFromIndex:1]] scanHexInt:&rgb];
  return HexColor(rgb);
}
static NSString* RadiusLookHex(NSColor* color) {
  color = [color colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
  return [NSString stringWithFormat:@"#%02X%02X%02X",(int)round(color.redComponent*255),(int)round(color.greenComponent*255),(int)round(color.blueComponent*255)];
}
static NSDictionary* RadiusDefaultLook(NSString* hex) {
  return @{@"appearance":@"inherit",@"colors":@[@{@"hex":hex ?: @"#7DAFEF",@"x":@0.38,@"y":@0.25}],
    @"glass":@YES,@"transparency":@1,@"grain":@0.05,@"shiftWithTabs":@NO,@"takeSiteColor":@NO,@"drawings":@"none"};
}
static NSColor* RadiusLookFieldColor(NSPoint p) {
  CGFloat dx=(p.x-0.5)*2,dy=(p.y-0.48)*2;
  CGFloat hue=fmod(atan2(dy,dx)/(2*M_PI)+0.96+1,1);
  return [NSColor colorWithHue:hue saturation:MIN(0.9,hypot(dx,dy)*0.9) brightness:0.94 alpha:1];
}
static NSPoint RadiusLookPointForColor(NSColor* color) {
  color=[color colorUsingColorSpace:NSColorSpace.sRGBColorSpace]; CGFloat h=0,s=0,b=0,a=0;
  [color getHue:&h saturation:&s brightness:&b alpha:&a];
  CGFloat angle=(h-0.96)*2*M_PI,r=s/1.8;
  return NSMakePoint(MAX(0,MIN(1,0.5+cos(angle)*r)),MAX(0,MIN(1,0.48+sin(angle)*r)));
}
@interface RadiusSettingsColorField : NSView
@property(nonatomic,strong) NSMutableArray<NSColor*>* colors;
@property(nonatomic,strong) NSMutableArray<NSValue*>* points;
@property(nonatomic) NSInteger selectedPoint;
@property(nonatomic) BOOL tabExitsAfterLastPoint;
@property(nonatomic,copy) void (^onChange)(void);
@property(nonatomic,copy) void (^onCommit)(void);
@end

@implementation RadiusSettingsColorField
- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }
- (instancetype)initWithFrame:(NSRect)frame {
  self=[super initWithFrame:frame]; if(self){
    self.colors=[@[HexColor(0x7DAFEF)] mutableCopy]; self.points=[@[[NSValue valueWithPoint:RadiusLookPointForColor(self.colors[0])]] mutableCopy];
    self.accessibilityElement=YES; self.accessibilityRole=NSAccessibilityGroupRole; self.accessibilityLabel=@"Color field";
    self.accessibilityHelp=@"Select a color point. Drag to change its color. Use arrow keys to adjust; Tab selects the next point.";
  } return self;
}
- (NSPoint)position:(NSInteger)index {
  NSPoint p=self.points[index].pointValue;
  return NSMakePoint(8+p.x*(self.bounds.size.width-16),8+p.y*(self.bounds.size.height-16));
}
- (void)drawRect:(NSRect)dirtyRect {
  for(CGFloat y=6;y<self.bounds.size.height;y+=10) for(CGFloat x=6;x<self.bounds.size.width;x+=10){
    NSPoint p=NSMakePoint((x-8)/(self.bounds.size.width-16),(y-8)/(self.bounds.size.height-16));
    CGFloat proximity=0;
    for(NSValue* value in self.points){NSPoint q=value.pointValue;proximity=MAX(proximity,exp(-10*(pow(p.x-q.x,2)+pow(p.y-q.y,2))));}
    [[RadiusLookFieldColor(p) colorWithAlphaComponent:0.3+0.65*proximity] setFill];
    CGFloat d=2.5+2.0*proximity; [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(x-d/2,y-d/2,d,d)] fill];
  }
  // Active point is drawn last so overlapping dots remain selectable/readable.
  for(NSInteger pass=0;pass<2;pass++) for(NSInteger i=0;i<(NSInteger)self.points.count;i++){
    if((i==self.selectedPoint)!=(pass==1))continue;
    NSPoint p=[self position:i]; CGFloat d=i==self.selectedPoint?34:24;
    NSRect r=NSMakeRect(p.x-d/2,p.y-d/2,d,d);
    [NSGraphicsContext saveGraphicsState];NSShadow* shadow=[[NSShadow alloc]init];shadow.shadowColor=[NSColor.blackColor colorWithAlphaComponent:0.25];shadow.shadowBlurRadius=4;shadow.shadowOffset=NSMakeSize(0,-1);[shadow set];
    [NSColor.whiteColor setFill];[[NSBezierPath bezierPathWithOvalInRect:r]fill];[NSGraphicsContext restoreGraphicsState];
    [self.colors[i] setFill];[[NSBezierPath bezierPathWithOvalInRect:NSInsetRect(r,3,3)]fill];
  }
}
- (void)changed {
  self.needsDisplay=YES; self.accessibilityValue=[NSString stringWithFormat:@"Color %ld of %lu, %@",(long)self.selectedPoint+1,(unsigned long)self.colors.count,RadiusLookHex(self.colors[self.selectedPoint])];
  if(self.onChange)self.onChange();
}
- (void)movePoint:(NSPoint)p {
  p.x=MAX(0,MIN(1,p.x));p.y=MAX(0,MIN(1,p.y));self.points[self.selectedPoint]=[NSValue valueWithPoint:p];self.colors[self.selectedPoint]=RadiusLookFieldColor(p);[self changed];
}
- (void)mouseDown:(NSEvent*)event {
  NSPoint p=[self convertPoint:event.locationInWindow fromView:nil];CGFloat distance=CGFLOAT_MAX;NSInteger nearest=0;
  for(NSInteger i=0;i<(NSInteger)self.points.count;i++){NSPoint q=[self position:i];CGFloat d=hypot(p.x-q.x,p.y-q.y);if(d<distance){distance=d;nearest=i;}}
  if(distance<24)self.selectedPoint=nearest;
  else [self movePoint:NSMakePoint((p.x-8)/(self.bounds.size.width-16),(p.y-8)/(self.bounds.size.height-16))];
  [self.window makeFirstResponder:self];[self changed];
}
- (void)mouseDragged:(NSEvent*)event {NSPoint p=[self convertPoint:event.locationInWindow fromView:nil];[self movePoint:NSMakePoint((p.x-8)/(self.bounds.size.width-16),(p.y-8)/(self.bounds.size.height-16))];}
- (void)mouseUp:(NSEvent*)event {if(self.onCommit)self.onCommit();}
- (void)keyDown:(NSEvent*)event {
  if(event.keyCode==48){
    if(self.tabExitsAfterLastPoint){BOOL backward=(event.modifierFlags&NSEventModifierFlagShift)!=0;
      if((backward&&self.selectedPoint==0)||(!backward&&self.selectedPoint+1>=(NSInteger)self.points.count)){
        if(backward)[self.window selectPreviousKeyView:self];else [self.window selectNextKeyView:self];return;}
      self.selectedPoint+=backward?-1:1;
    }else self.selectedPoint=(self.selectedPoint+1)%self.points.count;
    [self changed];return;}
  if(event.keyCode>=123&&event.keyCode<=126){NSPoint p=self.points[self.selectedPoint].pointValue;CGFloat step=(event.modifierFlags&NSEventModifierFlagShift)?0.05:0.01;
    if(event.keyCode==123)p.x-=step;if(event.keyCode==124)p.x+=step;if(event.keyCode==125)p.y+=step;if(event.keyCode==126)p.y-=step;
    [self movePoint:p];if(self.onCommit)self.onCommit();return;}
  [super keyDown:event];
}
@end

// Track drawing and tracking use exactly the same geometry, including the
// separate Glass endpoint. Input follows the pointer; it has no animation delay.
@interface RadiusSettingsTextureSlider : NSControl
@property(nonatomic) BOOL grain;
@property(nonatomic) BOOL glass;
@property(nonatomic,strong) NSColor* tint;
@property(nonatomic,copy) void (^onCommit)(void);
@property(nonatomic,weak) NSTextField* valueLabel;
@property(nonatomic,strong) NSTrackingArea* hoverArea;
@property(nonatomic) BOOL hovered;
@property(nonatomic) BOOL dragging;
- (void)updateValueLabel;
@end
@implementation RadiusSettingsTextureSlider
- (BOOL)isFlipped {return YES;}
- (BOOL)acceptsFirstResponder {return YES;}
- (instancetype)initWithFrame:(NSRect)frame {
  self=[super initWithFrame:frame];if(self){
    self.accessibilityElement=YES;self.accessibilityRole=NSAccessibilitySliderRole;
    self.accessibilityMinValue=@0;self.accessibilityMaxValue=@1;
  }return self;
}
- (CGFloat)trackWidth {return MAX(1,self.bounds.size.width-(self.grain?24:48));}
- (CGFloat)thumbX {return 12+self.doubleValue*[self trackWidth];}
- (NSString*)valueText {
  return self.grain?[NSString stringWithFormat:@"Grain %.0f%%",self.doubleValue*100]:self.glass?@"Glass":[NSString stringWithFormat:@"Transparency %.0f%%",self.doubleValue*100];
}
- (void)updateValueLabel {
  self.accessibilityLabel=[self valueText];self.accessibilityValue=@(self.doubleValue);
  NSTextField* label=self.valueLabel;if(!label)return;
  label.stringValue=[self valueText];[label sizeToFit];
  CGFloat width=label.frame.size.width+12;
  CGFloat x=(!self.grain&&self.glass)?self.bounds.size.width-18:[self thumbX];
  NSPoint anchor=[self convertPoint:NSMakePoint(x,NSMidY(self.bounds)-32) toView:label.superview];
  label.frame=NSMakeRect(MAX(4,MIN(label.superview.bounds.size.width-width-4,anchor.x-width/2)),anchor.y,width,18);
  label.hidden=!(self.hovered||self.dragging||self.window.firstResponder==self);
}
- (void)updateTrackingAreas {
  [super updateTrackingAreas];if(self.hoverArea)[self removeTrackingArea:self.hoverArea];
  self.hoverArea=[[NSTrackingArea alloc]initWithRect:NSZeroRect options:NSTrackingMouseEnteredAndExited|NSTrackingActiveInActiveApp|NSTrackingInVisibleRect owner:self userInfo:nil];
  [self addTrackingArea:self.hoverArea];
}
- (void)mouseEntered:(NSEvent*)event {self.hovered=YES;[self updateValueLabel];}
- (void)mouseExited:(NSEvent*)event {self.hovered=NO;[self updateValueLabel];}
- (BOOL)becomeFirstResponder {BOOL result=[super becomeFirstResponder];self.needsDisplay=YES;[self updateValueLabel];if(result)self.valueLabel.hidden=NO;return result;}
- (BOOL)resignFirstResponder {BOOL result=[super resignFirstResponder];self.needsDisplay=YES;self.valueLabel.hidden=!(self.hovered||self.dragging);return result;}
- (void)viewWillMoveToWindow:(NSWindow*)window {
  if(!window){self.dragging=NO;self.hovered=NO;self.valueLabel.hidden=YES;}
  [super viewWillMoveToWindow:window];
}
// Reveal a stationary wave up to the thumb, then a straight track. Neither
// phase nor amplitude depends on dragging, time, or the selected value. The
// thumb covers the join; no taper or settling animation moves visible peaks.
- (CGFloat)waveOffsetAtX:(CGFloat)x {
  CGFloat selected=(self.glass?1:self.doubleValue)*[self trackWidth];
  if(x>=selected||selected<=0)return 0;
  return sin(x/7.5)*4.5;
}
- (CGFloat)grainOpacityAtX:(CGFloat)x {
  CGFloat selected=self.doubleValue*[self trackWidth];
  CGFloat active=MAX(0,MIN(1,(selected-x+3)/6));
  return (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast?0.34:0.22)+active*0.46;
}
- (void)drawRect:(NSRect)dirtyRect {
  CGFloat w=[self trackWidth],cy=NSMidY(self.bounds);
  if(self.grain){
    // Seeded speckles stay in place between draws: dragging reveals texture,
    // rather than regenerating noise or making the preview shimmer.
    uint32_t seed=0x52414449;
    auto randomUnit=[&seed](){seed=1664525u*seed+1013904223u;return (seed>>8)/16777216.0;};
    for(NSInteger i=0;i<760;i++){
      CGFloat u=randomUnit(),y=randomUnit(),d=0.7+randomUnit()*1.35,density=randomUnit();
      if(density>0.45+u*0.55)continue;
      CGFloat x=u*(w-2);
      [[NSColor.labelColor colorWithAlphaComponent:[self grainOpacityAtX:x]]setFill];
      [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(12+x,cy-8+y*14,d,d)]fill];
    }
  }else{[[NSColor.labelColor colorWithAlphaComponent:NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast?0.85:0.48]setStroke];NSBezierPath* wave=[NSBezierPath bezierPath];wave.lineWidth=1.5;wave.lineCapStyle=NSLineCapStyleRound;
    for(CGFloat x=0;x<=w;x++){NSPoint p=NSMakePoint(12+x,cy+[self waveOffsetAtX:x]);if(x==0)[wave moveToPoint:p];else[wave lineToPoint:p];}[wave stroke];}
  if(!self.glass||self.grain){NSRect knob=NSMakeRect([self thumbX]-4.5,cy-13,9,26);[NSGraphicsContext saveGraphicsState];NSShadow* s=[[NSShadow alloc]init];s.shadowColor=[NSColor.blackColor colorWithAlphaComponent:0.22];s.shadowBlurRadius=3;[s set];[NSColor.whiteColor setFill];NSBezierPath* thumb=[NSBezierPath bezierPathWithRoundedRect:knob xRadius:4.5 yRadius:4.5];[thumb fill];[NSGraphicsContext restoreGraphicsState];
    [[NSColor.labelColor colorWithAlphaComponent:NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast?0.7:0.16]setStroke];thumb.lineWidth=0.75;[thumb stroke];
    if(self.window.firstResponder==self){[NSColor.keyboardFocusIndicatorColor setStroke];[[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(knob,-2,-2) xRadius:6 yRadius:6]stroke];}}
  if(!self.grain){NSRect dot=NSMakeRect(self.bounds.size.width-30,cy-12,24,24);if(self.glass){[NSColor.whiteColor setFill];[[NSBezierPath bezierPathWithOvalInRect:NSInsetRect(dot,-2,-2)]fill];}
    [(self.tint?:NSColor.controlColor) setFill];[[NSBezierPath bezierPathWithOvalInRect:NSInsetRect(dot,2,2)]fill];
    [[NSColor.labelColor colorWithAlphaComponent:0.15]setStroke];[[NSBezierPath bezierPathWithOvalInRect:dot]stroke];}
}
- (void)publish {
  [self updateValueLabel];self.needsDisplay=YES;[self sendAction:self.action to:self.target];
}
- (void)track:(NSEvent*)event {
  NSPoint p=[self convertPoint:event.locationInWindow fromView:nil];
  self.glass=!self.grain&&p.x>self.bounds.size.width-34;self.doubleValue=MAX(0,MIN(1,(p.x-12)/[self trackWidth]));
  [self publish];
}
- (void)mouseDown:(NSEvent*)event {if(!self.enabled)return;self.dragging=YES;[self.window makeFirstResponder:self];[self track:event];}
- (void)mouseDragged:(NSEvent*)event {if(self.dragging)[self track:event];}
- (void)mouseUp:(NSEvent*)event {if(!self.dragging)return;self.dragging=NO;[self updateValueLabel];if(self.onCommit)self.onCommit();}
- (BOOL)accessibilityPerformIncrement {if(!self.grain&&self.doubleValue>=1)self.glass=YES;else self.doubleValue=MIN(1,self.doubleValue+0.05);[self publish];if(self.onCommit)self.onCommit();return YES;}
- (BOOL)accessibilityPerformDecrement {if(self.glass)self.glass=NO;else self.doubleValue=MAX(0,self.doubleValue-0.05);[self publish];if(self.onCommit)self.onCommit();return YES;}
- (void)keyDown:(NSEvent*)event {if(event.keyCode==123||event.keyCode==125)[self accessibilityPerformDecrement];else if(event.keyCode==124||event.keyCode==126)[self accessibilityPerformIncrement];else [super keyDown:event];}
@end

// A quiet, separate footer for editing the number of points, not another row
// floating over the dot field. Semantic colors follow the popup's appearance.
@interface RadiusSettingsColorPointButton : RadiusSettingsActionButton
@end
@implementation RadiusSettingsColorPointButton
- (instancetype)initWithFrame:(NSRect)frame {
  self=[super initWithFrame:frame];if(self){
    [self setButtonType:NSButtonTypeMomentaryChange];
    self.plain=YES;
    // Give the transparent button its own backing store; clearing a shared
    // backing store could otherwise erase the color-actions footer beneath it.
    self.wantsLayer=YES;
  }return self;
}
- (BOOL)isOpaque {return NO;}
- (void)drawRect:(NSRect)dirtyRect {
  [NSColor.clearColor setFill];NSRectFillUsingOperation(dirtyRect,NSCompositingOperationCopy);
  [super drawRect:dirtyRect];
}
- (void)finishClick {
  self.state=NSControlStateValueOff;[self highlight:NO];
  [self.hoverTracker refresh];self.needsDisplay=YES;
}
- (void)mouseDown:(NSEvent*)event {
  @try {[super mouseDown:event];} @finally {[self finishClick];}
}
- (void)performClick:(id)sender {
  @try {[super performClick:sender];} @finally {[self finishClick];}
}
@end

@interface RadiusSettingsColorActions : FlippedView
@end
@implementation RadiusSettingsColorActions
- (void)drawRect:(NSRect)dirtyRect {
  [[NSColor.labelColor colorWithAlphaComponent:0.025]setFill];NSRectFillUsingOperation(self.bounds,NSCompositingOperationSourceOver);
  [[NSColor.separatorColor colorWithAlphaComponent:0.35]setFill];NSRectFillUsingOperation(NSMakeRect(0,0,self.bounds.size.width,0.5),NSCompositingOperationSourceOver);
}
@end

@interface RadiusSettingsLookSwatch : RadiusSettingsActionButton
@property(nonatomic,strong) NSArray<NSColor*>* colors;
@end
@implementation RadiusSettingsLookSwatch
- (void)drawRect:(NSRect)dirtyRect {
  NSRect r=NSInsetRect(self.bounds,2,2);NSBezierPath* path=[NSBezierPath bezierPathWithOvalInRect:r];
  [NSGraphicsContext saveGraphicsState];[path addClip];
  if(self.colors.count>1){NSGradient* g=[[NSGradient alloc]initWithColors:self.colors];[g drawInRect:r angle:35];}else{[self.colors.firstObject setFill];[path fill];}
  [NSGraphicsContext restoreGraphicsState];[[NSColor.labelColor colorWithAlphaComponent:0.14]setStroke];path.lineWidth=1;[path stroke];
}
@end
@interface RadiusSettingsLookDrawingButton : RadiusSettingsActionButton
@property(nonatomic,copy) NSString* drawing;
@end
@implementation RadiusSettingsLookDrawingButton
- (void)drawRect:(NSRect)dirtyRect {
  NSRect r=NSInsetRect(self.bounds,2,2);[[NSColor.labelColor colorWithAlphaComponent:0.055]setFill];NSBezierPath* card=[NSBezierPath bezierPathWithRoundedRect:r xRadius:8 yRadius:8];[card fill];
  [[NSColor.labelColor colorWithAlphaComponent:self.state==NSControlStateValueOn?0.8:0.10]setStroke];card.lineWidth=self.state==NSControlStateValueOn?2:0.5;[card stroke];
  if([self.drawing isEqual:@"none"])return;
  // Original line art using platform symbols.
  NSString* symbol=[self.drawing isEqual:@"browser"]?@"globe":[self.drawing isEqual:@"life"]?@"leaf":@"moon.stars";
  NSImage* image=RadiusSettingsControlImage([NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil],NSColor.secondaryLabelColor);
  [image drawInRect:NSInsetRect(r,14,14) fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:0.5 respectFlipped:YES hints:nil];
}
@end

@interface RadiusSettingsColorEditor : FlippedView
@property(nonatomic,strong) RadiusSettingsColorField* field;
@property(nonatomic,copy) void (^onChange)(NSArray<NSColor*>* colors,NSArray<NSValue*>* points);
@property(nonatomic,copy) void (^onTextureChange)(double variation,double grain);
@property(nonatomic,copy) void (^onLookPreview)(NSDictionary* look);
@property(nonatomic,copy) void (^onLookCommit)(NSDictionary* look);
@property(nonatomic,copy) void (^onSizeChange)(NSSize size);
@property(nonatomic) double variation;
@property(nonatomic) double grain;
@property(nonatomic,strong) NSMutableDictionary* look;
@property(nonatomic,strong) NSDictionary* initialLook;
@property(nonatomic,strong) RadiusSettingsTextureSlider* glassSlider;
@property(nonatomic,strong) RadiusSettingsTextureSlider* grainSlider;
@property(nonatomic,strong) RadiusSettingsColorActions* colorActions;
@property(nonatomic,strong) NSButton* addButton;
@property(nonatomic,strong) NSButton* removeButton;
@property(nonatomic,strong) NSView* footer;
@property(nonatomic,strong) NSView* palette;
@property(nonatomic,strong) RadiusSettingsSegmentedControl* appearancePicker;
@property(nonatomic) NSInteger palettePage;
@property(nonatomic) BOOL colorsOnly;
@property(nonatomic) BOOL colorsAndTextureOnly;
- (void)configureLook:(NSDictionary*)look;
- (NSDictionary*)lookValue;
@end
@implementation RadiusSettingsColorEditor
- (instancetype)initWithFrame:(NSRect)frame {
  frame.size=NSMakeSize(288,584);self=[super initWithFrame:frame];if(!self)return nil;
  NSView* fieldPlate=[[FlippedView alloc]initWithFrame:NSMakeRect(12,12,264,198)];fieldPlate.wantsLayer=YES;fieldPlate.layer.backgroundColor=[NSColor.labelColor colorWithAlphaComponent:0.025].CGColor;fieldPlate.layer.cornerRadius=12;fieldPlate.layer.masksToBounds=YES;[self addSubview:fieldPlate];
  self.field=[[RadiusSettingsColorField alloc]initWithFrame:NSMakeRect(0,0,264,168)];[fieldPlate addSubview:self.field];
  self.appearancePicker=[[RadiusSettingsSegmentedControl alloc]initWithFrame:NSMakeRect(104,14,80,28)];self.appearancePicker.segmentCount=3;
  NSArray* symbols=@[@"sparkles",@"sun.max.fill",@"moon.stars.fill"];NSArray* labels=@[@"As Appearance",@"Light",@"Dark"];
  for(NSInteger i=0;i<3;i++){[self.appearancePicker setWidth:26 forSegment:i];[self.appearancePicker setImage:[NSImage imageWithSystemSymbolName:symbols[i] accessibilityDescription:labels[i]] forSegment:i];[self.appearancePicker setToolTip:labels[i] forSegment:i];}
  self.appearancePicker.target=self;self.appearancePicker.action=@selector(changeAppearance:);self.appearancePicker.accessibilityLabel=@"Space appearance";[self addSubview:self.appearancePicker];
  RadiusSettingsActionButton* reset=[RadiusSettingsActionButton buttonWithTitle:@"•••" target:self action:@selector(showReset:)];reset.plain=YES;reset.frame=NSMakeRect(248,14,26,26);reset.accessibilityLabel=@"More Look options";[self addSubview:reset];
  // Keep the menu visible over every color using the shared native glass.
  RadiusSettingsUpdateControlBackdrop(reset,13);
  self.colorActions=[[RadiusSettingsColorActions alloc]initWithFrame:NSMakeRect(0,168,264,30)];self.colorActions.accessibilityRole=NSAccessibilityGroupRole;self.colorActions.accessibilityLabel=@"Color points";[fieldPlate addSubview:self.colorActions];
  for(NSInteger i=0;i<2;i++){RadiusSettingsColorPointButton* b=[RadiusSettingsColorPointButton buttonWithTitle:i?@"+":@"−" target:self action:i?@selector(addColor:):@selector(removeColor:)];b.frame=NSMakeRect(104+i*30,2,26,26);b.accessibilityLabel=i?@"Add color":@"Remove color";[self.colorActions addSubview:b];if(i)self.addButton=b;else self.removeButton=b;}
  self.palette=[[FlippedView alloc]initWithFrame:NSMakeRect(12,218,264,32)];[self addSubview:self.palette];
  self.glassSlider=[[RadiusSettingsTextureSlider alloc]initWithFrame:NSMakeRect(12,256,264,30)];self.glassSlider.target=self;self.glassSlider.action=@selector(textureChanged:);[self addSubview:self.glassSlider];
  self.grainSlider=[[RadiusSettingsTextureSlider alloc]initWithFrame:NSMakeRect(12,292,264,30)];self.grainSlider.grain=YES;self.grainSlider.target=self;self.grainSlider.action=@selector(textureChanged:);[self addSubview:self.grainSlider];
  for(RadiusSettingsTextureSlider* slider in @[self.glassSlider,self.grainSlider]){
    NSTextField* label=[ClickThroughTextField labelWithString:@""];label.font=[NSFont systemFontOfSize:11 weight:NSFontWeightSemibold];label.alignment=NSTextAlignmentCenter;
    label.textColor=NSColor.controlBackgroundColor;label.drawsBackground=YES;label.backgroundColor=NSColor.labelColor;
    label.wantsLayer=YES;label.layer.cornerRadius=5;label.layer.masksToBounds=YES;label.hidden=YES;label.accessibilityElement=NO;
    [self addSubview:label];slider.valueLabel=label;
  }
  __weak RadiusSettingsColorEditor* weakSelf=self;
  self.field.onChange=^{[weakSelf preview];};self.field.onCommit=^{[weakSelf commit];};self.glassSlider.onCommit=^{[weakSelf commit];};self.grainSlider.onCommit=^{[weakSelf commit];};
  [self configureLook:RadiusDefaultLook(@"#7DAFEF")];return self;
}
- (void)configureLook:(NSDictionary*)look {
  self.initialLook=look;self.look=[look mutableCopy];self.field.colors=[NSMutableArray array];self.field.points=[NSMutableArray array];
  for(NSDictionary* color in look[@"colors"]){[self.field.colors addObject:RadiusLookColor(color[@"hex"])];[self.field.points addObject:[NSValue valueWithPoint:NSMakePoint([color[@"x"] doubleValue],[color[@"y"] doubleValue])]];}
  self.field.selectedPoint=0;self.appearancePicker.selectedSegment=[@[@"inherit",@"light",@"dark"] indexOfObject:look[@"appearance"]];
  self.glassSlider.doubleValue=[look[@"transparency"] doubleValue];self.glassSlider.glass=[look[@"glass"] boolValue];self.grainSlider.doubleValue=[look[@"grain"] doubleValue];
  [self rebuildPalette];[self rebuildFooter];[self preview];
}
- (NSDictionary*)lookValue {
  NSMutableArray* colors=[NSMutableArray array];for(NSUInteger i=0;i<self.field.colors.count;i++){NSPoint p=self.field.points[i].pointValue;[colors addObject:@{@"hex":RadiusLookHex(self.field.colors[i]),@"x":@(p.x),@"y":@(p.y)}];}
  NSMutableDictionary* value=[self.look mutableCopy];value[@"colors"]=colors;value[@"glass"]=@(self.glassSlider.glass);value[@"transparency"]=@(self.glassSlider.doubleValue);value[@"grain"]=@(self.grainSlider.doubleValue);return value;
}
- (void)preview {
  self.field.needsDisplay=YES;self.addButton.enabled=self.field.colors.count<3;self.removeButton.enabled=self.field.colors.count>1;
  self.glassSlider.tint=self.field.colors.firstObject;self.glassSlider.needsDisplay=YES;self.grainSlider.needsDisplay=YES;
  [self.glassSlider updateValueLabel];[self.grainSlider updateValueLabel];
  if(self.onChange)self.onChange(self.field.colors,self.field.points);if(self.onLookPreview)self.onLookPreview([self lookValue]);
}
- (void)commit {[self preview];if(self.onLookCommit)self.onLookCommit([self lookValue]);}
- (void)changeAppearance:(id)sender {self.look[@"appearance"]=@[@"inherit",@"light",@"dark"][self.appearancePicker.selectedSegment];[self commit];}
- (void)textureChanged:(RadiusSettingsTextureSlider*)sender {self.variation=self.glassSlider.doubleValue;self.grain=self.grainSlider.doubleValue;if(self.onTextureChange)self.onTextureChange(self.variation,self.grain);[self preview];}
- (void)addColor:(id)sender {if(self.field.colors.count>=3)return;NSPoint p=NSMakePoint(0.65,0.65);[self.field.points addObject:[NSValue valueWithPoint:p]];[self.field.colors addObject:RadiusLookFieldColor(p)];self.field.selectedPoint=self.field.colors.count-1;[self rebuildFooter];[self commit];}
- (void)removeColor:(id)sender {if(self.field.colors.count<=1)return;[self.field.colors removeObjectAtIndex:self.field.selectedPoint];[self.field.points removeObjectAtIndex:self.field.selectedPoint];self.field.selectedPoint=MAX(0,self.field.selectedPoint-1);[self rebuildFooter];[self commit];}
- (void)showReset:(NSView*)sender {NSMenu* menu=[[NSMenu alloc]init];NSMenuItem* item=[menu addItemWithTitle:@"Reset" action:@selector(resetLook:) keyEquivalent:@""];item.target=self;RadiusSettingsPresentMenu(menu,sender);}
- (void)resetLook:(id)sender {
  NSMutableDictionary* value=(self.colorsOnly||self.colorsAndTextureOnly)?[[self lookValue] mutableCopy]:[RadiusDefaultLook(@"#7DAFEF") mutableCopy];
  if(self.colorsOnly||self.colorsAndTextureOnly)value[@"colors"]=RadiusDefaultLook(@"#7DAFEF")[@"colors"];
  if(self.colorsAndTextureOnly)for(NSString* key in @[@"glass",@"transparency",@"grain"])value[key]=RadiusDefaultLook(@"#7DAFEF")[key];
  [self configureLook:value];[self commit];
}
- (void)setColorsOnly:(BOOL)value {
  _colorsOnly=value;self.appearancePicker.hidden=value||self.colorsAndTextureOnly;self.glassSlider.hidden=value;self.grainSlider.hidden=value;
  [self rebuildFooter];
}
- (void)setColorsAndTextureOnly:(BOOL)value {
  _colorsAndTextureOnly=value;self.appearancePicker.hidden=value||self.colorsOnly;
  [self rebuildFooter];
}
- (NSArray*)paletteSets {
  NSArray* base=@[@0xEEE7E2,@0xDF85B6,@0x9B6096,@0xE64D76,@0xF17B59,@0xF1D861,@0x68DCA0,@0x6DB5CA,@0x746989];
  NSMutableArray* sets=[NSMutableArray array];
  for(NSUInteger i=0;i<base.count;i++){
    NSColor* c=HexColor([base[i]unsignedIntValue]);
    if(self.palettePage==1)[sets addObject:@[c,HexColor([base[(i+2)%base.count]unsignedIntValue]),HexColor([base[(i+4)%base.count]unsignedIntValue])]];
    else if(self.palettePage==2)[sets addObject:@[[c blendedColorWithFraction:0.65 ofColor:NSColor.whiteColor]]];
    else [sets addObject:@[c]];
  }return sets;
}
- (void)rebuildPalette {
  for(NSView* v in self.palette.subviews.copy)[v removeFromSuperview];
  NSArray* sets=[self paletteSets];
  for(NSInteger i=0;i<9;i++){RadiusSettingsLookSwatch* b=[RadiusSettingsLookSwatch buttonWithTitle:@"" target:self action:@selector(pickColor:)];b.colors=sets[i];b.tag=i;b.frame=NSMakeRect(26+i*24,4,22,22);b.accessibilityLabel=[NSString stringWithFormat:@"%@ %ld",@[@"Colors",@"Gradients",@"Pastels"][self.palettePage],(long)i+1];[self.palette addSubview:b];}
  for(NSInteger i=0;i<2;i++){RadiusSettingsActionButton* b=[RadiusSettingsActionButton buttonWithTitle:i?@"›":@"‹" target:self action:@selector(changePalette:)];b.tag=i?1:-1;b.plain=YES;b.frame=NSMakeRect(i?244:0,4,20,22);b.enabled=i?self.palettePage<2:self.palettePage>0;b.accessibilityLabel=i?@"More colors":@"Previous colors";[self.palette addSubview:b];}
}
- (void)changePalette:(NSButton*)sender {self.palettePage=MAX(0,MIN(2,self.palettePage+sender.tag));[self rebuildPalette];}
- (void)pickColor:(NSButton*)sender {self.field.colors=[[[self paletteSets] objectAtIndex:sender.tag] mutableCopy];self.field.points=[NSMutableArray array];for(NSColor* c in self.field.colors)[self.field.points addObject:[NSValue valueWithPoint:RadiusLookPointForColor(c)]];self.field.selectedPoint=0;[self rebuildFooter];[self commit];}
- (void)toggleLook:(NSButton*)sender {self.look[sender.identifier]=@(sender.state==NSControlStateValueOn);[self commit];}
- (void)chooseDrawing:(NSButton*)sender {self.look[@"drawings"]=sender.identifier;[self rebuildFooter];[self commit];}
- (void)rebuildFooter {
  if(self.colorsOnly||self.colorsAndTextureOnly){[self.footer removeFromSuperview];self.footer=nil;NSSize size=NSMakeSize(288,self.colorsOnly?262:334);
    if(self.onSizeChange)self.onSizeChange(size);else self.frameSize=size;return;}
  [self.footer removeFromSuperview];self.footer=[[FlippedView alloc]initWithFrame:NSMakeRect(12,334,264,240)];[self addSubview:self.footer];CGFloat y=0;
  NSArray* rows=@[@[@"shiftWithTabs",@"Shift with tabs",@"Each new tab moves your colors\na step."],@[@"takeSiteColor",@"Take the site’s color",@"Pages that have one tint a color\nof yours."]];
  for(NSArray* row in rows){if([row[0] isEqual:@"shiftWithTabs"]&&self.field.colors.count==1)continue;
    if(y>0)[self.footer addSubview:[[RadiusSettingsDividerView alloc]initWithFrame:NSMakeRect(0,y-7,264,0.5)]];
    NSTextField* title=[NSTextField labelWithString:row[1]];title.font=[NSFont systemFontOfSize:13];title.frame=NSMakeRect(0,y+3,208,18);[self.footer addSubview:title];
    NSTextField* caption=[NSTextField wrappingLabelWithString:row[2]];caption.font=[NSFont systemFontOfSize:12];caption.textColor=NSColor.secondaryLabelColor;caption.frame=NSMakeRect(0,y+22,218,32);[self.footer addSubview:caption];
    NSSwitch* toggle=[[NSSwitch alloc]initWithFrame:NSMakeRect(220,y,42,24)];toggle.controlSize=NSControlSizeMini;toggle.identifier=row[0];toggle.accessibilityLabel=row[1];toggle.state=[self.look[row[0]]boolValue]?NSControlStateValueOn:NSControlStateValueOff;toggle.target=self;toggle.action=@selector(toggleLook:);[self.footer addSubview:toggle];
    y+=64;
  }
  NSSize size=NSMakeSize(288,334+y);self.footer.frameSize=NSMakeSize(264,y);
  // The mounted popup owns resizing; only size ourselves before it is attached.
  if(self.onSizeChange)self.onSizeChange(size);else self.frameSize=size;
}
@end
