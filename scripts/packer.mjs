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

try {
  // Swap in dedicated npm README
  if (fs.existsSync(npmReadmePath)) {
    fs.copyFileSync(npmReadmePath, readmePath);
    console.log('[+] Loaded dedicated npm README from sdk/liate-ts/README.npm.md');
  }

  // 1. Pack @openliate/liate
  pkg.name = '@openliate/liate';
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  console.log('\n========================================');
  console.log(` Packing @openliate/liate (v${pkg.version})...`);
  console.log('========================================');
  execSync('npm pack', { cwd: tsRoot, stdio: 'inherit' });

  // 2. Pack openliate
  pkg.name = 'openliate';
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  console.log('\n========================================');
  console.log(` Packing openliate (v${pkg.version})...`);
  console.log('========================================');
  execSync('npm pack', { cwd: tsRoot, stdio: 'inherit' });

  console.log('\n[✓] Both npm packages packed successfully!\n');
} finally {
  fs.writeFileSync(pkgPath, originalPkg);
  if (originalReadme !== null) fs.writeFileSync(readmePath, originalReadme);
  else if (fs.existsSync(readmePath)) fs.rmSync(readmePath, { force: true });
  console.log('[+] Restored sdk/liate-ts/package.json and README.md');
}
