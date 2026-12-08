// Native, passive recreation of the reference folder chooser. No filesystem,
// NSOpenPanel, input handler, or actionable control is involved.
static constexpr CGFloat RadiusNuxFolderChooserWidth = 620;
static constexpr CGFloat RadiusNuxFolderControlHeight = 28;
static constexpr CGFloat RadiusNuxFolderRowHeight = 22;
static constexpr CGFloat RadiusNuxFolderHeaderBottom = 72;
static constexpr CGFloat RadiusNuxFolderFooterHeight = 48;

// AppKit paints compact native bezels; the passive host never registers an
// action or becomes first responder. Text stays readable at 13pt.
@interface RadiusNuxFolderControl : RadiusSettingsNuxDemoSurface
@property(nonatomic,strong) NSButtonCell* nativeCell;
@property(nonatomic) BOOL toolbar;
@end
@implementation RadiusNuxFolderControl
- (instancetype)initWithFrame:(NSRect)frame {
  self=[super initWithFrame:frame];if(!self)return nil;
  self.nativeCell=[[NSButtonCell alloc]initTextCell:@""];
  self.nativeCell.buttonType=NSButtonTypeMomentaryPushIn;
  self.nativeCell.bordered=YES;self.nativeCell.controlSize=NSControlSizeSmall;
  self.nativeCell.focusRingType=NSFocusRingTypeNone;
  return self;
}
- (BOOL)acceptsFirstResponder{return NO;}
- (NSView*)hitTest:(NSPoint)point{return nil;}
- (void)drawRect:(NSRect)dirty {
  self.nativeCell.bezelStyle=NSBezelStyleRounded;
  [self.nativeCell drawBezelWithFrame:self.bounds inView:self];
}
@end

@interface RadiusNuxFolderPointer : FlippedView
@property(nonatomic) CGFloat clickProgress;
@end
@implementation RadiusNuxFolderPointer
- (NSView*)hitTest:(NSPoint)point {
  return nil;
}
- (void)drawRect:(NSRect)dirty {
  NSPoint tip = NSMakePoint(NSMidX(self.bounds), NSMidY(self.bounds));
  CGFloat progress = self.clickProgress;
  if (progress > 0 && progress < 1) {
    CGFloat radius = 5 + 9 * progress;
    NSBezierPath* ring = [NSBezierPath bezierPathWithOvalInRect:NSMakeRect(tip.x - radius, tip.y - radius, 2 * radius, 2 * radius)];
    [[NSColor.controlAccentColor colorWithAlphaComponent:0.65 * (1 - progress)] setStroke];
    ring.lineWidth = 2;
    [ring stroke];
  }
  NSCursor* arrow = NSCursor.arrowCursor;
  CGFloat scale = 1.25;
  NSPoint hotspot = arrow.hotSpot;
  NSSize size = arrow.image.size;
  NSRect imageRect = NSMakeRect(tip.x - hotspot.x * scale, tip.y - hotspot.y * scale, size.width * scale, size.height * scale);
  [arrow.image drawInRect:imageRect fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1 respectFlipped:YES hints:nil];
}
@end

