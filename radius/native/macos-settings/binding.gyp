{
  "targets": [
    {
      "target_name": "macos_settings_bridge",
      "sources": [ "src/macos_settings_bridge.mm" ],
      "xcode_settings": {
        "SDKROOT": "macosx",
        "CLANG_ENABLE_OBJC_ARC": "YES",
        "CLANG_CXX_LANGUAGE_STANDARD": "c++20",
        "MACOSX_DEPLOYMENT_TARGET": "13.0",
        "OTHER_CPLUSPLUSFLAGS": [ "-std=c++20" ],
        "OTHER_LDFLAGS": [
          "-framework", "AppKit",
          "-framework", "CoreImage",
          "-framework", "QuartzCore",
          "-framework", "Metal",
          "-framework", "MetalKit",
          "-framework", "Security",
          "-framework", "SecurityInterface",
          "-framework", "UniformTypeIdentifiers"
        ]
      }
    }
  ]
}
