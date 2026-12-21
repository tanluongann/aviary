// electron-builder skips signing when no Developer ID is configured, which leaves the app with
// Electron's linker signature (identifier "Electron", plist not bound). macOS then refuses its
// notifications: "Entitlement 'com.apple.private.usernotifications.bundle-identifiers' required".
// Ad-hoc signing binds the bundle identifier and Info.plist, which is enough on this Mac. A real
// Developer ID, when one is configured, is applied after this hook and replaces the signature.
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { existsSync } = require("node:fs");
const { join } = require("node:path");

const execFileAsync = promisify(execFile);

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;
  const appPath = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const speechHelper = join(appPath, "Contents", "Resources", "native", "AviarySpeech.app");
  if (existsSync(speechHelper)) {
    await execFileAsync("codesign", ["--force", "--deep", "--sign", "-", speechHelper]);
  }
  console.log(`  • ad-hoc signing ${appPath}`);
  await execFileAsync("codesign", ["--force", "--deep", "--sign", "-", appPath]);
};