@interface RadiusNuxFolderChooser : RadiusSettingsNuxDemoSurface
@property(nonatomic) NSSize laidOutSize;
@property(nonatomic, strong) RadiusNuxFolderPointer* pointer;
@property(nonatomic, weak) NSView* selectedRow;
@property(nonatomic, weak) RadiusNuxFolderControl* openControl;
- (void)showPointerTravel:(CGFloat)travel clickProgress:(CGFloat)click;
@end
@implementation RadiusNuxFolderChooser
- (instancetype)initWithFrame:(NSRect)frame {
  self=[super initWithFrame:frame];if(!self)return nil;
  self.identifier=@"nux-project-folder-chooser-ui";
  self.fillColor=NSColor.windowBackgroundColor;self.strokeColor=[NSColor.labelColor colorWithAlphaComponent:0.14];self.cornerRadius=10;
  self.wantsLayer=YES;self.layer.shadowColor=NSColor.blackColor.CGColor;
  self.layer.shadowOpacity=0.28;self.layer.shadowRadius=20;self.layer.shadowOffset=NSMakeSize(0,-8);
  self.accessibilityElement=YES;self.accessibilityRole=NSAccessibilityImageRole;
  self.accessibilityLabel = @"Choose project folder. Current folder: Projects. Selected folder: radius. README.md is unavailable. Open confirms the selected folder.";
  [self layout];return self;
}
- (void)drawRect:(NSRect)dirty {
  [super drawRect:dirty];
  CGFloat pixel=1/MAX(1,self.window.backingScaleFactor);
  [[NSColor.labelColor colorWithAlphaComponent:0.10]setFill];
  for(NSNumber* y in @[@48,@(RadiusNuxFolderHeaderBottom),@(NSHeight(self.bounds)-RadiusNuxFolderFooterHeight)])
    [[NSBezierPath bezierPathWithRect:NSMakeRect(1,y.doubleValue,NSWidth(self.bounds)-2,pixel)]fill];
}
- (BOOL)acceptsFirstResponder{return NO;}
- (NSView*)hitTest:(NSPoint)point{return nil;}
- (NSArray*)accessibilityChildren{return @[];}
- (NSTextField*)label:(NSString*)text frame:(NSRect)frame secondary:(BOOL)secondary {
  NSTextField* label=RadiusNuxDemoLabel(self,text,frame,13,NSFontWeightRegular,secondary);
  label.maximumNumberOfLines=1;label.cell.wraps=NO;label.cell.lineBreakMode=NSLineBreakByTruncatingTail;
  return label;
}
- (RadiusNuxFolderControl*)button:(NSString*)text frame:(NSRect)frame {
  RadiusNuxFolderControl* face=[[RadiusNuxFolderControl alloc]initWithFrame:frame];
  face.identifier=text;[self addSubview:face];
  if(!text.length)return face;
  NSTextField* label=RadiusNuxDemoLabel(face,text,NSZeroRect,13,NSFontWeightRegular,NO);
  CGFloat height=ceil([label.cell cellSize].height);
  label.frame=NSMakeRect(8,floor((NSHeight(frame)-height)/2),NSWidth(frame)-16,height);
  label.alignment=NSTextAlignmentCenter;
  return face;
}
- (void)symbol:(NSString*)name inView:(NSView*)view frame:(NSRect)frame {
  NSImageView* icon=[[NSImageView alloc]initWithFrame:frame];
  // Configure the vector before rendering, rather than scaling a pre-tinted
  // 12px bitmap: those rasterized toolbar glyphs were visibly fuzzy at Retina.
  icon.image=[[NSImage imageWithSystemSymbolName:name accessibilityDescription:nil]
    imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:12 weight:NSFontWeightRegular]];
  icon.contentTintColor=NSColor.secondaryLabelColor;
  icon.imageScaling=NSImageScaleProportionallyDown;
  [view addSubview:icon];
  icon.identifier=name;
}
- (void)toolbarButton:(NSString*)symbol frame:(NSRect)frame {
  RadiusNuxFolderControl* face=[self button:@"" frame:frame];face.identifier=symbol;face.toolbar=YES;
  [self symbol:symbol inView:face frame:NSMakeRect(8,7,14,14)];
  [self symbol:@"chevron.down" inView:face frame:NSMakeRect(29,10,8,8)];
}
- (void)folderIconInView:(NSView*)parent frame:(NSRect)frame {
  NSImageView* icon=[[NSImageView alloc]initWithFrame:frame];
  icon.image=[NSImage imageNamed:NSImageNameFolder];
  icon.imageScaling=NSImageScaleProportionallyUpOrDown;
  icon.identifier=@"nux-system-folder-icon";[parent addSubview:icon];
}
- (void)showPointerTravel:(CGFloat)travel clickProgress:(CGFloat)click {
  if (!self.selectedRow || !self.openControl) return;
  if (!self.pointer) {
    self.pointer = [[RadiusNuxFolderPointer alloc] initWithFrame:NSMakeRect(0, 0, 38, 38)];
    self.pointer.identifier = @"nux-project-folder-pointer";
    self.pointer.accessibilityElement = NO;
  }
  if (self.pointer.superview != self) [self addSubview:self.pointer positioned:NSWindowAbove relativeTo:nil];
  CGFloat eased = travel * travel * (3 - 2 * travel);
  NSRect row = self.selectedRow.frame, button = self.openControl.frame;
  NSPoint from = NSMakePoint(NSMinX(row) + 75, NSMidY(row));
  NSPoint to = NSMakePoint(NSMidX(button), NSMidY(button));
  NSPoint tip = NSMakePoint(from.x + (to.x - from.x) * eased, from.y + (to.y - from.y) * eased);
  self.pointer.frame = NSMakeRect(tip.x - 19, tip.y - 19, 38, 38);
  self.pointer.clickProgress = click;
  self.pointer.needsDisplay = YES;
  self.openControl.nativeCell.highlighted = click > 0 && click < 1;
  self.openControl.needsDisplay = YES;
}
- (void)setFrameSize:(NSSize)size{[super setFrameSize:size];[self layout];}
- (void)layout {
  [super layout];
  // Entrance motion changes position, not content. Rebuilding the subtree on
  // every AppKit pass invalidates constraints again and creates a layout loop.
  if(NSEqualSizes(self.laidOutSize,self.bounds.size))return;
  self.laidOutSize=self.bounds.size;
  for(NSView* child in self.subviews.copy)[child removeFromSuperview];
  CGFloat w=NSWidth(self.bounds),h=NSHeight(self.bounds);
  if(w<100||h<100)return;
  // Fixed-size typography; only the flexible name column and empty rows adapt.
  CGFloat controlHeight=RadiusNuxFolderControlHeight;
  RadiusNuxFolderControl* navigation=[self button:@"" frame:NSMakeRect(16,10,56,controlHeight)];navigation.identifier=@"navigation";navigation.toolbar=YES;
  [self symbol:@"chevron.left" inView:navigation frame:NSMakeRect(10,8,8,12)];
  [self symbol:@"chevron.right" inView:navigation frame:NSMakeRect(38,8,8,12)];
  [navigation addSubview:[[RadiusSettingsDividerView alloc]initWithFrame:NSMakeRect(28,1,0.5,26)]];
  [self toolbarButton:@"list.bullet" frame:NSMakeRect(80,10,44,controlHeight)];
  [self toolbarButton:@"square.grid.3x3" frame:NSMakeRect(132,10,44,controlHeight)];
  CGFloat locationWidth=156,locationX=floor((w-locationWidth)/2);
  RadiusNuxFolderControl* location=[self button:@"Projects" frame:NSMakeRect(locationX,10,locationWidth,controlHeight)];
  location.toolbar=YES;
  for(NSTextField* label in location.subviews)if([label isKindOfClass:NSTextField.class])
    {label.frame=NSMakeRect(32,label.frame.origin.y,locationWidth-58,NSHeight(label.frame));label.alignment=NSTextAlignmentLeft;}
  [self folderIconInView:location frame:NSMakeRect(10,6,16,16)];
  [self symbol:@"chevron.up.chevron.down" inView:location frame:NSMakeRect(locationWidth-19,8,9,12)];
  RadiusSettingsNuxDemoSurface* search=RadiusNuxDemoSurface(self,NSMakeRect(w-148,13,132,22),NSColor.textBackgroundColor,5);
  search.strokeColor=[NSColor.labelColor colorWithAlphaComponent:0.10];
  [self symbol:@"magnifyingglass" inView:search frame:NSMakeRect(7,4,14,14)];
  NSTextField* searchLabel=RadiusNuxDemoLabel(search,@"Search",NSMakeRect(26,2,98,18),13,NSFontWeightRegular,YES);
  searchLabel.maximumNumberOfLines=1;
  CGFloat left=14,right=w-14,sizeX=w-306,kindX=w-235,dateX=w-149;
  RadiusSettingsNuxDemoSurface* table=RadiusNuxDemoSurface(self,NSMakeRect(left,RadiusNuxFolderHeaderBottom,w-28,h-RadiusNuxFolderHeaderBottom-RadiusNuxFolderFooterHeight),NSColor.clearColor,4);
  table.wantsLayer=YES;table.layer.masksToBounds=YES;
  CGFloat rowHeight=RadiusNuxFolderRowHeight;
  NSUInteger rows=MAX(3,(NSUInteger)ceil(NSHeight(table.frame)/rowHeight));
  for(NSUInteger i=0;i<rows;i++)if(i%2==1)
    RadiusNuxDemoSurface(table,NSMakeRect(0,i*rowHeight,NSWidth(table.frame),rowHeight),
      NSColor.alternatingContentBackgroundColors[1],4);
  [self label:@"Today" frame:NSMakeRect(left+35,51,sizeX-left-44,20) secondary:YES];
  [self label:@"Size" frame:NSMakeRect(sizeX,51,65,20) secondary:YES];
  [self label:@"Kind" frame:NSMakeRect(kindX,51,80,20) secondary:YES];
  [self label:@"Date Added" frame:NSMakeRect(dateX,51,120,20) secondary:NO];
  [self symbol:@"chevron.down" inView:self frame:NSMakeRect(right-13,58,7,6)];
  for(NSNumber* x in @[@(sizeX-7),@(kindX-7),@(dateX-7)])
    [self addSubview:[[RadiusSettingsDividerView alloc]initWithFrame:NSMakeRect(x.doubleValue,53,1,14)]];
  NSArray* names=@[@"radius",@"src",@"README.md"];
  for(NSUInteger i=0;i<3;i++){
    CGFloat y=RadiusNuxFolderHeaderBottom+2+i*rowHeight;BOOL file=i==2;
    if(i==0){
      RadiusSettingsNuxDemoSurface* selection=RadiusNuxDemoSurface(self,NSMakeRect(left,y-2,right-left,rowHeight),NSColor.systemBlueColor,4);
      selection.identifier = @"nux-selected-project-folder";
      self.selectedRow = selection;
    }
    if(file)RadiusNuxDemoSymbol(self,@"doc.text",NSMakeRect(left+10,y+1,17,17),NSColor.tertiaryLabelColor);
    else [self folderIconInView:self frame:NSMakeRect(left+10,y+1,17,17)];
    [self label:names[i] frame:NSMakeRect(left+35,y,sizeX-left-44,18) secondary:file];
    NSTextField* size=[self label:file?@"87 bytes":@"--" frame:NSMakeRect(sizeX,y,kindX-sizeX-12,18) secondary:YES];size.alignment=NSTextAlignmentRight;
    [self label:file?@"Markdown":@"Folder" frame:NSMakeRect(kindX,y,80,18) secondary:file];
    [self label:@"Today at 1:21 PM" frame:NSMakeRect(dateX,y,right-dateX-6,18) secondary:file];
    if(i==0)for(NSView* view in self.subviews)
      if([view isKindOfClass:NSTextField.class]&&NSMinY(view.frame)==y)((NSTextField*)view).textColor=NSColor.whiteColor;
    if(file)for(NSView* view in self.subviews)
      if([view isKindOfClass:NSTextField.class]&&NSMinY(view.frame)==y)((NSTextField*)view).textColor=NSColor.tertiaryLabelColor;
  }
  [self button:@"New Folder" frame:NSMakeRect(16,h-38,100,controlHeight)];
  [self button:@"Cancel" frame:NSMakeRect(w-176,h-38,76,controlHeight)];
  self.openControl = [self button:@"Open" frame:NSMakeRect(w - 92, h - 38, 76, controlHeight)];
}
@end
