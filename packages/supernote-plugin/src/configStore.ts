import {NativeModules} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import {
  CONFIG_FILE_NAME,
  DEFAULT_BASE_URL,
  parseStoredConfig,
  serializeConfig,
} from './configModel';
import type {PluginConfig} from './types';

interface ConfigNativeModule {
  readConfig(path: string): Promise<string | null>;
  writeConfig(path: string, contents: string): Promise<boolean>;
}

export class ConfigStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigStorageError';
  }
}

const NATIVE_MODULE_NAME = 'SupernotePluginConfig';

function nativeConfig(): ConfigNativeModule | undefined {
  return NativeModules[NATIVE_MODULE_NAME] as ConfigNativeModule | undefined;
}

function requireNativeModule(): ConfigNativeModule {
  const module = nativeConfig();
  if (!module) {
    throw new ConfigStorageError(
      'Config storage is unavailable. This .snplg is missing its native config module; reinstall the plugin package.',
    );
  }
  return module;
}

async function configFilePath(): Promise<string> {
  const directory = await PluginManager.getPluginDirPath();
  if (!directory) {
    throw new ConfigStorageError(
      'The plugin private directory is unavailable. Reopen the plugin and try again.',
    );
  }
  return `${directory.replace(/\/+$/, '')}/${CONFIG_FILE_NAME}`;
}

export async function loadConfig(): Promise<PluginConfig> {
  const native = requireNativeModule();
  const path = await configFilePath();
  const raw = await native.readConfig(path);
  if (raw === null || raw === undefined || raw.trim() === '') {
    return {baseUrl: DEFAULT_BASE_URL, token: ''};
  }
  return parseStoredConfig(raw);
}

export async function saveConfig(config: PluginConfig): Promise<void> {
  const native = requireNativeModule();
  const path = await configFilePath();
  const written = await native.writeConfig(path, serializeConfig(config));
  if (!written) {
    throw new ConfigStorageError('The configuration could not be written.');
  }
}
