// Keep native settings interaction timing aligned with
// RadiusNativeMotionConfiguration.interactionDurationMilliseconds.
static constexpr CFTimeInterval RadiusInteractionDuration = 80.0 / 1000.0;


// Explicit Appearance selector exception: the approved measured travel
// settles over ~200 ms with no width pulse. Other short
// interactions retain the shared 80 ms default.
static constexpr CFTimeInterval RadiusSettingsSelectionDuration = 200.0 / 1000.0;

static CAMediaTimingFunction* RadiusSettingsSelectionTimingFunction(void) {
  return [CAMediaTimingFunction functionWithControlPoints:0.394 :0.720 :0.324 :0.983];
}
static CGFloat RadiusSettingsSelectionProgress(CGFloat elapsedFraction) {
  CGFloat x = MIN(1,MAX(0,elapsedFraction));
  CGFloat low=0,high=1,t=x;
  for (NSInteger i=0;i<24;i++) {
    CGFloat u=1-t;
    CGFloat sample=3*u*u*t*0.394+3*u*t*t*0.324+t*t*t;
    if (sample<x) low=t; else high=t;
    t=(low+high)/2;
  }
  CGFloat u=1-t;
  return 3*u*u*t*0.720+3*u*t*t*0.983+t*t*t;
}
