// Build the macOS Speech-framework helper before `npm start`, `npm run pack` or `npm run dist`.
// The helper ships as a tiny app bundle with its own Info.plist so macOS attributes the
// Speech Recognition permission prompt to it and LaunchServices can start it with the right
// privacy metadata (`open -W -n AviarySpeech.app --args ...`).
const { execFileSync } = require("node:child_process");
const { chmodSync, copyFileSync, mkdirSync, rmSync } = require("node:fs");
const { join } = require("node:path");

if (process.platform !== "darwin") process.exit(0);

const root = join(__dirname, "..");
const source = join(root, "native", "speech.swift");
const plist = join(root, "native", "Info.plist");
const outDir = join(root, "native", "bin");
const bundle = join(outDir, "AviarySpeech.app");
const executable = join(bundle, "Contents", "MacOS", "aviary-speech");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
copyFileSync(plist, join(bundle, "Contents", "Info.plist"));

const args = [
  "-O",
  source,
  "-o",
  executable,
  "-target",
  "arm64-apple-macos13.0",
  "-framework",
  "Speech",
  "-framework",
  "Foundation",
  "-Xlinker",
  "-sectcreate",
  "-Xlinker",
  "__TEXT",
  "-Xlinker",
  "__info_plist",
  "-Xlinker",
  plist,
];
execFileSync("swiftc", args, { stdio: "inherit" });
chmodSync(executable, 0o755);
// Re-sign ad hoc so the Info.plist is bound to the signature; TCC validates it.
execFileSync("codesign", ["--force", "--sign", "-", executable], { stdio: "inherit" });
execFileSync("codesign", ["--force", "--sign", "-", bundle], { stdio: "inherit" });
console.log(`aviary-speech built: ${bundle}`);
