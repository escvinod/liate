import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const rootDir = resolve(import.meta.dirname, "..");
const buildDir = join(rootDir, "build");
const distCppDir = join(rootDir, "dist", "cpp");
const distCliDir = join(rootDir, "dist", "cli");

const winLocalAppData = process.env.LOCALAPPDATA || "";
const extraPaths =
  process.platform === "win32"
    ? [
        "C:\\msys64\\ucrt64\\bin",
        "C:\\Program Files\\CMake\\bin",
        join(winLocalAppData, "Microsoft", "WinGet", "Links"),
        join(winLocalAppData, "Microsoft", "WinGet", "Packages", "Ninja-build.Ninja_Microsoft.Winget.Source_8wekyb3d8bbwe")
      ]
    : [];

const pathSep = process.platform === "win32" ? ";" : ":";
const env = {
  ...process.env,
  PATH: [...extraPaths.filter((p) => existsSync(p)), process.env.PATH || ""].join(pathSep)
};

function run(cmd, args) {
  const res = spawnSync(cmd, args, { cwd: rootDir, env, stdio: "inherit" });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

const cargoArgs = ["build", "-p", "liate-ffi", "--release", process.env.CI ? "--locked" : "--offline"];
run("cargo", cargoArgs);
const cmakeArgs = ["-S", ".", "-B", "build", "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release"];
if (process.platform === "win32" && existsSync("C:\\msys64\\ucrt64\\bin\\g++.exe")) {
  cmakeArgs.push("-DCMAKE_CXX_COMPILER=C:/msys64/ucrt64/bin/g++.exe");
}
run("cmake", cmakeArgs);
run("cmake", ["--build", "build", "--parallel"]);

mkdirSync(distCppDir, { recursive: true });
mkdirSync(distCliDir, { recursive: true });

const artifacts =
  process.platform === "win32"
    ? [
        "liate.dll",
        "liate_cpp.exe",
        "liate_rust_core.dll",
        "libsqlite3-0.dll",
        "libwinpthread-1.dll"
      ]
    : process.platform === "darwin"
      ? ["libliate.dylib", "liate_cpp", "libliate_rust_core.dylib"]
      : ["libliate.so", "liate_cpp", "libliate_rust_core.so"];

for (const name of artifacts) {
  const buildCandidate = join(buildDir, name);
  const rustCandidate = join(rootDir, "target", "release", name);
  const src = existsSync(buildCandidate) ? buildCandidate : rustCandidate;
  if (existsSync(src)) {
    copyFileSync(src, join(distCppDir, name));
    if (name !== "liate.dll" && name !== "libliate.dylib" && name !== "libliate.so") {
      const targetName = name === "liate_cpp.exe" ? "liate.exe" : name === "liate_cpp" ? "liate" : name;
      copyFileSync(src, join(distCliDir, targetName));
    }
  }
}

console.log(`Staged C++23 runtime into ${distCppDir} and native CLI into ${distCliDir}`);
