const fs = require("node:fs");
const path = require("node:path");

const EXECUTABLE_MASK = 0o111;
const MACHO_MAGICS = new Set([
  "feedface",
  "cefaedfe",
  "feedfacf",
  "cffaedfe",
  "cafebabe",
  "bebafeca",
  "cafebabf",
  "bfbafeca",
]);

function existingPath(value) {
  try {
    fs.lstatSync(value);
    return true;
  } catch {
    return false;
  }
}

function firstAppIn(appOutDir) {
  if (!appOutDir || !existingPath(appOutDir)) return null;
  for (const name of fs.readdirSync(appOutDir).sort()) {
    if (name.endsWith(".app")) return path.join(appOutDir, name);
  }
  return null;
}

function appPathFor(context) {
  const appOutDir = context.appOutDir;
  const productFilename = context.packager?.appInfo?.productFilename;
  const namedApp = productFilename ? path.join(appOutDir, `${productFilename}.app`) : null;
  if (namedApp && existingPath(namedApp)) return namedApp;
  return firstAppIn(appOutDir);
}

function versionDirectory(versionsPath) {
  const currentPath = path.join(versionsPath, "Current");
  if (existingPath(currentPath)) {
    const stat = fs.lstatSync(currentPath);
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(currentPath);
      return path.resolve(versionsPath, target);
    }
    if (stat.isDirectory()) return currentPath;
  }

  const versions = fs.readdirSync(versionsPath)
    .filter((name) => name !== "Current")
    .filter((name) => fs.lstatSync(path.join(versionsPath, name)).isDirectory())
    .sort();
  return versions[0] ? path.join(versionsPath, versions[0]) : null;
}

function normalizeFramework(frameworkPath) {
  const versionsPath = path.join(frameworkPath, "Versions");
  if (!existingPath(versionsPath)) return false;

  const currentVersionPath = versionDirectory(versionsPath);
  if (!currentVersionPath || !fs.lstatSync(currentVersionPath).isDirectory()) {
    throw new Error(`Unable to resolve Current version for ${frameworkPath}`);
  }

  for (const name of fs.readdirSync(currentVersionPath)) {
    const source = path.join(currentVersionPath, name);
    const destination = path.join(frameworkPath, name);
    if (existingPath(destination)) {
      fs.rmSync(destination, { force: true, recursive: true });
    }
    fs.renameSync(source, destination);
  }

  fs.rmSync(versionsPath, { force: true, recursive: true });

  const executable = path.join(frameworkPath, path.basename(frameworkPath, ".framework"));
  const infoPlist = path.join(frameworkPath, "Resources", "Info.plist");
  if (!existingPath(executable)) {
    throw new Error(`Normalized framework is missing executable: ${executable}`);
  }
  if (!existingPath(infoPlist)) {
    throw new Error(`Normalized framework is missing Info.plist: ${infoPlist}`);
  }

  return true;
}

function relativePath(root, value) {
  return path.relative(root, value).split(path.sep).join("/");
}

function pathFromRelative(root, relative) {
  return path.join(root, ...relative.split("/"));
}

function readDirectory(value) {
  try {
    return fs.readdirSync(value).sort();
  } catch {
    return [];
  }
}

function inferTargetArch(context) {
  const arch = context.arch;
  if (arch === "arm64" || arch === 3) return "arm64";
  if (arch === "x64" || arch === 1) return "x64";

  const archText = String(arch ?? "").toLowerCase();
  if (archText.includes("arm64")) return "arm64";
  if (archText.includes("x64")) return "x64";

  const outDir = String(context.appOutDir ?? "").toLowerCase();
  if (outDir.includes("arm64")) return "arm64";
  if (outDir.includes("x64")) return "x64";

  return null;
}

function removePath(root, relative, removed) {
  const target = pathFromRelative(root, relative);
  if (!existingPath(target)) return;
  fs.rmSync(target, { force: true, recursive: true });
  removed.push(relative);
}

function removeDirectoryChildren(root, relativeDirectory, shouldKeep, removed) {
  const directory = pathFromRelative(root, relativeDirectory);
  for (const name of readDirectory(directory)) {
    const child = path.join(directory, name);
    const stat = fs.lstatSync(child);
    if (!stat.isDirectory()) continue;
    if (shouldKeep(name)) continue;
    removePath(root, `${relativeDirectory}/${name}`, removed);
  }
}

