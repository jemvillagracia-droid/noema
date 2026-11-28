# NOEMA — Quiz maker for Windows

Turn PDFs, handouts, Word files, slides or photographed pages into quizzes in seconds.
Works offline. Nothing is uploaded anywhere; your files and quizzes stay on your computer.

## Download
- **Installer:** [NOEMA-Setup-1.0.0.exe](https://github.com/jemvillagracia-droid/noema/raw/main/downloads/NOEMA-Setup-1.0.0.exe)
- **Portable (no install):** [NOEMA-Portable-1.0.0.exe](https://github.com/jemvillagracia-droid/noema/raw/main/downloads/NOEMA-Portable-1.0.0.exe)

Checksums: [downloads/SHA256SUMS.txt](downloads/SHA256SUMS.txt)

## Two versions
| File | Use it when |
|---|---|
| `NOEMA-Setup-1.0.0.exe` | Installing on your own PC. Adds Start-menu and desktop shortcuts and an uninstaller in *Settings → Apps*. Data is stored in `%APPDATA%\NOEMA`. |
| `NOEMA-Portable-1.0.0.exe` | Running without installing (USB stick, school/office PC). Just double-click. Data is stored in a **NOEMA Data** folder next to the .exe, so it travels with it. |

Windows SmartScreen may say "Windows protected your PC" because the app is not code-signed. Click **More info → Run anyway**.

## Using NOEMA
1. **Create** — drop a file. It is read automatically and selected.
2. Choose how many questions, the types (multiple choice, identification, fill in the blank, essay) and the difficulty, then **Make quiz**.
3. On the quiz page: edit ✎ / replace ↻ / delete 🗑 questions, add 5 more, **Practice** or **Take as test**, and **Print** the test paper or answer key (Word, PDF, Excel). Exports ask where to save, then open the folder.
4. Keyboard while answering: A–E or 1–5 choose · Enter check/next · ← → move. F11 = full screen.

Scanned pages and photos need internet the first time only, to download the text-recognition engine.

## Building (developers)
```
npm install
npm run app        # run the desktop app
npm run dist:win   # build release/NOEMA-Setup-x.y.z.exe and release/NOEMA-Portable-x.y.z.exe
```
Works on Windows, Linux or macOS — no Wine needed (icons are embedded in JavaScript and the installer is compiled with NSIS).

### Publishing a release
In GitHub: **Actions → Build Windows release → Run workflow**, enter a tag such as `v1.0.0`.
It builds both `.exe` files on Windows and attaches them (with SHA-256 checksums) to a new release.
Pushing a tag like `v1.0.1` does the same automatically.
