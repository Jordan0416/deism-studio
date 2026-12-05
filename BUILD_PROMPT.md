Build a working Windows desktop audio application inspired by Deism. Read CLAUDE.md first, inspect the environment, then implement and test the app. Work through completion instead of stopping at a plan.

Reference status: Deism installers have been deleted. No screenshot or verified official feature list is available yet. Do not pretend the UI is an exact reproduction. Use the working title Deism Studio for this personal project, with original code and original assets. Incorporate user-provided references when available.

Confirmed local context:
- Windows PC; Node.js and VS Code installed.
- Equalizer APO exists at C:\Program Files\EqualizerAPO.
- Deism previously wrote a separate deism.txt and included it from config.txt.
- Its observed controls used preamp, a 25 Hz high-pass filter, and a 10-band GraphicEQ at 31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000 Hz.
- All Deism files were removed and the original Equalizer APO configuration restored. Do not recreate or use the old deism.txt file.

Deliver an installable native desktop app, not just a browser mockup. Prefer Electron + TypeScript with a small renderer and narrow, validated IPC; select a practical alternative if local tooling makes it simpler. Start by checking prerequisites. Build a polished dark UI with a sidebar, dashboard, Equalizer, Presets, and Settings. Use clear labels, a responsive EQ curve, keyboard-accessible sliders with numeric values, preamp, bypass, reset, high-pass toggle, save/rename/delete presets, JSON import/export, and persistent settings. Provide Flat, Music, Voice, and Footstep Focus starting presets; describe them as adjustable starting points, not guaranteed competitive advantages. Show actual connection state and errors. Never fabricate device information, audio meters, or claims that processing is active.

Implement a real Equalizer APO adapter with a dry-run preview first. Keep its generated file in a dedicated app-owned location. Preserve unrelated config bytes and includes. Back up config before the first integration, add only one app-managed include block, update atomically, detect conflicting edits, and restore only our owned changes on disconnect. Bypass must actually bypass our DSP. Handle missing installation and permission failures clearly. Request elevation only for the narrowly scoped operation that needs it. Never run the entire renderer as administrator. Do not activate system-wide audio changes automatically during development. The user must click an explicit Connect/Apply action after seeing what will change. The uninstaller must remove only files owned by this app.

Default to flat EQ, conservative preamp, and no automatic loudness boost. Account for positive EQ gain with automatic headroom compensation and show the effective preamp. Do not claim that preamp compensation is a real limiter. Clamp and validate all numeric values and imported JSON. No microphone capture, new audio drivers, telemetry, accounts, or cloud dependency needed for the app itself.

Keep contextIsolation enabled, nodeIntegration disabled, and renderer sandbox enabled. Validate every IPC request and filesystem destination in the main process. Never execute user-supplied shell strings. Implement pure EQ/config logic separately from privileged filesystem integration. Use temporary directories and fixtures for automated tests; never mutate the real Equalizer APO config in tests.

Acceptance criteria:
1. Install dependencies, launch the app, and exercise its main flows.
2. Sliders, reset, presets, import/export, bypass, persistence, and errors work.
3. Tests cover EQ serialization, input rejection, headroom, preserving config content, repeat-connect idempotency, atomic updates, conflicts, and disconnect restoration.
4. Production build and Windows packaging succeed, or report the precise external blocker without claiming success.
5. Include README with dev/build/package commands, architecture, integration and rollback steps, known limits, and manual audio verification instructions.
6. Report exactly what was tested and where the runnable app/installer can be found.

Begin implementing now. If a Deism link or screenshots are provided, use them to refine the feature list and appearance. If references are still missing, finish the documented functional equivalent and clearly list what remains unverified.
