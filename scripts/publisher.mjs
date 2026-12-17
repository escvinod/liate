import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const tsRoot = path.join(root, 'sdk', 'liate-ts');
const pkgPath = path.join(tsRoot, 'package.json');
const readmePath = path.join(tsRoot, 'README.md');
const npmReadmePath = path.join(tsRoot, 'README.npm.md');

const originalPkg = fs.readFileSync(pkgPath, 'utf8');
const originalReadme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : null;
const pkg = JSON.parse(originalPkg);
const version = pkg.version;

// In CI (GitHub Actions), attach cryptographic provenance via OIDC
const provenanceFlag = process.env.CI ? ' --provenance' : '';

function prepareCleanGit(pkgName) {
  if (process.env.CI) {
    try {
      execSync('git config user.name "github-actions[bot]" && git config user.email "github-actions[bot]@users.noreply.github.com"', { cwd: root, stdio: 'ignore' });
      execSync(`git commit -am "chore(release): package ${pkgName}@${version} for OIDC provenance" || true`, { cwd: root, stdio: 'ignore' });
    } catch (_) {}
  }
}

function safePublish(cmd, pkgName) {
  try {
    prepareCleanGit(pkgName);
    execSync(cmd, { cwd: tsRoot, stdio: 'inherit' });
  } catch (err) {
    // If the version is already published on npm, do not fail
    try {
      const remoteVer = execSync(`npm view ${pkgName} version`, { encoding: 'utf8' }).trim();
      if (remoteVer === version) {
        console.log(`\n[!] Package '${pkgName}@${version}' is already published on npm. Skipping gracefully.\n`);
        return;
      }
    } catch (_) {}
    throw err;
  }
}

try {
  // Swap in dedicated npm README
  if (fs.existsSync(npmReadmePath)) {
    fs.copyFileSync(npmReadmePath, readmePath);
    console.log('[+] Loaded dedicated npm README from sdk/liate-ts/README.npm.md');
  }

  // 1. Publish openliate (unscoped)
  pkg.name = 'openliate';
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  console.log('\n========================================');
  console.log(` Publishing openliate (v${version}) to npm...`);
  console.log('========================================');
  safePublish(`npm publish --access public${provenanceFlag}`, 'openliate');

  // 2. Publish @openliate/liate (org-scoped)
  pkg.name = '@openliate/liate';
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  console.log('\n========================================');
  console.log(` Publishing @openliate/liate (v${version}) to npm...`);
  console.log('========================================');
  safePublish(`npm publish --access public${provenanceFlag}`, '@openliate/liate');

  console.log('\n[✓] NPM publishing completed successfully!\n');
} finally {
  fs.writeFileSync(pkgPath, originalPkg);
  if (originalReadme !== null) fs.writeFileSync(readmePath, originalReadme);
  else if (fs.existsSync(readmePath)) fs.rmSync(readmePath, { force: true });
  console.log('[+] Restored sdk/liate-ts/package.json and README.md');
}
