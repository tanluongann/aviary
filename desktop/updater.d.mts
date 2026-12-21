// Types for the macOS shell's self-hosted updater module.

export interface UpdateAsset {
  url: string;
  sha256: string;
}

export interface UpdateManifest {
  version: string;
  available: boolean;
  mac: { zip: UpdateAsset; dmg?: UpdateAsset };
  android?: { apk: UpdateAsset; versionCode?: number };
}

export function compareVersions(a: string | undefined, b: string | undefined): number;

export function parseUpdateManifest(
  raw: unknown,
  manifestUrl: string,
  currentVersion?: string,
): UpdateManifest;

export function sha256File(path: string): Promise<string>;

export function downloadVerified(options: {
  url: string;
  sha256: string;
  dest: string;
  fetchImpl?: typeof fetch;
  maxBytes?: number;
}): Promise<string>;

export function extractUpdate(zipPath: string, destDir: string): Promise<void>;

export function findAppBundle(dir: string): Promise<string | undefined>;

export function verifyAppBundle(appPath: string, expectedVersion: string): Promise<boolean>;

export function appBundlePath(execPath: string): string;

export function installScript(): string;
