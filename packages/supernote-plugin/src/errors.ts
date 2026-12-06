import {isApiError} from './api';
import {ConfigValidationError} from './configModel';
import {ConfigStorageError} from './configStore';
import {PathMappingError} from './paths';
import {PermissionError} from './permissions';
import {PluginApiError} from './sdk';

export interface ScreenFailure {
  kind: 'config' | 'unauthorized' | 'unreachable' | 'permission' | 'other';
  message: string;
}

export function asScreenFailure(error: unknown): ScreenFailure {
  if (error instanceof PermissionError) {
    return {kind: 'permission', message: error.message};
  }
  if (
    error instanceof ConfigStorageError ||
    error instanceof ConfigValidationError
  ) {
    return {kind: 'config', message: error.message};
  }
  if (isApiError(error)) {
    if (error.kind === 'unauthorized' || error.kind === 'forbidden') {
      return {kind: 'unauthorized', message: error.message};
    }
    if (error.kind === 'unreachable' || error.kind === 'timeout') {
      return {kind: 'unreachable', message: error.message};
    }
    return {kind: 'other', message: error.message};
  }
  if (error instanceof PathMappingError || error instanceof PluginApiError) {
    return {kind: 'other', message: error.message};
  }
  return {
    kind: 'other',
    message: error instanceof Error ? error.message : 'Something went wrong.',
  };
}

export function needsSettings(failure: ScreenFailure | null): boolean {
  return failure?.kind === 'config' || failure?.kind === 'unauthorized';
}
