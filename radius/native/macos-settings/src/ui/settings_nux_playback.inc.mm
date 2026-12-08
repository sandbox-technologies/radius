// A deterministic presentation script. It changes only the passive preview;
// no NSEvent, browser command, network request, or agent action is sent.
static constexpr NSTimeInterval RadiusNuxTypingInterval = 0.12; // readable keystroke cadence, not input latency
static constexpr double RadiusNuxPlaybackRate = 1.25; // user-requested faster tutorial, not faster UI feedback
// Scale the existing narrative clock, rather than rescaling its timestamps
// (which would cancel the requested acceleration for typing/streaming/swipes).
static constexpr double RadiusNuxBaseSpeedMultiplier = 1.7;
static constexpr double RadiusNuxClockScale = RadiusNuxPlaybackRate * RadiusNuxBaseSpeedMultiplier;
// Cue durations are expressed on the playback clock. At 1×, the keycap
// appears 1,400 ms before the result and finishes releasing as it appears.
struct RadiusNuxKeyTiming {
  NSTimeInterval lead = 1.4 * RadiusNuxClockScale;
  NSTimeInterval anticipation = 0.6 * RadiusNuxClockScale;
  NSTimeInterval duration = 0.6 * RadiusNuxClockScale;
  NSTimeInterval glow = 0;
  NSTimeInterval linger = 0.4 * RadiusNuxClockScale;
  NSTimeInterval afterAction() const { return MAX(0, MAX(duration - anticipation + linger, glow - anticipation)); }
  BOOL contains(NSTimeInterval time, NSTimeInterval actionAt) const {
    return time >= actionAt - lead && time <= actionAt + afterAction();
  }
};
static constexpr RadiusNuxKeyTiming RadiusNuxDefaultKeyTiming{};

static BOOL RadiusNuxKeyIsPressed(NSTimeInterval time, NSTimeInterval actionAt, BOOL reduced,
  const RadiusNuxKeyTiming& timing = RadiusNuxDefaultKeyTiming) {
  return !reduced && time >= actionAt - timing.anticipation && time < actionAt + (timing.duration - timing.anticipation);
}
static double RadiusNuxKeyPressAmount(NSTimeInterval time, NSTimeInterval pressedAt, BOOL reduced,
  const RadiusNuxKeyTiming& timing = RadiusNuxDefaultKeyTiming) {
  if (!RadiusNuxKeyIsPressed(time, pressedAt, reduced, timing)) return 0;
  double progress = (time - pressedAt + timing.anticipation) / timing.duration;
  if(progress<=0||progress>=1)return 0;
  double amount=progress<0.5?progress*2:(1-progress)*2;
  return amount*amount*(3-2*amount);
}
static double RadiusNuxKeyGlowProgress(NSTimeInterval time, NSTimeInterval pressedAt, BOOL reduced,
  const RadiusNuxKeyTiming& timing = RadiusNuxDefaultKeyTiming) {
  if (reduced || timing.glow <= 0) return -1;
  double progress = (time - pressedAt + timing.anticipation) / timing.glow;
  return progress>=0&&progress<1?progress:-1;
}
// User-requested reading time after each demonstrated shortcut (750 ms real
// time). This is narrative dwell, not key feedback or an input delay.
static constexpr NSTimeInterval RadiusNuxShortcutReadingHold = 0.75 * RadiusNuxPlaybackRate;
// Hold the typed text before submitting, independently of any shortcut cue.
static constexpr NSTimeInterval RadiusNuxTypedResultReadingHold = 0.80 * RadiusNuxClockScale;
static NSString* const RadiusNuxSearchQuery = @"github";
static constexpr NSTimeInterval RadiusNuxSearchTypingStart = 0.35;
static const NSTimeInterval RadiusNuxSearchOpenTime = RadiusNuxSearchTypingStart +
                                                      RadiusNuxSearchQuery.length * RadiusNuxTypingInterval + RadiusNuxTypedResultReadingHold;
static constexpr NSTimeInterval RadiusNuxGroupTerminalOpenTime = 0.45;
// Move slowly enough to show the path from the selected folder to Open at 1×.
static constexpr NSTimeInterval RadiusNuxFolderPointerTravelDuration = 0.65 * RadiusNuxClockScale;
static constexpr NSTimeInterval RadiusNuxFolderClickDuration = RadiusInteractionDuration * RadiusNuxClockScale;
static constexpr NSTimeInterval RadiusNuxProjectFolderClickTime =
  RadiusNuxFolderPointerTravelDuration + RadiusNuxFolderClickDuration;
