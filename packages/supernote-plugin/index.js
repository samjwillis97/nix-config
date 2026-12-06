/**
 * Supernote Agent plugin entry.
 *
 * @format
 */

import {AppRegistry, Image} from 'react-native';
import App from './App';
import {name as appName} from './app.json';
import {PluginManager} from 'sn-plugin-lib';
import {setEntryMode} from './src/entryMode';

export const REVIEWS_BUTTON_ID = 100;
export const SEND_BUTTON_ID = 200;

AppRegistry.registerComponent(appName, () => App);

PluginManager.init();

PluginManager.registerButton(1, ['NOTE', 'DOC'], {
  id: REVIEWS_BUTTON_ID,
  name: 'Reviews',
  icon: Image.resolveAssetSource(require('./assets/icon.png')).uri,
  showType: 1,
}).catch(error => {
  console.warn('Could not register the Reviews button', error);
});

PluginManager.registerButton(1, ['NOTE', 'DOC'], {
  id: SEND_BUTTON_ID,
  name: 'Send to agent',
  icon: Image.resolveAssetSource(require('./assets/icon-send.png')).uri,
  showType: 1,
}).catch(error => {
  console.warn('Could not register the Send to agent button', error);
});

PluginManager.registerButtonListener({
  onButtonPress(event) {
    if (event.id === REVIEWS_BUTTON_ID) {
      setEntryMode('reviews');
    } else if (event.id === SEND_BUTTON_ID) {
      setEntryMode('send');
    }
  },
});

PluginManager.registerConfigButton().catch(error => {
  console.warn('Could not register the plugin config button', error);
});

PluginManager.registerConfigButtonListener({
  onClick() {
    setEntryMode('config');
    PluginManager.showPluginView().catch(error => {
      console.warn('Could not show the plugin configuration view', error);
    });
  },
});
