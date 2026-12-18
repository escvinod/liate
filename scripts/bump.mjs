#!/usr/bin/env node
/**
 * Liate Unified Version Synchronizer & Drift Checker
 * Bumps or verifies the version across C++23, Rust, TypeScript, Python, Deno, WASM, and Docs version configs.
 *
 * Usage:
 *   node scripts/bump.mjs 0.6.0
 *   node scripts/bump.mjs --check
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const arg = process.argv[2]?.trim();

function checkVersions() {
  const checks = [
    { file: 'CMakeLists.txt', extract: (t) => t.match(/project\(liate_cpp VERSION ([^\s)]+)/)?.[1] },
    { file: 'Cargo.toml', extract: (t) => t.match(/^version = "([^"]+)"/m)?.[1] },
    { file: 'src/core/c_api.cpp', extract: (t) => t.match(/liate_cpp_version\(void\)\s*\{\s*return "([^"]+)";/)?.[1] },
    { file: 'liate.cpp', extract: (t) => t.match(/liate\.cpp v([0-9]+\.[0-9]+\.[0-9]+)/)?.[1] },
    { file: 'src/runtime/server.cpp', extract: (t) => t.match(/o\["version"\] = Json\("([^"]+)"\)/)?.[1] },
    { file: 'rust/mcp/src/http.rs', extract: (t) => t.match(/user_agent\("Liate-Cpp\/([^"]+)"\)/)?.[1] },
    { file: 'skills/liate/SKILL.md', extract: (t) => t.match(/^\s*version:\s*"([^"]+)"/m)?.[1] },
    { file: 'docs/package.json', extract: (t) => JSON.parse(t).version },
    { file: 'docs/content/docs/logo/dark.svg', extract: (t) => t.match(/>v([^<]+)</)?.[1] },
    { file: 'docs/content/docs/logo/light.svg', extract: (t) => t.match(/>v([^<]+)</)?.[1] },
  ];

  const cargoToml = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
  const expected = cargoToml.match(/^version = "([^"]+)"/m)?.[1];
  if (!expected || !SEMVER_RE.test(expected)) {
    console.error(`[Error] Cargo.toml contains invalid SemVer: '${expected}'`);
    process.exit(1);
  }

  let mismatches = 0;
  for (const entry of checks) {
    const fullPath = path.join(root, entry.file);
    if (!fs.existsSync(fullPath)) {
      console.error(`[FAIL] Missing config file: ${entry.file}`);
      mismatches++;
      continue;
    }
    const found = entry.extract(fs.readFileSync(fullPath, 'utf8'));
    if (found !== expected) {
      console.error(`[FAIL] Version drift in ${entry.file}: found '${found || '(none)'}', expected '${expected}'`);
      mismatches++;
    } else {
      console.log(`[✓] ${entry.file}: v${found}`);
    }
  }

  if (mismatches > 0) {
    console.error(`\n[Error] ${mismatches} config file(s) out of sync. Run: node scripts/bump.mjs ${expected}\n`);
    process.exit(1);
  }
  console.log(`\n[✓] All ${checks.length} version configs synchronized at v${expected}.\n`);
  process.exit(0);
}

if (arg === '--check' || arg === 'check') {
  checkVersions();
}

const targetVersion = arg?.replace(/^v/, '');
if (!targetVersion || !SEMVER_RE.test(targetVersion)) {
  console.error('[Error] Specify a valid SemVer (e.g. node scripts/bump.mjs 0.5.0) or --check');
  process.exit(1);
}

console.log(`\n========================================`);
console.log(` Bumping Liate to version: v${targetVersion}`);
console.log(`========================================\n`);

function updateFile(relPath, pattern, replacement) {
  const fullPath = path.join(root, relPath);
  if (!fs.existsSync(fullPath)) return;
  const content = fs.readFileSync(fullPath, 'utf8');
  const updated = content.replace(pattern, replacement);
  if (content !== updated) {
    fs.writeFileSync(fullPath, updated, 'utf8');
    console.log(`[✓] Updated ${relPath}`);
  } else {
    console.log(`[-] Already up to date: ${relPath}`);
  }
}

// 0. C++23 & Rust Core
updateFile('CMakeLists.txt', /project\(liate_cpp VERSION [^\s)]+/, `project(liate_cpp VERSION ${targetVersion}`);
updateFile('Cargo.toml', /^version = ".*?"/m, `version = "${targetVersion}"`);
updateFile('src/core/c_api.cpp', /(liate_cpp_version\(void\)\s*\{\s*return ")[^"]+(")/, `$1${targetVersion}$2`);
updateFile('liate.cpp', /liate\.cpp v\d+\.\d+\.\d+/g, `liate.cpp v${targetVersion}`);
updateFile('liate.cpp', /\(v\d+\.\d+\.\d+\)/g, `(v${targetVersion})`);
updateFile('src/runtime/server.cpp', /(o\["version"\] = Json\(")[^"]+("\))/, `$1${targetVersion}$2`);
updateFile('rust/mcp/src/http.rs', /Liate-Cpp\/\d+\.\d+\.\d+/g, `Liate-Cpp/${targetVersion}`);

// 1. Badges in README & Skill metadata
updateFile('README.md', /badge\/(version|liate|openliate)-v\d+\.\d+\.\d+/g, `badge/$1-v${targetVersion}`);
updateFile('README.md', /alt="v\d+\.\d+\.\d+"/g, `alt="v${targetVersion}"`);

updateFile('skills/liate/SKILL.md', /(^\s*version:\s*")[^"]*(")/m, `$1${targetVersion}$2`);

// 5. Mintlify Docs package & header version badges
updateFile('docs/package.json', /"version":\s*".*?"/, `"version": "${targetVersion}"`);
updateFile('docs/content/docs/logo/dark.svg', />v\d+\.\d+\.\d+</, `>v${targetVersion}<`);
updateFile('docs/content/docs/logo/light.svg', />v\d+\.\d+\.\d+</, `>v${targetVersion}<`);
updateFile('docs/content/docs/layers/large-models.mdx', /Supported Providers \(v\d+\.\d+\.\d+\)/, `Supported Providers (v${targetVersion})`);

console.log(`\n[✓] Successfully synchronized all files to v${targetVersion}!\n`);