// Let the click register before the sheet closes. This is tutorial pacing.
static constexpr NSTimeInterval RadiusNuxFolderConfirmationHold = 0.25 * RadiusNuxClockScale;
static constexpr NSTimeInterval RadiusNuxProjectFolderOpenTime = RadiusNuxProjectFolderClickTime + RadiusNuxFolderConfirmationHold;
static constexpr NSTimeInterval RadiusNuxTerminalSelectionTime = 1.0 + RadiusNuxShortcutReadingHold;
static constexpr NSTimeInterval RadiusNuxTerminalSplitTime = RadiusNuxTerminalSelectionTime + RadiusNuxDefaultKeyTiming.lead;
static NSString* const RadiusNuxOpenInGroupTag = @"Open in group";
static NSString* const RadiusNuxOpenInSplitTag = @"Open in split";
static NSString* const RadiusNuxSplitBelowTag = @"Split below";
static NSTimeInterval RadiusNuxTutorialStartTime(NSInteger beat, BOOL welcome, const RadiusNuxKeyTiming& timing = RadiusNuxDefaultKeyTiming) {
  const NSTimeInterval firstPress[] = {RadiusNuxSearchOpenTime, 0.85, 2.6, RadiusNuxProjectFolderClickTime, 100, 0.45, 100, 0.45, RadiusNuxGroupTerminalOpenTime, 100, 0.45, 0.8, 2.8};
  return MIN(0, (welcome ? 0.55 : firstPress[MAX(0, MIN(12, beat))]) - timing.lead);
}
static constexpr NSTimeInterval RadiusNuxPromptTypingStart = 1.1 + RadiusNuxShortcutReadingHold;
static NSString* const RadiusNuxChatPrompt = @"Look at Greptile’s comments and pls address.";
static NSTimeInterval RadiusNuxPromptSubmitTime() {
  return RadiusNuxPromptTypingStart + RadiusNuxChatPrompt.length * RadiusNuxTypingInterval + RadiusNuxTypedResultReadingHold;
}
// A user-requested 450 ms simulated navigation, not a UI response delay or
// network timeout. Drive it from playback so Pause/Back/Reduced Motion work.
static constexpr NSTimeInterval RadiusNuxSearchLoadingDuration = 0.45 * RadiusNuxPlaybackRate;
// Narrative reading/gesture dwell; interaction settling remains 80 ms.
static constexpr NSTimeInterval RadiusNuxSpaceSwipeStart = 2.8;
static constexpr NSTimeInterval RadiusNuxSpaceSwipeDuration = 0.65 * RadiusNuxPlaybackRate;
static constexpr NSTimeInterval RadiusNuxSpaceGestureEnd =
  RadiusNuxSpaceSwipeStart + RadiusNuxSpaceSwipeDuration + 0.45 * RadiusNuxClockScale;
static constexpr NSTimeInterval RadiusNuxResponseStart = 1.8;
static BOOL RadiusNuxCaretVisible(NSTimeInterval time, BOOL reduced) {
  return reduced || fmod(MAX(0,time)/RadiusNuxPlaybackRate,1.0)<0.55;
}
static double RadiusNuxTutorialSpeed(NSUInteger index) {
  const double speeds[]={1,1.5,2,3};return speeds[index%4];
}
static NSTimeInterval RadiusNuxPlaybackDelta(NSTimeInterval elapsed,double speed=1) {
  // Cap stalls before applying the chosen speed, so 3× is genuinely 3×
  // rather than hitting the normal-speed frame cap on every timer tick.
  return MIN(RadiusNuxTypingInterval/2,MAX(0,elapsed)*RadiusNuxPlaybackRate)*RadiusNuxBaseSpeedMultiplier*speed;
}
static NSTimeInterval RadiusNuxTutorialHold(NSInteger beat) {
  // Thirteen implementation beats, grouped into seven progressively revealed lessons.
  const NSTimeInterval holds[]={4.4,3.4,3.4,2.0,3.75,6.0,10.5,3.2,1.8,2.4,4.0,3.2,6.8};
  const NSInteger shortcutCounts[]={1,1,1,1,0,2,0,1,1,0,2,1,1};
  beat=MAX(0,MIN(12,beat));
  // Let the opened project register for 800 ms after the pointer confirms.
  if (beat == 3) return RadiusNuxProjectFolderOpenTime + 0.8 * RadiusNuxClockScale;
  if (beat == 10) return RadiusNuxTerminalSplitTime + 2.5;
  return beat==5 ? RadiusNuxPromptSubmitTime()+RadiusNuxShortcutReadingHold+0.4 : holds[beat]+shortcutCounts[beat]*RadiusNuxShortcutReadingHold;
}

