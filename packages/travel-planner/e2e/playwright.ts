import { accessSync, constants } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

interface PlaywrightBrowserContext {
  newPage(): Promise<PlaywrightPage>;
  setOffline(offline: boolean): Promise<void>;
  close(): Promise<void>;
}

export interface PlaywrightBrowser {
  newContext(options?: {
    viewport?: { width: number; height: number };
    isMobile?: boolean;
    hasTouch?: boolean;
    ignoreHTTPSErrors?: boolean;
  }): Promise<PlaywrightBrowserContext>;
  close(): Promise<void>;
}

interface PlaywrightLocator {
  first(): PlaywrightLocator;
  nth(index: number): PlaywrightLocator;
  count(): Promise<number>;
  click(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  inputValue(options?: { timeout?: number }): Promise<string>;
  textContent(options?: { timeout?: number }): Promise<string | null>;
  isVisible(): Promise<boolean>;
  waitFor(options?: {
    state?: "visible" | "attached" | "detached" | "hidden";
    timeout?: number;
  }): Promise<void>;
  press(key: string): Promise<void>;
  boundingBox(): Promise<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>;
}

export interface PlaywrightPage {
  goto(
    url: string,
    options?: { waitUntil?: "load" | "domcontentloaded" | "networkidle" },
  ): Promise<unknown>;
  url(): string;
  reload(options?: { waitUntil?: "load" | "domcontentloaded" | "networkidle" }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  waitForFunction<T, Arg = undefined>(
    fn: (arg: Arg) => T,
    arg?: Arg,
    options?: { timeout?: number; polling?: number },
  ): Promise<unknown>;
  evaluate<T, Arg = undefined>(fn: (arg: Arg) => T, arg?: Arg): Promise<T>;
  emulateMedia(options: { media?: "screen" | "print" | null }): Promise<void>;
  locator(selector: string): PlaywrightLocator;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): PlaywrightLocator;
  getByLabel(text: string | RegExp, options?: { exact?: boolean }): PlaywrightLocator;
  getByText(text: string | RegExp, options?: { exact?: boolean }): PlaywrightLocator;
  keyboard: { press(key: string): Promise<void> };
  bringToFront(): Promise<void>;
  route(
    url: string | RegExp,
    handler: (route: {
      fulfill(response: { status?: number; contentType?: string; body?: string }): Promise<void>;
      abort(): Promise<void>;
    }) => Promise<void> | void,
  ): Promise<void>;
  on(event: "console", handler: (msg: PlaywrightConsoleMessage) => void): void;
  on(event: "pageerror", handler: (err: Error) => void): void;
  close(): Promise<void>;
}

interface PlaywrightConsoleMessage {
  type(): string;
  text(): string;
}

export interface PlaywrightModule {
  chromium: {
    launch(options?: {
      executablePath?: string;
      headless?: boolean;
      args?: string[];
    }): Promise<PlaywrightBrowser>;
  };
}

function isExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(binary: string): string | undefined {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir === "") {
      continue;
    }
    const full = path.join(dir, binary);
    if (isExecutable(full)) {
      return full;
    }
  }
  return undefined;
}

export function resolveBrowserExecutable(): string | undefined {
  const explicit = process.env.WAYBOOK_BROWSER_EXECUTABLE;
  if (explicit !== undefined && explicit !== "") {
    return explicit;
  }

  // If Playwright's managed browsers are configured, let playwright-core pick them.
  if (
    process.env.PLAYWRIGHT_BROWSERS_PATH !== undefined &&
    process.env.PLAYWRIGHT_BROWSERS_PATH !== ""
  ) {
    return undefined;
  }

  for (const candidate of [
    "chromium",
    "chromium-browser",
    "google-chrome",
    "google-chrome-stable",
  ]) {
    const found = findOnPath(candidate);
    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

export async function loadPlaywright(): Promise<PlaywrightModule> {
  const explicit = process.env.PLAYWRIGHT_CORE_PATH;
  if (explicit !== undefined && explicit !== "") {
    const specifier = path.isAbsolute(explicit) ? pathToFileURL(explicit).href : explicit;
    const loaded = (await import(specifier)) as Partial<PlaywrightModule> & {
      default?: Partial<PlaywrightModule>;
    };
    const mod = loaded.chromium !== undefined ? loaded : loaded.default;
    if (mod?.chromium === undefined) {
      throw new Error(`PLAYWRIGHT_CORE_PATH (${explicit}) did not export chromium`);
    }
    return mod as PlaywrightModule;
  }

  const specifier = "playwright-core";
  const loaded = (await import(specifier)) as Partial<PlaywrightModule> & {
    default?: Partial<PlaywrightModule>;
  };
  const mod = loaded.chromium !== undefined ? loaded : loaded.default;
  if (mod?.chromium === undefined) {
    throw new Error("playwright-core did not export chromium");
  }
  return mod as PlaywrightModule;
}
