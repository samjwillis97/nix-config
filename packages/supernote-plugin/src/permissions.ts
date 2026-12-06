import {PluginManager} from 'sn-plugin-lib';

export const INTERNET_PERMISSION = 'plugin.permission.INTERNET';
export const FILE_READ_PERMISSION = 'plugin.permission.FILE:READ';

export type PluginPermission =
  | typeof INTERNET_PERMISSION
  | typeof FILE_READ_PERMISSION;

export class PermissionError extends Error {
  readonly permission: PluginPermission;

  constructor(permission: PluginPermission, message: string) {
    super(message);
    this.name = 'PermissionError';
    this.permission = permission;
  }
}

const descriptions: Record<PluginPermission, string> = {
  [INTERNET_PERMISSION]:
    'Internet access lets this plugin talk to your Supernote bridge.',
  [FILE_READ_PERMISSION]:
    'Read access is needed to open review documents and read the current file page.',
};

/**
 * Check first, request only when needed, and treat Cancel or Don't allow as a
 * failure the screen can present. The declaration in PluginConfig.json is
 * required before the host will show the dialog.
 */
export async function ensurePermission(
  permission: PluginPermission,
): Promise<void> {
  const existing = await PluginManager.hasPermission(permission);
  if (existing === 1) {
    return;
  }
  const result = await PluginManager.requestPermission(
    permission,
    descriptions[permission],
  );
  if (result === 1 || result === 2) {
    return;
  }
  if (result === -1) {
    throw new PermissionError(
      permission,
      'Permission was not granted. Tap the action again to show the permission dialog.',
    );
  }
  throw new PermissionError(
    permission,
    'Permission was denied. Allow it in the Supernote plugin settings, then try again.',
  );
}

export function ensureInternetPermission(): Promise<void> {
  return ensurePermission(INTERNET_PERMISSION);
}

export function ensureFileReadPermission(): Promise<void> {
  return ensurePermission(FILE_READ_PERMISSION);
}