// Establish the same input used throughout search → actions → local work.
static constexpr NSTimeInterval RadiusNuxCommandPaletteIntroHold = 5.0;
static NSDictionary* RadiusNuxCommandPaletteIntroFrame(NSTimeInterval time, BOOL reduced,
  const RadiusNuxKeyTiming& timing = RadiusNuxDefaultKeyTiming) {
  if(reduced)time=RadiusNuxCommandPaletteIntroHold;
  BOOL open=time>=0.55;
  NSArray* keys = (reduced || timing.contains(time, 0.55)) ? @[ @"⌘", @"L" ] : @[];
  return @{@"visualBeat" : @0,
    @"picker" : open ? @"tabs" : @"",
    @"query" : @"",
    @"selection" : @0,
    @"showPage" : @NO,
    @"caretVisible" : @(RadiusNuxCaretVisible(time, reduced)),
    @"research" : @NO,
    @"draft" : NSNull.null,
    @"keys" : keys,
    @"shortcuts" : keys.count ? @[ keys ] : @[],
    @"caption" : @"Find a page, search the web, or run an action.",
    @"keyGlow" : @(RadiusNuxKeyGlowProgress(time, 0.55, reduced, timing)),
    @"pressAmount" : @(RadiusNuxKeyPressAmount(time, 0.55, reduced, timing)),
    @"pressed" : @(RadiusNuxKeyIsPressed(time, 0.55, reduced, timing))};
}

