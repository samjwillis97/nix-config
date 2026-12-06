import {PluginCommAPI, PluginFileAPI, PluginManager} from 'sn-plugin-lib';
import {
  DEVICE_STORAGE_ROOT,
  devicePathForOPC,
  fileNameForPath,
  isNotePath,
} from './paths';
import {ensureFileReadPermission} from './permissions';

interface APIErrorBody {
  code?: number;
  message?: string;
}

interface APIResponse<T> {
  success?: boolean;
  result?: T;
  error?: APIErrorBody;
}

export interface CurrentLocation {
  devicePath: string;
  fileName: string;
  page: number;
  isNote: boolean;
}

export class PluginApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginApiError';
  }
}

function sdkFailure(
  label: string,
  response: APIResponse<unknown> | null | undefined,
): string {
  const detail = response?.error?.message
    ? `: ${response.error.message}`
    : response?.error?.code
      ? ` (code ${response.error.code})`
      : '';
  return `${label} failed${detail}.`;
}

/**
 * Read the currently open NOTE/DOC file and its zero-based page index, then
 * convert the index to the bridge's 1-based page number.
 */
export async function getCurrentLocation(): Promise<CurrentLocation> {
  await ensureFileReadPermission();

  const pathResponse = (await PluginCommAPI.getCurrentFilePath()) as
    | APIResponse<string>
    | null
    | undefined;
  if (
    !pathResponse?.success ||
    typeof pathResponse.result !== 'string' ||
    pathResponse.result.trim() === ''
  ) {
    throw new PluginApiError(
      `${sdkFailure(
        'Reading the current file path',
        pathResponse,
      )} Open a note or document first.`,
    );
  }

  const pageResponse = (await PluginCommAPI.getCurrentPageNum()) as
    | APIResponse<number>
    | null
    | undefined;
  if (
    !pageResponse?.success ||
    typeof pageResponse.result !== 'number' ||
    pageResponse.result < 0
  ) {
    throw new PluginApiError(
      sdkFailure('Reading the current page', pageResponse),
    );
  }

  const rawPath = pathResponse.result.trim();
  const devicePath =
    rawPath === DEVICE_STORAGE_ROOT ||
    rawPath.startsWith(`${DEVICE_STORAGE_ROOT}/`)
      ? rawPath
      : devicePathForOPC(rawPath);

  return {
    devicePath,
    fileName: fileNameForPath(devicePath),
    // The SDK page index is zero-based; the bridge API is 1-based.
    page: pageResponse.result + 1,
    isNote: isNotePath(devicePath),
  };
}

/**
 * Open a review's document at its last-viewed page. A review OPC path is
 * translated to the device's shared-storage path first.
 */
export async function openReviewDocument(opcPath: string): Promise<void> {
  await ensureFileReadPermission();
  const devicePath = devicePathForOPC(opcPath);
  const response = (await PluginFileAPI.openFile(devicePath, -1)) as
    | APIResponse<boolean>
    | null
    | undefined;
  if (!response?.success || response.result !== true) {
    throw new PluginApiError(
      sdkFailure('Opening the document', response) ||
        `Could not open ${devicePath}. Check that the file exists on the device.`,
    );
  }
  // The plugin UI is full screen; close it so the document is visible.
  await PluginManager.closePluginView().catch(() => undefined);
}

export async function closePluginView(): Promise<void> {
  await PluginManager.closePluginView().catch(() => undefined);
}
