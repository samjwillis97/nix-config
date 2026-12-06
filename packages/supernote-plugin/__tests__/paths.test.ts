import {
  cleanAbsolutePath,
  DEVICE_STORAGE_ROOT,
  devicePathForOPC,
  fileNameForPath,
  isNotePath,
  PathMappingError,
} from '../src/paths';

describe('devicePathForOPC', () => {
  it.each([
    ['/NOTE/Note/DAILY.note', '/storage/emulated/0/Note/DAILY.note'],
    ['/note/note/DAILY.note', '/storage/emulated/0/Note/DAILY.note'],
    [
      '/NOTE/Note/Projects/WORK.note',
      '/storage/emulated/0/Note/Projects/WORK.note',
    ],
    ['/DOCUMENT/Document/Book.pdf', '/storage/emulated/0/Document/Book.pdf'],
    [
      '/INBOX/Agent/Book v1.epub',
      '/storage/emulated/0/INBOX/Agent/Book v1.epub',
    ],
    ['/EXPORT/DAILY.note', '/storage/emulated/0/EXPORT/DAILY.note'],
    ['/SCREENSHOT/shot.png', '/storage/emulated/0/Screenshot/shot.png'],
    ['/NOTE/MyStyle/style', '/storage/emulated/0/MyStyle/style'],
    ['/Projects/plan.note', '/storage/emulated/0/Projects/plan.note'],
    [
      '/storage/emulated/0/Note/DAILY.note',
      '/storage/emulated/0/Note/DAILY.note',
    ],
    [
      '/storage/emulated/0/INBOX/Agent//Book.epub',
      '/storage/emulated/0/INBOX/Agent/Book.epub',
    ],
  ])('maps %s to %s', (opcPath, expected) => {
    expect(devicePathForOPC(opcPath)).toBe(expected);
  });

  it('does not confuse a longer folder with the Note mapping', () => {
    expect(devicePathForOPC('/NOTE/Notebook/WORK.note')).toBe(
      '/storage/emulated/0/NOTE/Notebook/WORK.note',
    );
  });

  it('rejects empty, relative, root-only and traversal paths', () => {
    expect(() => devicePathForOPC('')).toThrow(PathMappingError);
    expect(() => devicePathForOPC('Note/DAILY.note')).toThrow(PathMappingError);
    expect(() => devicePathForOPC(DEVICE_STORAGE_ROOT)).toThrow(
      PathMappingError,
    );
    expect(() => devicePathForOPC('/NOTE/Note/../Document/Book.pdf')).toThrow(
      PathMappingError,
    );
  });
});

describe('cleanAbsolutePath', () => {
  it('keeps spaces and unicode while collapsing empty segments', () => {
    expect(cleanAbsolutePath('//INBOX//Agent/Book v1.epub')).toBe(
      '/INBOX/Agent/Book v1.epub',
    );
    expect(cleanAbsolutePath('/NOTE/Note/日本語.note')).toBe(
      '/NOTE/Note/日本語.note',
    );
  });

  it('rejects a path that only contains slashes', () => {
    expect(() => cleanAbsolutePath('///')).toThrow(PathMappingError);
  });
});

describe('path display helpers', () => {
  it('returns the last segment', () => {
    expect(fileNameForPath('/INBOX/Agent/Book v1.epub')).toBe('Book v1.epub');
    expect(fileNameForPath('DAILY.note')).toBe('DAILY.note');
  });

  it('recognizes note files case-insensitively', () => {
    expect(isNotePath('/storage/emulated/0/Note/DAILY.note')).toBe(true);
    expect(isNotePath('/storage/emulated/0/Document/Book.pdf')).toBe(false);
    expect(isNotePath('/storage/emulated/0/Note/README.NOTE')).toBe(true);
  });
});