static NSDictionary* RadiusNuxTutorialFrame(NSInteger beat, NSTimeInterval time, BOOL reduceMotion,
  const RadiusNuxKeyTiming& timing = RadiusNuxDefaultKeyTiming) {
  beat=MAX(0,MIN(12,beat));
  if(reduceMotion)time=RadiusNuxTutorialHold(beat);
  const NSTimeInterval hold=RadiusNuxShortcutReadingHold;
  NSInteger visual=beat;
  NSString *picker=@"",*query=@"",*draft=nil,*caption=@"";
  NSInteger selection=0;BOOL research=NO;NSArray* keys=@[];NSTimeInterval pressedAt=-100;
  // Blocks let all cues use one pressed/released calculation.
  __block NSArray* cueKeys=@[];__block NSString* cueCaption=@"";__block NSTimeInterval cueAt=-100;
  NSMutableArray* shortcuts=[NSMutableArray array];
  void (^press)(NSArray*, NSString*, NSTimeInterval) = ^(NSArray* caps, NSString* text, NSTimeInterval at) {
    if (!reduceMotion && !timing.contains(time, at)) return;
    [shortcuts addObject:caps];
    cueKeys = caps;
    cueCaption = text;
    cueAt = at;
  };
  NSString* (^typed)(NSString*,NSTimeInterval)=^NSString*(NSString* word,NSTimeInterval start){
    NSUInteger count=MIN(word.length,(NSUInteger)MAX(0,floor((time-start)/RadiusNuxTypingInterval)+1));
    // Typing still changes the real field, but never replaces a shortcut cue
    // with individual letters or spaces.
    return [word substringToIndex:count];
  };
  switch(beat){
    case 0:
      visual=0;picker=@"search";caption=@"Search for anything";
      if (time >= RadiusNuxSearchTypingStart) query = typed(RadiusNuxSearchQuery, RadiusNuxSearchTypingStart);
      if(time>=RadiusNuxSearchOpenTime)picker=@"";break;
    case 1:
      visual = 0;
      picker = @"tabs";
      caption = @"Press Tab to find actions";
      press(@[@"⇥"],@"Find anything Radius can do",0.85);
      if(time>=0.85)picker=@"actions";break;
    case 2:
      visual = 0;
      picker = @"actions";
      caption = @"Open a project";
      if(time>=0.35)query=typed(@"Open project",0.35);
      if(time>=2.6){visual=6;picker=@"";}break;
    case 3:
      visual=6;caption=@"Choose a folder to work on";
      if (time >= RadiusNuxProjectFolderOpenTime) visual = 7;
      break;
    case 4:visual=7;caption=@"Find your folder under Projects";break;
    case 5:
      visual=0;draft=@"";caption=@"Ask about the page you’re reading";
      press(@[@"⌘",@"⇧",@"E"],@"Open chat beside the page",0.45);
      if(time>=0.45)visual=3;
      if(time>=RadiusNuxPromptTypingStart)draft=typed(RadiusNuxChatPrompt,RadiusNuxPromptTypingStart);
      if(time>=RadiusNuxPromptSubmitTime())draft=nil;break;
    case 6:visual=4;caption=@"Read the answer beside your page";break;
    case 7:
      visual=4;caption=@"Open a terminal in your project";
      press(@[@"⌘",@"L"],@"Choose a terminal quick action",0.45);
      if(time>=0.45)picker=@"terminal";
      // Group-specific quick actions precede standalone ones in production.
      // Move the highlight, not the query; navigation is not a new key lesson.
      if (time >= RadiusNuxTerminalSelectionTime) selection = 1;
      break;
    case 8:
      visual=4;picker=@"terminal";selection=1;caption=@"Open a terminal in your project";
      press(@[ @"↵" ], RadiusNuxOpenInGroupTag, RadiusNuxGroupTerminalOpenTime);
      if (time >= RadiusNuxGroupTerminalOpenTime) {
        visual = 9;
        picker = @"";
      }
      break;
    case 9:visual=9;caption=@"Run commands alongside your pages and chats";break;
    case 10:
      visual=9;caption=@"Multiplex terminals next to your tabs";
      if (!reduceMotion && time < RadiusNuxTerminalSelectionTime) press(@[ @"⌘", @"L" ], @"Choose a terminal quick action", 0.45);
      if(time>=0.45)picker=@"terminal";
      if (time >= RadiusNuxTerminalSelectionTime) {
        selection = 1;
        press(@[ @"⌘", @"↵" ], RadiusNuxOpenInSplitTag, RadiusNuxTerminalSplitTime);
      }
      if (time >= RadiusNuxTerminalSplitTime) {
        visual = 10;
        picker = @"";
      }
      break;
    case 11:
      visual=10;caption=@"Add a terminal below the focused pane";
      press(@[ @"⌘", @"J" ], RadiusNuxSplitBelowTag, 0.8);
      if(time>=0.8)visual=11;break;
    case 12:
      research=time>=RadiusNuxSpaceSwipeStart;visual=research?0:11;
      caption=@"Swipe left with two fingers over the sidebar to switch to GTM";
      press(@[@"⌥",@"⌘",@"→"],@"Or use ⌥⌘→ to switch spaces",RadiusNuxSpaceSwipeStart);
      break;
  }
  if(cueKeys.count){keys=cueKeys;caption=cueCaption;pressedAt=cueAt;}
  NSTimeInterval navigationTime=time-RadiusNuxSearchOpenTime;
  double reveal=MAX(0,MIN(1,(navigationTime-RadiusNuxSearchLoadingDuration)/(RadiusInteractionDuration*RadiusNuxPlaybackRate)));
  BOOL loading=beat==0&&!reduceMotion&&navigationTime>=0&&reveal<1;
  double progress=MAX(0,MIN(1,navigationTime/RadiusNuxSearchLoadingDuration));
  CGFloat folderTravel = beat == 3 ? MIN(1, MAX(0, time / RadiusNuxFolderPointerTravelDuration)) : 0;
  CGFloat folderClick = beat == 3 ? MIN(1, MAX(0, (time - RadiusNuxFolderPointerTravelDuration) / RadiusNuxFolderClickDuration)) : 0;
  NSString* tag = cueKeys.count && (beat == 8 || beat == 11 || (beat == 10 && cueAt == RadiusNuxTerminalSplitTime)) ? cueCaption : @"";
  return @{@"visualBeat" : @(visual),
    @"picker" : picker,
    @"query" : query,
    @"selection" : @(selection),
    @"commandHeld" : @(beat == 10 && time >= RadiusNuxTerminalSplitTime - hold && time < RadiusNuxTerminalSplitTime),
    @"caretVisible" : @(RadiusNuxCaretVisible(time, reduceMotion)),
    @"projectEmphasis" : @(beat == 4 ? MAX(0, MIN(1, MIN(time, RadiusNuxTutorialHold(4) - time) / (RadiusInteractionDuration * RadiusNuxPlaybackRate))) : 0),
    @"chatMotion" : @{
      @"caret" : @(RadiusNuxCaretVisible(time, reduceMotion)),
      @"elapsed" : @(beat == 5 ? MAX(0, time - RadiusNuxPromptSubmitTime()) / RadiusNuxPlaybackRate : beat == 6 ? MIN(7.6, (time + 1.3) / RadiusNuxPlaybackRate)
                                                                                                                : 7.6),
      @"reveal" : @(reduceMotion ? 1 : MAX(0, MIN(1, fmod(MAX(0, time - RadiusNuxResponseStart), 0.15 * RadiusNuxPlaybackRate) / (RadiusInteractionDuration * RadiusNuxPlaybackRate)))),
      // Fold completed work before text begins, never underneath the answer.
      @"open" : @(reduceMotion || beat > 6 ? 0 : beat < 6 ? 1
                                                          : 1 - MAX(0, MIN(1, (time - RadiusNuxResponseStart + RadiusInteractionDuration * RadiusNuxPlaybackRate) / (RadiusInteractionDuration * RadiusNuxPlaybackRate))))
    },
    @"folderPointerTravel" : @(folderTravel),
    @"folderPointerClick" : @(folderClick),
    @"folderEntrance" : @(beat == 2 && visual == 6 && !reduceMotion ? MAX(0, MIN(1, (time - 2.6) / (RadiusInteractionDuration * RadiusNuxPlaybackRate))) : 1),
    @"showPage" : @(beat != 0 || navigationTime >= RadiusNuxSearchLoadingDuration),
    @"searchLoading" : @(loading),
    @"loadingProgress" : @(loading ? 1 - pow(1 - progress, 2) : 0),
    @"loadingOpacity" : @(loading ? 1 - reveal : 0),
    @"prepareChat" : @(beat >= 4),
    @"prepareTerminal" : @(beat >= 7),
    // Fractional progress reveals characters within each word on the same
    // clock. No independent stream-drain timer survives Pause or Back.
    @"responseWords" : beat == 6 && !reduceMotion ? @(MAX(0, (time - RadiusNuxResponseStart) / (0.15 * RadiusNuxPlaybackRate))) : NSNull.null,
    @"projectOpen" : @(!research && (beat >= 4 || (beat == 3 && visual == 7))),
    // Deliberately slowed gesture demonstration, not a UI transition delay.
    @"spaceGesture" : @(beat == 12 && !reduceMotion && time >= 1.3 && time < RadiusNuxSpaceGestureEnd),
    @"spaceGestureProgress" : @(MAX(0, MIN(1, (time - RadiusNuxSpaceSwipeStart) / RadiusNuxSpaceSwipeDuration))),
    @"spaceSwipe" : @(beat == 12 && !reduceMotion ? MAX(0, MIN(1, (time - RadiusNuxSpaceSwipeStart) / RadiusNuxSpaceSwipeDuration)) : 1),
    @"research" : @(research),
    @"draft" : draft ?: NSNull.null,
    @"keys" : keys,
    @"caption" : caption,
    @"shortcutTag" : tag,
    @"shortcuts" : shortcuts,
    @"keyGlow" : @(RadiusNuxKeyGlowProgress(time, pressedAt, reduceMotion, timing)),
    @"pressAmount" : @(RadiusNuxKeyPressAmount(time, pressedAt, reduceMotion, timing)),
    @"pressed" : @(RadiusNuxKeyIsPressed(time, pressedAt, reduceMotion, timing))};
}

