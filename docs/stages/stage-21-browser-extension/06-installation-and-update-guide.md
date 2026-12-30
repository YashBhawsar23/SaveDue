# Stage 21 — Installation, Update & Uninstall Guide

- **Extension:** SaveDue Browser Extension v1.0.0 (Manifest V3)
- **Production app:** `https://savedue.online`
- **Distribution package:** `dist/savedue-extension-v1.0.0.zip`
- **Integrity file:** `dist/savedue-extension-v1.0.0.sha256`
- **Expected SHA-256:** `6def1bdbd6958ba52f553366daf43d9d801c410ae46f93fdd19df8de89243f16`

> Note: The package is prepared locally for future GitHub Releases distribution. No public release has been published yet.

---

## 1. Verify the Package Integrity

Before extracting, confirm the ZIP matches the published SHA-256 checksum:

**Windows (PowerShell):**

```powershell
Get-FileHash -Algorithm SHA256 .\savedue-extension-v1.0.0.zip
```

**macOS / Linux:**

```bash
shasum -a 256 savedue-extension-v1.0.0.zip
```

Compare the output hash against `savedue-extension-v1.0.0.sha256`. Do not install the archive if the hashes do not match.

---

## 2. Install Manually (Load Unpacked)

1. Extract `savedue-extension-v1.0.0.zip` into a **permanent folder** you will keep (for example, `Documents\SaveDue-Extension`).
   Confirm that `manifest.json` sits directly inside that extracted folder (not nested inside an extra subfolder).
2. Open your browser's extension management page:
   - **Google Chrome:** `chrome://extensions`
   - **Microsoft Edge:** `edge://extensions`
   - **Brave:** `brave://extensions`
3. Enable **Developer mode** (toggle switch in the top-right corner on Chrome/Brave, or bottom-left/left sidebar on Edge).
4. Select **Load unpacked**.
5. Choose the extracted folder containing `manifest.json`.
6. Open the toolbar **Extensions** menu (puzzle icon) and **pin SaveDue** to the toolbar.

---

## 3. Permissions & Data Handling

The extension requests only two permissions:

| Permission     | Purpose                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------- |
| `activeTab`    | Reads the active tab's title and URL only after you click the SaveDue toolbar icon.         |
| `contextMenus` | Adds **Save current page to SaveDue** and **Save link to SaveDue** to the right-click menu. |

It does **not** request access to all websites, cookies, browsing history, clipboard contents, open tab lists, or injected content scripts. All authentication and saving happen inside SaveDue's regular first-party window at `https://savedue.online/capture`.

When passing a captured URL into `/capture#url=…`, the fragment is read into page memory and promptly removed from the address bar. While URL fragments are not sent in HTTP requests or `Referer` headers to the server, the initial navigation URL may remain temporarily in local browser history until cleared.

---

## 4. Manual Updates

Manually installed unpacked extensions do **not** update automatically from a browser store:

1. Download the newer versioned SaveDue extension ZIP and verify its SHA-256 checksum.
2. Close any open SaveDue capture popups.
3. Replace the contents of your existing permanent extension folder with the extracted files from the new ZIP.
4. Open `chrome://extensions`, `edge://extensions`, or `brave://extensions`.
5. Click the **Reload** icon on the SaveDue extension card.

---

## 5. Uninstalling

1. Open `chrome://extensions`, `edge://extensions`, or `brave://extensions`.
2. Locate **SaveDue** and click **Remove**.
3. Confirm removal, then delete the extracted extension folder from your computer.

---

## 6. Known Limitations

- Managed work or school browser profiles may disable Developer Mode or block unpacked extensions.
- Browser system pages (`chrome://`, `edge://`, `brave://`, `about:`, `file://`, etc.) and SaveDue auth/account pages cannot be captured.
- Manual unpacked installation displays a standard Chromium developer-mode extension banner in some browsers; this is normal Chromium security behaviour.
