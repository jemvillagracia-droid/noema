// Embeds the NOEMA icon and version information into NOEMA.exe using pure JavaScript
// (no Wine needed when building Windows releases on Linux/macOS).
const fs = require('node:fs');
const path = require('node:path');
const ResEdit = require('resedit');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const exePath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const version = context.packager.appInfo.version.split('.').map(Number);
  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);
  const icon = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  const group = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)[0];
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, group ? group.id : 1, group ? group.lang : 1033, icon.icons.map((i) => i.data));
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] || ResEdit.Resource.VersionInfo.createEmpty();
  const lang = { lang: 1033, codepage: 1200 };
  vi.setStringValues(lang, {
    FileDescription: 'NOEMA — quiz maker', ProductName: 'NOEMA', CompanyName: 'NOEMA', LegalCopyright: '© NOEMA',
    InternalName: 'NOEMA', OriginalFilename: 'NOEMA.exe', FileVersion: context.packager.appInfo.version, ProductVersion: context.packager.appInfo.version,
  });
  vi.setFileVersion(version[0], version[1], version[2], 0, 1033);
  vi.setProductVersion(version[0], version[1], version[2], 0, 1033);
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log('  • embedded icon and version info  file=' + path.basename(exePath));
};