typedef NS_ENUM(NSInteger, RadiusNuxKeycapDesign) {
  RadiusNuxKeycapDesignClassic,
  RadiusNuxKeycapDesignOutline,
  RadiusNuxKeycapDesignFrosted,
  RadiusNuxKeycapDesignDark,
};

static constexpr CGFloat RadiusNuxKeycapGap = 8;
static constexpr CGFloat RadiusNuxKeycapHeight = 44;
static constexpr CGFloat RadiusNuxKeycapDepth = 3;
static CGFloat RadiusNuxKeycapWidth(NSString* key, RadiusNuxKeycapDesign design) {
  if (design == RadiusNuxKeycapDesignDark) {
    if ([key isEqual:@"↵"]) return 80;
    if ([key isEqual:@"⇧"]) return 75;
    if ([key isEqual:@"⇥"]) return 66;
    if ([key isEqual:@"⌘"]) return 64;
    if ([key isEqual:@"⌥"] || [key isEqual:@"⌃"]) return 55;
    return RadiusNuxKeycapHeight;
  }
  if ([key isEqual:@"↵"]) return 120;
  if ([key isEqual:@"⇥"]) return 84;
  return 48;
}
static CGFloat RadiusNuxShortcutWidth(NSArray<NSString*>* keys, RadiusNuxKeycapDesign design) {
  CGFloat width = 0;
  for (NSString* key in keys) width += RadiusNuxKeycapWidth(key, design) + RadiusNuxKeycapGap;
  return MAX(0, width - RadiusNuxKeycapGap);
}

static NSString* RadiusNuxSpokenShortcut(NSArray<NSString*>* keys) {
  NSDictionary* names = @{@"⌘" : @"Command", @"⌃" : @"Control", @"⌥" : @"Option", @"→" : @"Right arrow", @"←" : @"Left arrow", @"⇧" : @"Shift", @"⇥" : @"Tab", @"↵" : @"Return", @"↓" : @"Down arrow", @"space" : @"Space"};
  NSMutableArray* spoken = [NSMutableArray array];
  for (NSString* key in keys) [spoken addObject:names[key] ?: key];
  return [spoken componentsJoinedByString:@" + "];
}

