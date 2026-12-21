static napi_value Init(napi_env env, napi_value exports) {
  napi_add_env_cleanup_hook(env, SpaceThemeCleanup, nullptr);
  napi_property_descriptor descriptors[] = {
    {"showSpaceThemeEditor", nullptr, ShowSpaceThemeEditor, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"closeSpaceThemeEditor", nullptr, CloseSpaceThemeEditor, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showSpaceIconEditor", nullptr, ShowSpaceIconEditor, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"closeSpaceIconEditor", nullptr, CloseSpaceThemeEditor, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showSettingsWindow", nullptr, ShowSettingsWindow, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"updateSettingsWindow", nullptr, UpdateSettingsWindow, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"updateSettingsAppearance", nullptr, UpdateSettingsAppearance, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"focusSettingsWindow", nullptr, FocusSettingsWindow, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"closeSettingsWindow", nullptr, CloseSettingsWindow, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showProfileMenu", nullptr, ShowProfileMenu, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showExtensionActionsMenu", nullptr, ShowExtensionActionsMenu, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showSiteMenu", nullptr, ShowSiteMenu, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showCertificatePanel", nullptr, ShowCertificatePanel, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showDeviceCodeDialog", nullptr, ShowDeviceCodeDialog, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showBrowserImportDialog", nullptr, ShowBrowserImportDialog, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"requestChromeImportAccess", nullptr, RequestChromeImportAccess, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"restoreChromeImportAccess", nullptr, RestoreChromeImportAccess, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showBrowserImportProgress", nullptr, ShowBrowserImportProgress, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showBrowserImportOverwriteConfirmation", nullptr, ShowBrowserImportOverwriteConfirmation, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"closeBrowserImportDialog", nullptr, CloseBrowserImportDialog, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"cancelBrowserImportDialog", nullptr, CancelBrowserImportDialog, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"showBrowserImportPrompt", nullptr, ShowBrowserImportPrompt, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(descriptors) / sizeof(descriptors[0]), descriptors);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
