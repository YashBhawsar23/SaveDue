# Stage 19.1 — Installation and Device Compatibility

## Support Matrix

| Platform / Browser      | Install Mechanism                               | Automated Verification       | Real-Device Verification |
| ----------------------- | ----------------------------------------------- | ---------------------------- | ------------------------ |
| Chrome on Windows       | Native `beforeinstallprompt` + toolbar icon     | Desktop Chromium E2E passed  | **NOT VERIFIED**         |
| Edge on Windows         | Native `beforeinstallprompt` + toolbar icon     | Not run separately           | **NOT VERIFIED**         |
| Chrome on Android       | Native `beforeinstallprompt` + menu install     | Not run on physical Android  | **NOT VERIFIED**         |
| Safari on iPhone / iPad | Manual Share → Add to Home Screen instructions  | UA-spoofed UI/axe E2E passed | **NOT VERIFIED**         |
| Firefox / unsupported   | Standard website (no misleading install button) | Unit + E2E fallback passed   | **NOT VERIFIED**         |

> **Important:** Automated Chromium Playwright tests and UA spoofing do **not** verify OS-level installation, launcher icons, adaptive mask cropping, app shortcuts, or standalone launch on real Android, iOS, or Windows devices.

## Owner Manual Verification Checklist (After Production HTTPS Deploy)

1. **Chrome on Android:**
   - Open the production HTTPS URL signed out, navigate to footer/sign in → Account → **Install app**.
   - Confirm installability (`Install SaveDue` button appears), install SaveDue, verify icon & maskable adaptive shape on home screen.
   - Launch from home screen → confirm standalone window (no browser address bar).
   - Long-press app icon → verify shortcuts (`Save a link`, `My library`, `Dashboard`, `Reminders`) open the correct route and require sign-in when signed out.
   - Confirm Quick Save opens once on standalone cold launch, does not reopen on switching apps or internal navigation.
   - Enable Airplane Mode and navigate → verify branded **You're offline.** screen appears; disable Airplane Mode and tap **Try again**.
2. **Safari on iPhone / iPad:**
   - Open production HTTPS URL in Safari → sign in → **Account** → **Install app**.
   - Confirm manual instructions appear (`Tap the Share button in Safari` → `Add to Home Screen`) and **no** native install button appears.
   - Add to Home Screen, verify `apple-touch-icon.png` looks clean without black edges, launch standalone, test offline screen + recovery.
3. **Chrome / Edge on Windows:**
   - Open production HTTPS URL → verify install icon in address bar and **Install SaveDue** in footer / Account settings.
   - Install, verify standalone desktop window, taskbar icon, and right-click/jumplist shortcuts (where supported).
   - Verify accepting/dismissing the prompt updates UI honestly with zero popup nagging.
4. **Update lifecycle spot-check (post-deploy):**
   - Keep an older tab open with an unsaved draft while deploying a new build; verify the calm top update banner appears without reloading or losing the draft; close all tabs and reopen to confirm the new build activates cleanly.