static void RadiusNuxDrawMacBookKeycap(NSString* key, NSRect restingFace, CGFloat pressAmount) {
  constexpr CGFloat radius = 4.5;
  // The well stays put while the key travels into it.
  [[NSColor colorWithWhite:0.04 alpha:1] setFill];
  [[NSBezierPath bezierPathWithRoundedRect:NSOffsetRect(restingFace, 0, RadiusNuxKeycapDepth)
                                   xRadius:radius
                                   yRadius:radius] fill];

  NSRect rect = NSOffsetRect(restingFace, 0, RadiusNuxKeycapDepth * pressAmount);
  NSBezierPath* face = [NSBezierPath bezierPathWithRoundedRect:rect xRadius:radius yRadius:radius];
  NSGradient* finish = [[NSGradient alloc] initWithStartingColor:[NSColor colorWithWhite:0.18 - 0.04 * pressAmount alpha:1]
                                                     endingColor:[NSColor colorWithWhite:0.11 - 0.02 * pressAmount alpha:1]];
  [finish drawInBezierPath:face angle:90];
  [[NSColor colorWithWhite:0.32 alpha:1] setStroke];
  face.lineWidth = 0.65;
  [face stroke];

  NSDictionary<NSString*, NSString*>* names = @{
    @"⌘" : @"command",
    @"⌥" : @"option",
    @"⌃" : @"control",
    @"⇧" : @"shift",
    @"⇥" : @"tab",
    @"↵" : @"return"
  };
  NSString* name = names[key];
  NSColor* ink = [NSColor colorWithWhite:0.92 alpha:1];
  NSDictionary* symbolAttributes = @{NSFontAttributeName : [NSFont systemFontOfSize:name ? 15 : 20], NSForegroundColorAttributeName : ink};
  NSSize symbolSize = [key sizeWithAttributes:symbolAttributes];
  if (!name) {
    [key drawAtPoint:NSMakePoint(NSMidX(rect) - symbolSize.width / 2, NSMidY(rect) - symbolSize.height / 2)
      withAttributes:symbolAttributes];
    return;
  }

  // Use the stacked, lowercase legends of the physical modifier keys.
  BOOL leading = [key isEqual:@"⇥"] || [key isEqual:@"⇧"];
  CGFloat symbolX = leading ? NSMinX(rect) + 7 : NSMaxX(rect) - 7 - symbolSize.width;
  [key drawAtPoint:NSMakePoint(symbolX, NSMinY(rect) + 3) withAttributes:symbolAttributes];
  CGFloat nameSize = [key isEqual:@"↵"] ? 13 : 10.5;
  NSDictionary* nameAttributes = @{NSFontAttributeName : [NSFont systemFontOfSize:nameSize], NSForegroundColorAttributeName : ink};
  NSSize labelSize = [name sizeWithAttributes:nameAttributes];
  CGFloat nameX = leading ? NSMinX(rect) + 7 : NSMaxX(rect) - 7 - labelSize.width;
  [name drawAtPoint:NSMakePoint(nameX, NSMaxY(rect) - 5 - labelSize.height) withAttributes:nameAttributes];
}

