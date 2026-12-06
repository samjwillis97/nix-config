/**
 * Path mapping between the bridge's OPC paths and the Supernote device's
 * shared-storage paths.
 *
 * The bridge's internal/api/paths.go maps device paths to OPC paths. The plugin
 * needs the reverse direction when a review names its document, for example
 * /INBOX/Agent/Book.epub -> /storage/emulated/0/INBOX/Agent/Book.epub.
 */

export const DEVICE_STORAGE_ROOT = '/storage/emulated/0';

interface RootMapping {
  opcPrefix: string;
  devicePrefix: string;
}

// Longest prefixes first so /NOTE/Note wins over any shorter prefix.
const ROOT_MAPPINGS: RootMapping[] = [
  {opcPrefix: '/DOCUMENT/Document', devicePrefix: '/Document'},
  {opcPrefix: '/SCREENSHOT', devicePrefix: '/Screenshot'},
  {opcPrefix: '/NOTE/MyStyle', devicePrefix: '/MyStyle'},
  {opcPrefix: '/NOTE/Note', devicePrefix: '/Note'},
  {opcPrefix: '/INBOX', devicePrefix: '/INBOX'},
  {opcPrefix: '/EXPORT', devicePrefix: '/EXPORT'},
];

export class PathMappingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathMappingError';
  }
}

/**
 * Reject `..` and collapse duplicate or trailing slashes without losing
 * spaces or non-ASCII characters in file names.
 */
export function cleanAbsolutePath(input: string): string {
  const trimmed = input.trim();
  if (trimmed === '') {
    throw new PathMappingError('Path is empty.');
  }
  if (!trimmed.startsWith('/')) {
    throw new PathMappingError('Path must be absolute.');
  }
  const segments: string[] = [];
  for (const segment of trimmed.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      throw new PathMappingError('Path must not contain "..".');
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    throw new PathMappingError('Path must name a file or folder.');
  }
  return `/${segments.join('/')}`;
}

function hasPathPrefix(value: string, prefix: string): boolean {
  if (!value.toLowerCase().startsWith(prefix.toLowerCase())) {
    return false;
  }
  return value.length === prefix.length || value[prefix.length] === '/';
}

/**
 * Convert a bridge OPC path to the path the Supernote SDK's openFile expects.
 * A path that is already a device path is returned cleaned.
 */
export function devicePathForOPC(opcPath: string): string {
  const cleaned = cleanAbsolutePath(opcPath);

  if (
    cleaned === DEVICE_STORAGE_ROOT ||
    cleaned.startsWith(`${DEVICE_STORAGE_ROOT}/`)
  ) {
    if (cleaned === DEVICE_STORAGE_ROOT) {
      throw new PathMappingError(
        `Path must name something below ${DEVICE_STORAGE_ROOT}.`,
      );
    }
    return cleaned;
  }

  for (const mapping of ROOT_MAPPINGS) {
    if (!hasPathPrefix(cleaned, mapping.opcPrefix)) {
      continue;
    }
    const tail = cleaned.slice(mapping.opcPrefix.length);
    return `${DEVICE_STORAGE_ROOT}${mapping.devicePrefix}${tail}`;
  }

  // Other OPC roots keep their path below /, matching the bridge's fallback.
  return `${DEVICE_STORAGE_ROOT}${cleaned}`;
}

/** The display name of a device or OPC path, without requiring Node's path. */
export function fileNameForPath(value: string): string {
  const normalized = value.trim().replace(/\/+$/, '');
  const lastSlash = normalized.lastIndexOf('/');
  return lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
}

export function isNotePath(value: string): boolean {
  return /\.note$/i.test(fileNameForPath(value));
}
