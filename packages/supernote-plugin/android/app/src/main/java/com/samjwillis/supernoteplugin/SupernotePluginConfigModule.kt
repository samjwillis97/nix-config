package com.samjwillis.supernoteplugin

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * Reads and writes the plugin's JSON configuration in the plugin host's
 * private files directory. The JS side obtains the directory from
 * PluginManager.getPluginDirPath() and passes the full file path; this module
 * rejects any path outside filesDir/plugins so it cannot become a general
 * filesystem write primitive.
 */
class SupernotePluginConfigModule(
    reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  @ReactMethod
  fun readConfig(path: String, promise: Promise) {
    try {
      val file = resolvePrivateFile(path)
      if (!file.exists()) {
        promise.resolve(null)
        return
      }
      if (file.length() > MAX_CONFIG_BYTES) {
        throw IllegalStateException("Plugin config is larger than the supported size")
      }
      promise.resolve(file.readText(Charsets.UTF_8))
    } catch (error: Exception) {
      promise.reject("E_CONFIG_READ", error.message, error)
    }
  }

  @ReactMethod
  fun writeConfig(path: String, contents: String, promise: Promise) {
    try {
      if (contents.toByteArray(Charsets.UTF_8).size > MAX_CONFIG_BYTES) {
        throw IllegalArgumentException("Plugin config is larger than the supported size")
      }
      val file = resolvePrivateFile(path)
      val directory = file.parentFile
      if (directory == null || (!directory.exists() && !directory.mkdirs())) {
        throw IllegalStateException("Could not create the plugin config directory")
      }
      val temporary = File(directory, "${file.name}.tmp")
      temporary.writeText(contents, Charsets.UTF_8)
      try {
        Files.move(
            temporary.toPath(),
            file.toPath(),
            StandardCopyOption.REPLACE_EXISTING,
            StandardCopyOption.ATOMIC_MOVE,
        )
      } catch (_: AtomicMoveNotSupportedException) {
        Files.move(
            temporary.toPath(),
            file.toPath(),
            StandardCopyOption.REPLACE_EXISTING,
        )
      }
      promise.resolve(true)
    } catch (error: Exception) {
      promise.reject("E_CONFIG_WRITE", error.message, error)
    }
  }

  private fun resolvePrivateFile(path: String): File {
    val root = File(reactApplicationContext.filesDir, "plugins").canonicalFile
    val file = File(path).canonicalFile
    val rootPrefix = root.path + File.separator
    if (!file.path.startsWith(rootPrefix)) {
      throw SecurityException("Config path is outside the plugin private directory")
    }
    return file
  }

  companion object {
    const val NAME = "SupernotePluginConfig"
    private const val MAX_CONFIG_BYTES = 64 * 1024
  }
}