static void RadiusNuxDrawKeycap(NSString* key, NSPoint origin, CGFloat pressAmount, RadiusNuxKeycapDesign design) {
  NSRect rect = NSMakeRect(origin.x, origin.y, RadiusNuxKeycapWidth(key, design), RadiusNuxKeycapHeight);
  NSColor* legend = NSColor.labelColor;
  NSColor* fill = NSColor.controlBackgroundColor;
  NSColor* edge = [legend colorWithAlphaComponent:0.14 + 0.14 * pressAmount];
  NSColor* base = [legend colorWithAlphaComponent:0.13];
  CGFloat radius = 7;
  CGFloat lineWidth = 1;
  switch (design) {
  case RadiusNuxKeycapDesignClassic:
    break;
  case RadiusNuxKeycapDesignOutline:
    fill = [NSColor.windowBackgroundColor colorWithAlphaComponent:0.38];
    edge = [legend colorWithAlphaComponent:0.65];
    base = NSColor.clearColor;
    radius = 5;
    lineWidth = 1.5;
    break;
  case RadiusNuxKeycapDesignFrosted:
    fill = [NSColor.controlBackgroundColor colorWithAlphaComponent:0.64];
    edge = [NSColor.whiteColor colorWithAlphaComponent:0.82];
    base = [legend colorWithAlphaComponent:0.18];
    radius = 12;
    break;
  case RadiusNuxKeycapDesignDark:
    RadiusNuxDrawMacBookKeycap(key, rect, pressAmount);
    return;
  }
  rect.origin.y += RadiusNuxKeycapDepth * pressAmount;
  [base setFill];
  [[NSBezierPath bezierPathWithRoundedRect:NSOffsetRect(rect, 0, RadiusNuxKeycapDepth) xRadius:radius yRadius:radius] fill];
  [fill setFill];
  NSBezierPath* face = [NSBezierPath bezierPathWithRoundedRect:rect xRadius:radius yRadius:radius];
  [face fill];
  if (pressAmount > 0) {
    [[NSColor.systemBlueColor colorWithAlphaComponent:0.16 * pressAmount] setFill];
    [face fill];
  }
  [edge setStroke];
  face.lineWidth = lineWidth;
  [face stroke];
  NSFont* font = [NSFont systemFontOfSize:23 weight:NSFontWeightMedium];
  NSDictionary* attributes = @{NSFontAttributeName : font, NSForegroundColorAttributeName : legend};
  NSString* label = [key isEqual:@"↵"] ? @"Return ↵" : key;
  if ([key isEqual:@"⇥"]) label = @"Tab ⇥";
  NSSize size = [label sizeWithAttributes:attributes];
  [label drawAtPoint:NSMakePoint(NSMidX(rect) - size.width / 2, NSMidY(rect) - size.height / 2) withAttributes:attributes];
}

static NSImage* RadiusNuxInlineKeycaps(NSArray<NSString*>* keys, RadiusNuxKeycapDesign design) {
  NSSize size = NSMakeSize(RadiusNuxShortcutWidth(keys, design) + 2, RadiusNuxKeycapHeight + RadiusNuxKeycapDepth + 2);
  NSImage* image = [NSImage imageWithSize:size
                                  flipped:YES
                           drawingHandler:^BOOL(NSRect destination) {
                             [NSGraphicsContext saveGraphicsState];
                             NSAffineTransform* transform = [NSAffineTransform transform];
                             [transform translateXBy:NSMinX(destination) yBy:NSMinY(destination)];
                             [transform scaleXBy:NSWidth(destination) / size.width yBy:NSHeight(destination) / size.height];
                             [transform concat];
                             CGFloat x = 1;
                             for (NSString* key in keys) {
                               RadiusNuxDrawKeycap(key, NSMakePoint(x, 1), 0, design);
                               x += RadiusNuxKeycapWidth(key, design) + RadiusNuxKeycapGap;
                             }
                             [NSGraphicsContext restoreGraphicsState];
                             return YES;
                           }];
  image.cacheMode = NSImageCacheNever;
  return image;
}

