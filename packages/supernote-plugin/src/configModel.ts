import type {PluginConfig} from './types';

export const DEFAULT_BASE_URL =
  'https://supernote-bridge-teeny.williscloud.org';
export const CONFIG_FILE_NAME = 'supernote-agent-config.json';
export const CONFIG_VERSION = 1;

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigValidationError';
  }
}

/**
 * Accept an http(s) URL with an optional path prefix. A bare host is treated
 * as https://. Trailing slashes are removed because the API client appends
 * absolute paths such as /api/v1/reviews.
 */
export function normalizeBaseUrl(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === '') {
    return null;
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  if (!/^https?:\/\/[^\s/?#]+(?:\/[^\s?#]*)?$/i.test(withScheme)) {
    return null;
  }
  return withScheme.replace(/\/+$/, '');
}

export function parseStoredConfig(raw: string): PluginConfig {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new ConfigValidationError(
      'The saved configuration is not valid JSON. Open Settings and save it again.',
    );
  }
  if (typeof value !== 'object' || value === null) {
    throw new ConfigValidationError(
      'The saved configuration is not an object.',
    );
  }
  const record = value as Record<string, unknown>;
  const baseUrl =
    typeof record.baseUrl === 'string'
      ? normalizeBaseUrl(record.baseUrl)
      : null;
  const token = typeof record.token === 'string' ? record.token : '';
  if (!baseUrl) {
    throw new ConfigValidationError(
      'The saved API URL is invalid. Open Settings and save it again.',
    );
  }
  if (token.trim() === '') {
    throw new ConfigValidationError(
      'The saved device token is empty. Open Settings and enter it again.',
    );
  }
  return {baseUrl, token: token.trim()};
}

export function serializeConfig(config: PluginConfig): string {
  return `${JSON.stringify(
    {
      version: CONFIG_VERSION,
      baseUrl: config.baseUrl,
      token: config.token,
    },
    null,
    2,
  )}\n`;
}

/** A fixed-length mask; the stored token is never rendered in clear text. */
export function maskedToken(token: string): string {
  return token.trim() === '' ? 'Not set' : '••••••••';
}
