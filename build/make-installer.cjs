// Compiles build/installer.nsi with the NSIS copy that electron-builder downloads (works on Windows, Linux and macOS).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const version = require('../package.json').version;
const cache = process.env.ELECTRON_BUILDER_CACHE || (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache') : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Caches', 'electron-builder') : path.join(os.homedir(), '.cache', 'electron-builder'));
const nsisRoot = fs.readdirSync(path.join(cache, 'nsis')).filter((d) => /^nsis-\d/.test(d)).sort().map((d) => path.join(cache, 'nsis', d)).pop();
if (!nsisRoot) throw new Error('NSIS not found — run electron-builder once first.');
const bin = process.platform === 'win32' ? path.join(nsisRoot, 'makensis.exe') : path.join(nsisRoot, process.platform === 'darwin' ? 'mac' : 'linux', 'makensis');
execFileSync(bin, ['-V2', `-DVERSION=${version}`, 'installer.nsi'], { cwd: __dirname, stdio: 'inherit', env: { ...process.env, NSISDIR: nsisRoot } });
console.log(`  • built release/NOEMA-Setup-${version}.exe`);