// Passive keycaps, not buttons. The actual Pause/Skip controls retain focus.
@interface RadiusNuxKeycapStrip : FlippedView
@property(nonatomic,copy) NSDictionary* cue;
@property(nonatomic) BOOL hidesCaption;
@property(nonatomic) RadiusNuxKeycapDesign keycapDesign;
- (void)showCue:(NSDictionary*)cue;
@end
@implementation RadiusNuxKeycapStrip
- (BOOL)acceptsFirstResponder{return NO;}
- (NSView*)hitTest:(NSPoint)point{return nil;}
- (void)showCue:(NSDictionary*)cue {
  NSDictionary* display=@{@"shortcuts":cue[@"shortcuts"]?:@[],@"caption":cue[@"caption"]?:@"",@"pressed":cue[@"pressed"]?:@NO,@"pressAmount":cue[@"pressAmount"]?:@0,@"keyGlow":cue[@"keyGlow"]?:@(-1)};
  if([_cue isEqual:display])return;
  _cue=display;self.needsDisplay=YES;
  self.accessibilityElement=YES;self.accessibilityRole=NSAccessibilityImageRole;
  NSMutableArray* sequence=[NSMutableArray array];
  for (NSArray* shortcut in display[@"shortcuts"]) [sequence addObject:RadiusNuxSpokenShortcut(shortcut)];
  self.accessibilityLabel=sequence.count?[NSString stringWithFormat:@"%@: %@",display[@"caption"],[sequence componentsJoinedByString:@", then "]]:display[@"caption"];
}
- (void)setKeycapDesign:(RadiusNuxKeycapDesign)keycapDesign {
  if (_keycapDesign == keycapDesign) return;
  _keycapDesign = keycapDesign;
  self.needsDisplay = YES;
}
- (void)drawRect:(NSRect)dirty {
  NSArray* shortcuts=self.cue[@"shortcuts"]?:@[];
  RadiusNuxKeycapDesign design = self.keycapDesign;
  CGFloat total = 0;
  for (NSArray* keys in shortcuts) total += RadiusNuxShortcutWidth(keys, design);
  if(shortcuts.count>1)total+=(shortcuts.count-1)*32;
  CGFloat x=(NSWidth(self.bounds)-total)/2;
  // Paint the light before every key face, so adjacent keys occlude it too.
  CGFloat glowX=x;
  double glow=[self.cue[@"keyGlow"]doubleValue];
  BOOL reduced=NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  for(NSUInteger index=0;index<shortcuts.count;index++){
    if(index)glowX+=32;
    for(NSString* key in shortcuts[index]){
      CGFloat w = RadiusNuxKeycapWidth(key, design);
      if(index==shortcuts.count-1&&glow>=0){
        CGFloat expansion=reduced?0:glow;
        CGFloat opacity=reduced?0.16:0.42*(1-glow);
        NSGradient* light=[[NSGradient alloc]initWithColors:@[[NSColor.systemBlueColor colorWithAlphaComponent:opacity],
          [NSColor.systemBlueColor colorWithAlphaComponent:0]]];
        NSRect halo=NSMakeRect(glowX-8-12*expansion,34-4*expansion,w+16+24*expansion,28+8*expansion);
        [light drawInBezierPath:[NSBezierPath bezierPathWithOvalInRect:halo] relativeCenterPosition:NSZeroPoint];
      }
      glowX += w + RadiusNuxKeycapGap;
    }
    glowX -= RadiusNuxKeycapGap;
  }
  for(NSUInteger index=0;index<shortcuts.count;index++){
    NSArray* keys=shortcuts[index];
    CGFloat pressAmount = index == shortcuts.count - 1 ? [self.cue[@"pressAmount"] doubleValue] : 0;
    if(index){
      [@"→" drawAtPoint:NSMakePoint(x+7,13) withAttributes:@{NSFontAttributeName:[NSFont systemFontOfSize:18],NSForegroundColorAttributeName:NSColor.secondaryLabelColor}];x+=32;
    }
    for(NSString* key in keys){
      RadiusNuxDrawKeycap(key, NSMakePoint(x, 4), pressAmount, design);
      x += RadiusNuxKeycapWidth(key, design) + RadiusNuxKeycapGap;
    }
    x -= RadiusNuxKeycapGap;
  }
  if(self.hidesCaption)return;
  NSString* caption=self.cue[@"caption"]?:@"";
  NSMutableParagraphStyle* paragraph=[NSMutableParagraphStyle new];paragraph.alignment=NSTextAlignmentCenter;
  [caption drawInRect:NSMakeRect(0,shortcuts.count?58:20,NSWidth(self.bounds),20) withAttributes:@{
    NSFontAttributeName:[NSFont systemFontOfSize:12 weight:NSFontWeightMedium],
    NSForegroundColorAttributeName:NSColor.secondaryLabelColor,NSParagraphStyleAttributeName:paragraph}];
}
- (void)viewDidChangeEffectiveAppearance{[super viewDidChangeEffectiveAppearance];self.needsDisplay=YES;}
@end

@interface RadiusNuxKeycapCaption : FlippedView
@property(nonatomic, strong) RadiusSettingsGlassBackdrop* glass;
@property(nonatomic, strong) NSTextField* label;
- (void)showText:(NSString*)text;
@end
@implementation RadiusNuxKeycapCaption
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (!self) return nil;
  _glass = [[RadiusSettingsGlassBackdrop alloc] initWithFrame:NSZeroRect cornerRadius:12];
  [self addSubview:_glass];
  _label = [NSTextField labelWithString:@""];
  _label.alignment = NSTextAlignmentCenter;
  _label.font = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
  _label.accessibilityElement = NO;
  [self addSubview:_label];
  self.hidden = YES;
  self.accessibilityElement = NO;
  return self;
}
- (NSView*)hitTest:(NSPoint)point {
  return nil;
}
- (void)showText:(NSString*)text {
  self.hidden = text.length == 0;
  if ([self.label.stringValue isEqual:text]) return;
  self.label.stringValue = text;
  self.needsLayout = YES;
}
- (void)layout {
  [super layout];
  NSSize text = self.label.intrinsicContentSize;
  CGFloat width = MIN(NSWidth(self.bounds), ceil(text.width) + 22);
  NSRect pill = NSMakeRect(NSMidX(self.bounds) - width / 2, 0, width, 24);
  self.glass.frame = pill;
  self.label.frame = NSMakeRect(NSMinX(pill), NSMidY(pill) - ceil(text.height) / 2, width, ceil(text.height));
}
@end
