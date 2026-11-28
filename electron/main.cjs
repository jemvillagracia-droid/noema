// NOEMA desktop shell (Electron). Serves the built app from app://noema/ so that
// workers, IndexedDB storage and downloads behave like a normal website, fully offline.
const { app, BrowserWindow, protocol, net, shell, Menu, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

// Portable build: keep all data in a folder next to the .exe so it travels on a USB stick.
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  app.setPath('userData', path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'NOEMA Data'));
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const DIST = path.join(__dirname, '..', 'dist');
let win = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    protocol.handle('app', (req) => {
      const { pathname } = new URL(req.url);
      let file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
      if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
      return net.fetch(pathToFileURL(file).toString());
    });

    // Content-Security-Policy: only the app itself, plus the OCR engine's download hosts.
    const CSP = [
      "default-src 'self'",
      "script-src 'self' blob: 'wasm-unsafe-eval' https://cdn.jsdelivr.net",
      "worker-src 'self' blob: https://cdn.jsdelivr.net",
      "connect-src 'self' blob: data: https://cdn.jsdelivr.net https://tessdata.projectnaptha.com",
      "img-src 'self' data: blob:",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data:",
    ].join('; ');
    const { session } = require('electron');
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      if (details.url.startsWith('app://')) cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [CSP] } });
      else cb({});
    });

    Menu.setApplicationMenu(null);
    win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 900,
      minHeight: 600,
      title: 'NOEMA',
      backgroundColor: '#f3f6fc',
      icon: path.join(__dirname, '..', 'build', 'icon.png'),
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, spellcheck: true },
    });
    win.once('ready-to-show', () => win.show());
    win.loadURL('app://noema/index.html');

    // Links to websites open in the normal browser, never inside the app.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith('app://')) {
        e.preventDefault();
        if (/^https?:/i.test(url)) shell.openExternal(url);
      }
    });

    // Exports (Word / PDF / Excel): ask where to save, defaulting to Documents.
    win.webContents.session.on('will-download', (_e, item) => {
      item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('documents'), item.getFilename()) });
      item.once('done', (_ev, state) => {
        if (state === 'completed') shell.showItemInFolder(item.getSavePath());
      });
    });

    // Keyboard: Ctrl+R reload, F11 fullscreen, Ctrl+Shift+I dev tools (for troubleshooting).
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11') win.setFullScreen(!win.isFullScreen());
      if (input.control && input.key.toLowerCase() === 'r') win.reload();
      if (input.control && input.shift && input.key.toLowerCase() === 'i') win.webContents.toggleDevTools();
    });
    win.webContents.on('render-process-gone', (_e, d) => {
      dialog.showMessageBox(win, { type: 'error', message: 'NOEMA stopped unexpectedly', detail: `Reason: ${d.reason}. Your quizzes are saved. NOEMA will reload.` }).then(() => win.reload());
    });
  });

  app.on('window-all-closed', () => app.quit());
}
