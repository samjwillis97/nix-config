package com.samjwillis.supernoteplugin

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

/**
 * Registers the private-directory config module. This is intentionally a tiny
 * old-architecture ReactPackage; buildPlugin.sh detects it and builds app.npk.
 */
class SupernotePluginConfigPackage : ReactPackage {
  override fun createNativeModules(
      reactContext: ReactApplicationContext,
  ): List<NativeModule> = listOf(SupernotePluginConfigModule(reactContext))

  override fun createViewManagers(
      reactContext: ReactApplicationContext,
  ): List<ViewManager<*, *>> = emptyList()
}
