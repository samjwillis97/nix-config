/**
 * PluginHost provides sn-plugin-lib's native modules. The plugin APK only
 * needs its own tiny config module, so do not autolink the SDK's Android/C++
 * project into app.npk.
 */
module.exports = {
  dependencies: {
    'sn-plugin-lib': {
      platforms: {
        android: null,
      },
    },
  },
};