function prunePlatformBundles(unpackedPath, targetArch) {
  const removed = [];
  removeDirectoryChildren(
    unpackedPath,
    "node_modules/onnxruntime-node/bin/napi-v6",
    (name) => name === "darwin",
    removed,
  );
  removeDirectoryChildren(
    unpackedPath,
    "node_modules/onnxruntime-node/bin/napi-v6/darwin",
    (name) => !targetArch || name === targetArch,
    removed,
  );
  // Rampart runs on the native runtime on Apple Silicon. Only Intel, which has
  // no native ORT binary, loads the WASM runtime.
  if (targetArch === "arm64") {
    removePath(unpackedPath, "node_modules/onnxruntime-web", removed);
  }

  const keepDarwinNodePty = (name) => {
    if (!name.startsWith("darwin-")) return false;
    if (!targetArch) return true;
    return name === `darwin-${targetArch}`;
  };
  const keepDarwinUnderscore = (name) => {
    if (!name.startsWith("darwin_")) return false;
    if (!targetArch) return true;
    return name === `darwin_${targetArch}`;
  };

  removeDirectoryChildren(
    unpackedPath,
    "node_modules/node-pty/prebuilds",
    keepDarwinNodePty,
    removed,
  );
  removeDirectoryChildren(
    unpackedPath,
    "node_modules/koffi/build/koffi",
    keepDarwinUnderscore,
    removed,
  );

  const sharpPackageRoot = pathFromRelative(unpackedPath, "node_modules/@img");
  for (const name of readDirectory(sharpPackageRoot)) {
    const match = /^(sharp(?:-libvips)?-darwin)-(arm64|x64)$/.exec(name);
    if (!match || !targetArch || match[2] === targetArch) continue;
    removePath(unpackedPath, `node_modules/@img/${name}`, removed);
  }

  return removed;
}

function prunePackageBinDirectories(unpackedPath) {
  const removed = [];

  function walk(directory) {
    for (const name of readDirectory(directory)) {
      const child = path.join(directory, name);
      const stat = fs.lstatSync(child);
      if (name === ".bin" && path.basename(directory) === "node_modules") {
        fs.rmSync(child, { force: true, recursive: true });
        removed.push(relativePath(unpackedPath, child));
        continue;
      }
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        walk(child);
      }
    }
  }

  if (existingPath(unpackedPath)) walk(unpackedPath);
  return removed;
}

function isMachOExecutable(filePath) {
  let file = null;
  try {
    file = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(4);
    if (fs.readSync(file, buffer, 0, 4, 0) !== 4) return false;
    return MACHO_MAGICS.has(buffer.toString("hex"));
  } catch {
    return false;
  } finally {
    if (file !== null) fs.closeSync(file);
  }
}

function stripScriptExecutableBits(unpackedPath) {
  const stripped = [];

  function walk(directory) {
    for (const name of readDirectory(directory)) {
      const child = path.join(directory, name);
      const stat = fs.lstatSync(child);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        walk(child);
        continue;
      }
      if (!stat.isFile() || (stat.mode & EXECUTABLE_MASK) === 0) continue;
      if (isMachOExecutable(child)) continue;

      fs.chmodSync(child, (stat.mode & 0o7777) & ~EXECUTABLE_MASK);
      stripped.push(relativePath(unpackedPath, child));
    }
  }

  if (existingPath(unpackedPath)) walk(unpackedPath);
  return stripped;
}

function sanitizePackagedResources(appPath, context) {
  const unpackedPath = path.join(appPath, "Contents", "Resources", "app.asar.unpacked");
  if (!existingPath(unpackedPath)) return { removed: [], stripped: [] };

  const targetArch = inferTargetArch(context);
  const removed = [
    ...prunePlatformBundles(unpackedPath, targetArch),
    ...prunePackageBinDirectories(unpackedPath),
  ];
  const stripped = stripScriptExecutableBits(unpackedPath);

  return { removed, stripped };
}

exports.default = async function normalizeMacFrameworks(context) {
  if (context.electronPlatformName !== "darwin") return;

  const appPath = appPathFor(context);
  if (!appPath) throw new Error(`Unable to find .app bundle in ${context.appOutDir}`);

  const sanitized = sanitizePackagedResources(appPath, context);

  const frameworksPath = path.join(appPath, "Contents", "Frameworks");
  if (!existingPath(frameworksPath)) {
    if (sanitized.removed.length || sanitized.stripped.length) {
      console.log(
        `Sanitized macOS packaged resources: removed ${sanitized.removed.length} path(s), stripped executable bit from ${sanitized.stripped.length} file(s)`,
      );
    }
    return;
  }

  const normalized = [];
  for (const name of fs.readdirSync(frameworksPath).sort()) {
    if (!name.endsWith(".framework")) continue;
    const frameworkPath = path.join(frameworksPath, name);
    if (!fs.lstatSync(frameworkPath).isDirectory()) continue;
    if (normalizeFramework(frameworkPath)) normalized.push(name);
  }

  if (normalized.length) {
    console.log(`Normalized macOS frameworks for signing: ${normalized.join(", ")}`);
  }

  if (sanitized.removed.length || sanitized.stripped.length) {
    console.log(
      `Sanitized macOS packaged resources: removed ${sanitized.removed.length} path(s), stripped executable bit from ${sanitized.stripped.length} file(s)`,
    );
  }
};

exports._internal = {
  inferTargetArch,
  sanitizePackagedResources,
};
