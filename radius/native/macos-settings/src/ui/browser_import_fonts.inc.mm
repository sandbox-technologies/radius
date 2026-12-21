static void BrowserImportRegisterDisplayFont(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    for (NSString* name in @[ @"dm-sans-400.ttf", @"dm-sans-700.ttf" ]) {
      NSString* path = SettingsAssetPath([@"auth/fonts/dm-sans" stringByAppendingPathComponent:name]);
      if (!path.length) {
        NSString* cwd = NSFileManager.defaultManager.currentDirectoryPath;
        for (NSString* root in @[ @"../packages/brand/src/fonts/dm-sans", @"packages/brand/src/fonts/dm-sans" ]) {
          NSString* candidate = [[cwd stringByAppendingPathComponent:root] stringByAppendingPathComponent:name];
          if ([NSFileManager.defaultManager fileExistsAtPath:candidate]) {
            path = candidate;
            break;
          }
        }
      }
      if (path.length) {
        NSURL* url = [NSURL fileURLWithPath:path];
        CTFontManagerRegisterFontsForURL((__bridge CFURLRef)url, kCTFontManagerScopeProcess, nullptr);
      }
    }
  });
}

static NSFont* BrowserImportSansFont(CGFloat size, NSFontWeight weight) {
  NSString* name = weight >= NSFontWeightMedium ? @"DMSans-Bold" : @"DMSans-Regular";
  return [NSFont fontWithName:name size:size] ?: [NSFont systemFontOfSize:size weight:weight];
}

static NSFont* BrowserImportDisplayTitleFont(CGFloat size, NSFontWeight weight) {
  return BrowserImportSansFont(size, weight);
}

static NSString* BrowserImportDisplayTitleText(NSString* string) {
  return string;
}
