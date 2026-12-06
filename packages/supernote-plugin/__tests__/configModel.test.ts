import {
  ConfigValidationError,
  DEFAULT_BASE_URL,
  maskedToken,
  normalizeBaseUrl,
  parseStoredConfig,
  serializeConfig,
} from '../src/configModel';

describe('normalizeBaseUrl', () => {
  it.each([
    [DEFAULT_BASE_URL, DEFAULT_BASE_URL],
    ['https://example.test/', 'https://example.test'],
    ['https://example.test/bridge/', 'https://example.test/bridge'],
    ['example.test', 'https://example.test'],
    ['http://127.0.0.1:18091', 'http://127.0.0.1:18091'],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeBaseUrl(input)).toBe(expected);
  });

  it('rejects empty, non-http and malformed values', () => {
    expect(normalizeBaseUrl('')).toBeNull();
    expect(normalizeBaseUrl('ftp://example.test')).toBeNull();
    expect(normalizeBaseUrl('https://')).toBeNull();
    expect(normalizeBaseUrl('https://example.test/a b')).toBeNull();
  });
});

describe('stored configuration', () => {
  it('round-trips through JSON', () => {
    const raw = serializeConfig({
      baseUrl: DEFAULT_BASE_URL,
      token: 'device-token',
    });
    expect(parseStoredConfig(raw)).toEqual({
      baseUrl: DEFAULT_BASE_URL,
      token: 'device-token',
    });
  });

  it('rejects invalid JSON, an invalid URL and an empty token', () => {
    expect(() => parseStoredConfig('{')).toThrow(ConfigValidationError);
    expect(() =>
      parseStoredConfig('{"baseUrl":"ftp://example.test","token":"x"}'),
    ).toThrow(ConfigValidationError);
    expect(() =>
      parseStoredConfig(`{"baseUrl":"${DEFAULT_BASE_URL}","token":" "}`),
    ).toThrow(ConfigValidationError);
  });

  it('masks a saved token without revealing its length', () => {
    expect(maskedToken('')).toBe('Not set');
    expect(maskedToken('device-token')).toBe('••••••••');
  });
});
