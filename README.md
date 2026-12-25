# Deism Studio

A Windows desktop equalizer front end for [Equalizer APO](https://sourceforge.net/projects/equalizerapo/), built with Electron + TypeScript. It's a personal project inspired by the earlier "Deism" app, written with original code and original artwork.

> **No references were available.** No screenshots or official feature list of Deism existed when this was built. The UI is **not** a reproduction of Deism. It's a functional equivalent of the controls that were observed: preamp, a 25 Hz high-pass filter, and a 10-band GraphicEQ at 31 / 62 / 125 / 250 / 500 / 1k / 2k / 4k / 8k / 16k Hz. The old `deism.txt` is not used or recreated.

## Download

**[Download Deism Studio for Windows](https://github.com/Jordan0416/deism-studio/releases/latest/download/Deism-Studio-Setup.exe)** (always the newest version)

1. Run `Deism-Studio-Setup.exe`. Windows SmartScreen may say "Windows protected your PC" because the app isn't code-signed: click **More info → Run anyway**.
2. Choose where to install it. It then appears in the Start menu and Windows search.
3. Enter the access key you were given. It's remembered on that PC.

After that the app is its own loader. Each time it opens it checks GitHub, and if there's a newer version it shows a progress bar, installs it and reopens, so nobody downloads a new setup again. Offline it just opens. This can be turned off in Settings → Updates; then updates download in the background and install on the next restart. All versions: [Releases](https://github.com/Jordan0416/deism-studio/releases).
## Features

- Dark UI with a sidebar and four pages: **Dashboard**, **Equalizer**, **Presets**, **Settings**.
- 10-band EQ (±20 dB, 0.5 dB slider steps, 0.1 dB typed values), preamp (−30…+20 dB, for quiet headphones), and a toggleable 2nd-order high-pass (10–250 Hz). Automatic headroom keeps boosts from clipping. Without it, the app warns whenever the peak goes above 0 dB.
- Sliders work from the keyboard (arrows, Page Up/Down, Home/End). Each slider has a number box, and double-clicking a slider zeroes it.
- The response curve redraws as you move a slider and resizes with the window.
- **Automatic headroom compensation** (on by default). The preamp is lowered by the largest positive band gain, and the *effective* preamp and peak gain are shown. This is static gain compensation, **not a limiter**, and the UI says so.
- **Bypass** really removes Deism Studio's processing: the generated file is rewritten with no filters.
- **Reset to flat**.
- **Presets:**
  - Built-in starting presets: Flat, Music, Voice and Footstep Focus. They're described as adjustable starting points, not guaranteed advantages.
  - Save, rename, update and delete your own presets.
  - JSON import/export. Imports are strictly validated and clamped.
- **Persistent settings**, saved to `%APPDATA%\Deism Studio\settings.json`.
- **Real Equalizer APO integration:**
  - A dry-run preview (diff) comes first. Nothing is written until you click **Apply to Equalizer APO**.
  - Atomic writes, conflict detection, backups, and restoration of only what the app owns.
- **Honest status.** The connection state is read from disk on every focus/re-check. There are no audio meters and no "processing active" claims the app cannot verify.
- **Playback devices with Equalizer APO** (Dashboard). Lists which endpoints Equalizer APO's Configurator registered its APO on, read from Windows' audio registry entries.
- **Processing check** (Dashboard). Runs Equalizer APO's own `Benchmark.exe` offline on a test impulse using the live configuration (read-only), then shows:
  - which config files the engine loaded, and whether Deism Studio's file was one of them
  - what the engine reported for that file
  - the measured response of the whole chain at each band
  
  Measure with Bypass on, then off: the app compares the measured change with the expected change.
- **Administrator test** (Settings). Opens the Windows permission prompt and runs the elevated helper with an empty plan, which changes nothing.
- **Built-in browser** (sidebar → Browser). Tabs, an address bar that also searches (DuckDuckGo, Google, Bing or Brave), back/forward/reload, and a start page with quick links: Equalizer APO, its docs, AutoEq, and test-tone searches. Security model below.
- **Command palette** (`Ctrl+K`). Jump to pages, apply presets, toggle bypass, connect, measure, open a tab, change accent, or type anything to search the web.
- **Drag EQ points** directly on the response curve.
- **A/B compare.** Two slots to flip between while listening.
- **Undo/redo** (`Ctrl+Z` / `Ctrl+Shift+Z`) for every curve change, including preset switches.
- **System tray** menu with Bypass, preset switching and Quit, plus optional **close to tray**.
- **Optional global hotkeys:** `Ctrl+Alt+B` toggles bypass and `Ctrl+Alt+P` goes to the next preset, even in a game. Off by default.
- **In-game overlay:** live FPS, CPU/GPU load and temperatures in a corner of the game, with `Ctrl+Alt+O` to hide it. It's a see-through window over the game, not hooked into it (see Game profiles → In-game overlay).
- **Accent themes:** Blue (default), Violet, Mint, Amber.
- **Measured overlay.** The latest Processing-check result is drawn over the curve.
- **Restrained futuristic look:**
  - custom dark title bar, frosted panels and a faint grid
  - accent glows, sliders that fill from 0 dB, monospace readouts
  - all animations respect Windows' "reduce motion" setting
- No telemetry, accounts, microphone capture or drivers. The app itself makes no network requests; only pages you open in the built-in browser load.

Defaults: flat EQ, preamp 0 dB, high-pass off, auto headroom on, never any automatic loudness boost.

## Access key

The first launch shows a lock screen. Enter a key like `DS-XXXXX-XXXXX-XXXXX-XXXXX`, and it's remembered for your Windows account (encrypted with DPAPI via Electron `safeStorage`). Settings → Access key → **Forget key on this PC** locks it again.

- **Keys are random 100-bit codes.** The repo and the app contain only their SHA-256 hashes (`keys/access-keys.json`), so publishing the code reveals no usable key.
- **New key:** `npm run keygen -- "Label"` prints a key once and adds its hash. It takes effect in the next release.
- **Revoke a key:** delete its entry and release. A remembered revoked key stops working after the update.
- **Lockout:** 5 wrong attempts lock input for 30 seconds.
- **Every app function is gated.** The main process refuses all IPC except unlock and the window buttons until a valid key is entered.
- **Dev builds:** unpackaged dev/test builds also accept `DS-TEST0-TEST0-TEST0-TEST0` so automated tests can run. Packaged builds never accept it.
- **Honest limit:** this is a client-side lock that keeps casual users out. It is not DRM, and someone who modifies the program can bypass it.

## Updates and releases (GitHub)

The installed app checks GitHub Releases on start and every 6 hours (electron-updater). It downloads new versions in the background and installs them on the next restart, or when you click **Restart to update** (Settings → Updates).

To ship an update:

```powershell
npm run release        # bumps the patch version, commits, tags vX.Y.Z and pushes
```

The tag triggers `.github/workflows/release.yml` on GitHub's Windows runners: install → typecheck → unit tests → build → `electron-builder --publish always`. Installed copies update themselves. `.github/workflows/ci.yml` typechecks and tests every push.

Notes:
- The repository must be **public**, so the app can download releases without embedding a token.
- Installers are unsigned, so SmartScreen may warn on a fresh download (see Known limits).

## System page

- **Allow Deism Studio to make changes to this PC.** A master switch, off by default. Nothing below changes Windows until it's on.
- **Recommended for gaming.** Computed only from real readings:
  - monitors below their maximum refresh rate
  - RAM below its kit rating (from the part number, since Windows only reports JEDEC)
  - Intel 13th/14th Gen microcode older than the 0x12B fix
  - Windows hardware errors (WHEA) in the last 30 days
  - GPU driver age, GPU scheduling, low disk space
  - switches not set to the recommended value

  Each item has a one-click fix where one exists.
- **PC tweaks**, in two groups, each marked Recommended or Optional:
  - **Gaming:** Game Mode, background recording (Game DVR), enhance pointer precision (mouse acceleration), high performance power plan, Sticky/Filter/Toggle Keys shortcuts (the Shift-five-times popup), fullscreen optimizations, the controller's Xbox button opening Game Bar.
  - **Windows:** show file extensions, tips/suggestions/ads (Start, lock screen, Settings), web results in Start search, background apps, transparency effects, startup delay for startup apps.

  All are per-user and need no admin rights: registry values under allow-listed HKCU keys, `powercfg /setactive`, and `SystemParametersInfo`. Tweaks that only take effect after signing out and back in (web search, startup delay) say so. The original value is saved before the first change, and **Restore originals** puts everything back.
- **Crashes & blue screens.** Reads Windows' own records for the last 90 days, read-only (a fixed PowerShell script; no admin rights):
  - System log: Kernel-Power 41 (unexpected restart, with the stop code if there was one and whether the power button was held), EventLog 6008 (when the PC was last alive), BugCheck 1001 (the blue screen's stop code), Display 4101 (graphics driver resets), WHEA-Logger hardware errors, disk/NTFS/NVMe errors, and normal shutdowns for comparison.
  - Application log: app crashes (1000) and freezes (1002) with the faulting module, and LiveKernelEvent reports.
  - Whether crash dumps and automatic restart after a blue screen are on.

  It pairs the events that belong to one crash, sorts them into blue screens, sudden restarts (no blue screen: the PC reset or lost power), power-button shutdowns, GPU resets and hardware/drive errors, and explains each stop code in plain words (about 35 codes, such as 0xD1 driver, 0x124 hardware, 0x116 graphics). Causes are ranked by how many events point at them and come with steps, using what the app knows about the PC: an Intel 13th/14th Gen CPU with microcode older than 0x12B gets the BIOS update and "Intel Default Settings" steps, memory running below its rating gets the XMP steps, and NVIDIA crash modules (`nvwgf2umx.dll`, `nvlddmkm`) are named. Buttons open Reliability Monitor, Event Viewer and Windows Memory Diagnostic (after a confirmation, since it restarts the PC).
- **NVIDIA settings (global).** The global settings from the NVIDIA Control Panel's "Manage 3D settings" (the driver's base profile): max frame rate, low latency mode, power management mode, vertical sync, G-SYNC/variable refresh for the game, DLSS preset override (Latest, K, J, E), texture filtering quality, anisotropic filtering (2×–16×), anisotropic sample optimization, negative LOD bias, FXAA, threaded optimization and preferred refresh rate. Settings that need a second driver value to take effect (the DLSS preset's on switch, anisotropic filtering's "app or driver" selector) have it written and removed together with them. Setting ids come from NVIDIA's own `NvApiDriverSettings.h`. Read and written through NVAPI's driver settings (DRS) interface, the same storage the NVIDIA Control Panel uses, so they stay after Deism Studio closes. "Driver default" removes the value. Needs "Allow changes". Low latency mode offers Off/On only: the driver on the development PC didn't recognise the setting ids found for Ultra.
  - **Easier to read:** settings are grouped (Frame rate and input lag, Performance, DLSS, Picture). Each one says what it is and, under it, what the current choice does in plain words. As soon as you change something, the row is marked Changed and a **Your changes** list shows each one as old → new, before anything is applied. The button says how many changes it will apply. The per-game Settings dialog works the same way, and its list also covers colour, CPU priority and power plan.
- **Your PC.** CPU (with microcode revision), GPUs (VRAM, driver), memory (modules, running vs. rated speed), motherboard/BIOS, displays (current vs. maximum refresh), storage, Windows build, WHEA count. Read-only.
- **Screen colour.** Brightness, contrast, gamma and warm↔cool for all monitors via the Windows gamma ramp, plus **NVIDIA digital vibrance and hue** (NVAPI) on NVIDIA GPUs. The previous ramps, vibrance and hue are captured first. Reset, and quitting the app, restore them.
- **RGB lighting.** A summary of the lighting with a button to the **Lighting** page (see below).
- **Fans.** Shows every fan with its live RPM, a status (Running, Running fast, Stopped, or "Stopped: check the fan" when it's being driven but not turning), and temperatures. Each adjustable fan has three modes: **Auto** (hands it back to the BIOS curve), **Fixed** (a 0–100% slider) and **Curve**. There are also Quiet (35%), Balanced (55%), Performance (85%) and Auto presets for all fans at once. The panel updates every 2 seconds while the System page is open.
  - **Fan curves:** in Curve mode the fan follows a temperature you pick (CPU by default; any temperature sensor LibreHardwareMonitor reports). The curve is a graph of 2–8 points from 20 °C to 100 °C: drag a point, or select it and use the arrow keys (Shift moves 5 at a time); double-click to add or remove a point, or press Delete. Silent, Balanced and Performance buttons load a starting curve. A dashed line shows the current temperature and the readout shows "Now 48°C → 39% · 780 RPM". Between points the speed is a straight line, and below the first or above the last point it stays flat.
  - **How curves run:** the app checks every 2 seconds, in the background too (not only while the page is open). A fan speeds up as soon as the temperature rises but only slows down after it has dropped 3 °C, so it doesn't keep revving up and down around a point. Curves are saved in `fans.json` with the fixed speeds; setting a fixed speed or Auto removes the fan's curve. Nothing is sent with "Allow changes to this PC" off.
  - **How:** through [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor)'s built-in web server (`http://127.0.0.1:8085`: `/data.json` to read, `/Sensor?action=Set` to write, `value=null` to hand a fan back; older versions' `action=ResetToDefault` is tried if that fails). LibreHardwareMonitor does the hardware access, so Deism Studio installs no driver of its own.
  - **Connects on its own:** nothing to click. A few seconds after Deism Studio's window first appears, if fans aren't connected and fan control isn't set up yet, it sets it up by itself, after a notice and one Windows permission prompt (LibreHardwareMonitor reads the fan chip through a kernel driver, which needs administrator rights). The setup:
    - gets LibreHardwareMonitor: the copy already on the PC if it's in its own folder; otherwise winget (`LibreHardwareMonitor.LibreHardwareMonitor`); otherwise the pinned v0.9.6 release zip from GitHub, used only if its SHA-256 matches the one in winget's manifest;
    - LibreHardwareMonitor 0.9.5 and newer use the PawnIO driver: if it's missing, installs the pinned `PawnIO_setup.exe` 2.2.0 (SHA-256 checked) with `-install -silent`;
    - closes LibreHardwareMonitor if it's running and copies it into `C:\Program Files\Deism Studio Fan Helper`, a folder only administrators can change, with a small launcher script (`launch.ps1`);
    - picks a free port (8085, or the next free one up to 8099) and remembers it;
    - registers a scheduled task, `Deism Studio - LibreHardwareMonitor`, that runs the launcher at sign-in with highest privileges, and runs it.

    From then on there are no prompts. The launcher fixes whatever is wrong each time it runs: if LibreHardwareMonitor isn't answering, it closes it, puts its settings back (web server on, `127.0.0.1:<port>` only, sign-in off, start minimised to the tray; other settings are kept), starts it, waits for it to answer, and writes `status.json`. A copy that started in the last 45 seconds gets time to finish starting first. Deism Studio checks fans every minute (also when the System page is closed) and runs the task with `schtasks /run` whenever they aren't connected: at most once a minute, then every 10 minutes after 3 runs that didn't connect. If the launcher reports it can't fix things on its own (for example, LibreHardwareMonitor was deleted) or the task is gone, Deism Studio sets up again by itself.
  - **Asking only when it must:** the automatic setup never asks before the window is on screen. If you say No to the Windows prompt, it doesn't ask again until the next start (**Set up fans** on the card still works). If the install fails (for example, no internet), it tries again after 10 minutes, at most 3 times per start.
  - **Why a helper folder:** the task runs with administrator rights, so it only runs files in a folder a normal program can't change. Running LibreHardwareMonitor straight from the winget or Downloads folder would let any program running as you replace it and get administrator rights without a prompt.
  - **Removing it:** delete the `Deism Studio - LibreHardwareMonitor` task in Task Scheduler and the `C:\Program Files\Deism Studio Fan Helper` folder. PawnIO can be removed from Settings > Apps.
  - **Gated:** changing speeds requires "Allow changes to this PC". Only IDs ending in `/control/N` are accepted, and values are clamped to 0–100.
  - **Limits:** fans on a USB hub (Lian Li UNI FAN / L-Connect, Corsair iCUE, NZXT CAM) are driven by the hub, not the motherboard, so only their own app can set them; they're listed under **Fan & RGB apps** with an Open button. Some kernel anti-cheats (such as Riot Vanguard) block hardware monitors while they run.
  - **Saved:** speeds you set are saved to `fans.json` and put back automatically when the app starts, when LibreHardwareMonitor comes back after a restart (it forgets manual speeds), and on a check every minute. **Auto** forgets the saved speed for that fan.
- **BIOS.** Reads what Windows can see about the firmware, read-only and without admin rights:
  - board, BIOS version and date, UEFI or Legacy mode
  - memory running speed vs. the kit's rating (XMP/EXPO)
  - Resizable BAR (NVIDIA cards, from `nvidia-smi`: BAR1 the size of the VRAM means on)
  - Secure Boot (registry), TPM (`tpmtool`), CPU virtualization
  - BIOS age

  Each item is marked Good, Worth changing, Optional or Unknown, with the menu path for MSI, ASUS, GIGABYTE or ASRock BIOSes (generic hints for other brands). **Restart into BIOS** runs Windows' `shutdown /r /fw /t 5` after an administrator prompt; **Advanced startup** (`shutdown /r /o`) is the fallback. Back in Windows, the card compares the new reading with the last one and lists what changed (for example "Memory now runs at 6000 MT/s (was 4800)").
  - **What it can't do:** consumer motherboards don't let Windows apps change BIOS settings, so Deism Studio never writes to the firmware. You make the change in the BIOS yourself; the card shows where.

## Lighting

Every RGB device in the PC on one page (sidebar: **Lighting**), through [OpenRGB](https://openrgb.org/), a free, open-source program that supports most RGB hardware: motherboards, RAM, graphics cards, fans and fan hubs (including Lian Li), strips, keyboards and mice.

- **Setting up, in three steps on the page:**
  1. **Install OpenRGB:** runs `winget install --id OpenRGB.OpenRGB --exact --silent` (the official MSI; Windows asks for permission once). **openrgb.org** opens the download page instead.
  2. **Start it:** starts `OpenRGB.exe --server --startminimized`, so it sits in the tray with its SDK server on (port 6742). Deism Studio then tries to connect for up to 30 seconds, because OpenRGB looks for devices before its server answers.
  3. **Connect:** for an OpenRGB you started yourself, with its SDK server on.

  Deism Studio finds OpenRGB in `Program Files\OpenRGB`, `%LOCALAPPDATA%\Programs\OpenRGB`, or where its uninstall entry points. After the first connect it reconnects by itself on every start, and every 15 seconds if OpenRGB was closed while the lighting is on. If the lighting is on and OpenRGB is installed but not running, Deism Studio starts it when it starts.
- **Effects:** Static, Breathing, Colour cycle, Rainbow wave, Temperature (cool colour at 40 °C and below, hot colour from 85 °C, following the CPU temperature from the fan helper) and Off, with speed and brightness sliders. A live preview bar shows the effect, also before anything is connected.
- **Devices:** each device has a card with a live preview of its LEDs (big devices show a sample of 48), its type, LED and zone count, and a switch. A device switched off gets its own colours back and is left alone. For Static and Breathing, a device can have its own colour, and each zone its own colour (Zones list on the card).
- **How effects run:** Deism Studio works out each LED's colour (the same code draws the preview) and sends it to OpenRGB: static colours once, animated effects about 20–25 times a second (twice a second for Temperature), and only to devices whose colours changed. Each device is switched to its custom (direct) mode once when the lighting starts, not on every frame. Effects keep running while Deism Studio is open or in the tray; if it quits, the lights keep their last colour.
- **Restore OpenRGB colours** stops the lighting and puts back the colours OpenRGB reported when Deism Studio first changed them. The switch at the top of the Effect card does the same, and turns the lighting back on.
- **Game profiles** with an RGB colour show that colour while the game runs; the lighting comes back when the game closes. Lighting changes made during the game are saved and shown afterwards.
- **Needs** "Allow Deism Studio to make changes to this PC" (the page has a button for it). Lighting is saved in `system-state.json`; an older saved single colour becomes a Static lighting.
- **Other RGB apps** (L-Connect, iCUE, Armoury Crate lighting, Mystic Light) should be closed while OpenRGB runs: two programs talking to the same hardware fight over it.

## PC check

Check someone else's PC for cheats, loaders, injectors and spoofers (sidebar: **PC check**). You make a link for them; they open it, read what the check does, download it and agree before it runs. The report comes back to your Deism Studio, encrypted so only this PC can read it.

- **For them it's one download:** the link opens a page with a **Download** button and three steps. They run the downloaded `.cmd`, agree, and Windows asks once for administrator. If they say yes, the check also reads the lists that need it; if they say no, the basic check runs anyway. The elevated run only goes ahead as the same Windows account. People who would rather not run a downloaded file can paste a one-line PowerShell command instead (under **Or paste this into PowerShell**).
- **What it lists** (it reads only and installs nothing): files in Downloads with the website each came from (site name only, from Windows' "downloaded from the internet" mark); programs and archives on the Desktop and in Documents, Temp, AppData and ProgramData; the Recycle Bin; recently opened files, and whether they've since been deleted; running programs and drivers, with their digital signatures; cheat sites and cheat searches in the browser history of Chrome, Edge, Brave, Vivaldi, Chromium, Opera, Opera GX and Firefox; and, as administrator, the lists Windows keeps of programs that ran (Prefetch and BAM, with whether each program still exists) and programs, scripts, archives and drivers deleted recently (the NTFS change journal on the system drive, newest 600). Signatures are checked only for files up to 40 MB: big installers would take minutes, and cheats are small.
- **What it doesn't send:** file contents, passwords, messages, or browser history other than the cheat sites and searches it matched (the rest of the history never leaves their PC; the consent text says so). Before anything leaves their PC, their user name, PC name, IP addresses and email addresses are replaced (`%USERPROFILE%`, `[user]`, `[pc]`, `[ip]`, `[email]`), and download sources that are IP addresses are dropped. Deism Studio strips IP addresses again when it opens a report.
- **Report:** a verdict (**Suspicious**, **Needs a look** or **Nothing found**), the flagged items with where they were seen (file, Recycle Bin, recently opened, running, driver, Prefetch/BAM, browser, deleted), then every list in full. Flagged: names of cheat features and known cheat clients, loaders, injectors, kernel driver mappers, spoofers and anti-cheat bypasses (high); Cheat Engine, debuggers, injector tools and AutoHotkey (to review); Cheat Engine's driver (high) and vulnerable drivers cheats load (`iqvw64e`, `capcom`, `gdrv`, `RTCore64`, `mhyprot` and others); unsigned drivers (to review); cheat sellers visited (high), cheat forums and cheat searches (to review); flagged names among deleted files, and programs from user folders that ran and were then deleted; the Recycle Bin emptied (to review if within a day); unsigned programs in Temp/AppData and a restart shortly before the check (worth knowing). On the development PC the check took about 13 seconds and came out **Needs a look** (one AutoHotkey script), with nothing marked suspicious.
- **DMA check** (its own section in every report, open by default): looks for DMA cheat cards, the PCIe/M.2 FPGA boards that read game memory for a second PC.
  - **What it reads:** every PCI device Windows knows, connected now or remembered from before, with its vendor, device and subsystem ids, class, driver, problem code, and install, arrival and removal dates. USB devices are left out except the ones on the DMA list, because their names can be personal. Instance ids are never sent, since USB ones hold serial numbers. It also records whether the PC offers DMA protection (IOMMU) and whether virtualization-based security is running, from Device Guard. All of this works without administrator.
  - **Flagged high:**
    - a PCI device from an FPGA maker (Xilinx/AMD `10EE`, Altera `1172`, Lattice `1204`, Microchip `1AA7`), or one whose subsystem id still names one. That second case is firmware that copies another device but kept the FPGA maker's id.
    - a device with a DMA card name (Xilinx, FPGA, pcileech, Screamer, Squirrel, LeetDMA, Captain DMA, Enigma).
    - the FTDI FT601 USB 3.0 bridge (`0403:601E`/`601F`), the data port on most DMA cards.
    - DMA programs (pcileech, MemProcFS, LeechCore, vmmdll, KMBox and others) seen in files, running programs, Prefetch/BAM, the Recycle Bin or deleted files.
  - **Flagged to review:**
    - a PCI device without a working driver from a vendor other than Intel, AMD or NVIDIA. Missing drivers on those three vendors' chipset parts are common, so they're only listed under worth knowing.
    - a PCI card removed within 48 hours before the check.
    - a WCH CH347 programmer (used to flash card firmware) connected now. If it was only connected before, it's listed under worth knowing.
  - **Limits:** a card with good custom firmware copies a real device (often a network or sound card) and software can't tell it apart. The section says so, and suggests looking at the slots or asking for a photo. On the development PC the scan took under a second, read 27 PCI devices, and came out with nothing flagged: four Intel chipset parts without a driver were listed as worth knowing.
- **DMA check page** (sidebar: **DMA check**, under PC check): the DMA check on a page of its own, for **3 hours** from the first time it's opened. After that the sidebar item goes away, and scans are refused. The start time is saved, so restarting the app doesn't reset it, and moving the clock back doesn't bring the page back. The DMA results stay in each report.
  - **Scan this PC:** runs the checker's own DMA part on this PC, read-only and without administrator. It's the same script and the same rules as a report, and it takes about a second. Nothing is sent anywhere.
  - **From PC check reports:** each report received, with **Show DMA results** to see its DMA check without opening the whole report.
- **Limits:** browser history is read as raw bytes from the history files (no SQLite library), so matches have no visit times, and a browser's newest visits can sit in a file it hasn't written yet. The deleted-files list depends on the change journal, which Windows overwrites as it fills, so on a busy PC it may cover only days.
- **Encryption:** each report is encrypted on their PC with P-256 ECDH to your public key (which is in the link), then AES-256-CBC with an HMAC-SHA256 tag. Your private key and owner secret are kept in `pccheck-keys.bin`, protected by Windows (DPAPI). The relay and GitHub only ever hold encrypted reports.

### The relay (set up once)

Links go through a small relay you own: a free Cloudflare Worker that hands out the check and saves reports to a private GitHub repository. The GitHub token is a secret in Cloudflare; it is never in Deism Studio or in the download. The **Relay** card walks through it:

1. Make a private GitHub repository (with a README, so it isn't empty).
2. Make a fine-grained GitHub token for only that repository, with **Contents: Read and write**.
3. Create a Cloudflare Worker, **Edit code**, paste **Copy relay code** and deploy.
4. Add three secrets to the Worker: `GITHUB_TOKEN`, `REPO` (`you/repository`) and `OWNER_SECRET` (**Copy owner secret**).
5. Paste the Worker's address (`https://….workers.dev`) and **Save and test**: it checks the relay answers, has its secrets, and has this PC's owner secret.

The relay only accepts check ids made with your owner secret (an HMAC tag in each id), takes at most 5 reports per check, and only answers `/reports` to your owner secret. It doesn't record IP addresses; Cloudflare itself sees connections the way any website host does. **Get new reports** downloads and decrypts new reports (the page also does this when you open it). While a check made in the last 14 days is open, Deism Studio also looks every 2 minutes and shows a Windows notification when a report arrives; clicking it opens the report. When Deism Studio has a newer check than the relay hands out, the relay badge says **Update needed**: paste **Copy relay code** into the Worker again and deploy. Deleting a report removes it from the repository too.

**Without a relay:** **Save as file** on a check makes a `.cmd` to send yourself; it saves the encrypted report to their Desktop, they send it back, and **Open report file** opens it.

## Game profiles

**Find my games** reads launcher data on disk:
- Steam: `libraryfolders.vdf` and app manifests
- Epic: manifests
- Ubisoft Connect: registry install folders
- Riot: VALORANT and League metadata

Known competitive games use their real process names; other games' executables are found by scanning the install folder.

Each profile has:
- the programs that activate it
- an EQ preset
- an RGB colour
- screen colour and vibrance
- a resolution while playing (for example stretched 1440×1080)
- a power plan
- an on/off switch

**Settings…** on each game (or clicking its picture) opens everything for that game in one dialog: the setups at the top, then tabs, each showing how many changes it holds: **Graphics**, **Colour**, **Resolution**, **CPU & power**, **FPS & stats** (see [Performance tracking](#performance-tracking)), **Sound & lighting** (EQ preset, RGB colour), **Profile** (name, programs, picture, on/off) and **In-game** (the game's own settings file). A **N changes** button next to Apply lists every change as old → new. Controls are never greyed out: if a change needs "Allow changes to this PC", Apply turns it on (the dialog says so). The trash button on the card deletes the game after a confirmation. Like the NVIDIA Control Panel's "Program Settings", it has:
- the same NVIDIA settings as the global card, each with "Use global setting (current global value)" or a value for this game. A "Set by NVIDIA" marker shows values NVIDIA's driver ships for the game.
- the NVIDIA profile in use: NVIDIA's own one when the driver knows the game (for example "Counter-strike 2"), otherwise one named "Deism Studio - <game>" is created on Apply with the profile's programs.
- **CPU priority** (Normal, Above normal, High): written as Windows' per-program `PerfOptions\CpuPriorityClass` (Image File Execution Options), so Windows applies it each time the game starts. It's under HKLM, so it asks for administrator permission.
- **Colour**, like the NVIDIA Control Panel's "Adjust desktop color settings": brightness, contrast, gamma, warm/cool, and on NVIDIA GPUs digital vibrance and hue. It's stored in the game profile and applied to every screen when the game starts; when the game closes, the colour from the System page (or Windows' normal colour) and the original vibrance and hue are put back. Moving a slider turns it on. Needs "Allow changes", like the other screen-colour settings.
- **Resolution while playing** (stretched resolution): the main screen switches to the chosen resolution when the game starts, at the highest refresh rate the screen offers there, and goes back when the game closes. The list shows only resolutions the screen offers; one it doesn't (for example 1440×1080 on some 1080p screens) needs adding as a custom resolution in NVIDIA Control Panel or AMD Software first, and the tab says so. **Stretch to fill the screen** asks the graphics driver to stretch the picture (`DM_DISPLAYFIXEDOUTPUT` = stretch); a driver that won't gets the resolution without it, and the profile's notice says to set Full-screen GPU scaling. The change is temporary (`ChangeDisplaySettingsEx` with `CDS_FULLSCREEN`): Windows' saved display settings aren't touched, so a restart always puts the screen back, and if Deism Studio closes mid-game the next start puts it back. It's applied before the game's colour, because changing the resolution resets the screen's colour. In the game, use Borderless (or Fullscreen at the same resolution). Needs "Allow changes".
- **Power plan while playing**.
- **Restore defaults** removes every value set for the game, the CPU priority, the game's colour, its resolution and its power plan.
- **Share…** shows a share code for the game (see below).

### Setups and recommended settings

The Settings dialog starts with **Setups**: ready-made settings for the game. Each says what it's for (for example "Lowest input lag"). Picking one fills in every tab; nothing changes until you press Apply.
- **Recommended for your PC**: worked out from the graphics card (rough class from its name), the screen's refresh rate and the game, with the reasons listed. For example, a fast card in a competitive game gets no frame cap; a mid-range card on a 144 Hz+ screen gets a cap a few fps under the refresh rate. Games with NVIDIA Reflex leave the driver's low latency mode alone (Reflex replaces it), and the reasons say to turn Reflex on in the game.
- **Competitive**: no V-Sync, graphics card at full speed, faster texture filtering, High CPU priority, High performance plan, and the digital vibrance common in that game (for example 80% in CS2, 70% in VALORANT and Rainbow Six Siege). The colour only applies while the game runs.
- **Smooth**: frames capped just under the refresh rate (keeps G-SYNC/FreeSync working), Above normal CPU priority.
- **Best looks**: sharpest textures, the game decides V-Sync, no CPU priority change.

Known games: Counter-Strike 2, VALORANT, Rainbow Six Siege, Fortnite, Apex Legends, Overwatch 2, Marvel Rivals, PUBG, Call of Duty, Rocket League, League of Legends and Dota 2. Other games get the same setups without game-specific values. The setups describe common practice for each game, not statistics of what players use.

When you add a new game profile, the app asks **"Use recommended settings for <game>?"** with the reasons. **Use recommended** applies them (and turns on "Allow changes" if it was off, since that answer is the consent); **Not now** leaves the profile as typed.

### Your in-game settings

For Rainbow Six Siege, Fortnite, VALORANT and Counter-Strike 2, the In-game tab reads the game's own settings file and compares it with this PC:
- display mode
- resolution against the screen's
- refresh rate against the screen's maximum
- frame rate limit against the refresh rate
- V-Sync
- NVIDIA Reflex
- motion blur and dynamic resolution (Unreal games)

Each item is marked fine, a tip, or a warning with advice. The files are only read, never written; you change these in the game. Files read:
- Rainbow Six Siege: `Documents\My Games\Rainbow Six - Siege\<account>\GameSettings.ini`
- Fortnite: `%LOCALAPPDATA%\FortniteGame\Saved\Config\WindowsClient\GameUserSettings.ini`
- VALORANT: `%LOCALAPPDATA%\VALORANT\Saved\Config\<account>\Windows\GameUserSettings.ini`
- Counter-Strike 2: `<Steam>\userdata\<account>\730\local\cfg\cs2_video.txt` (Steam's folder from the registry)

### Share codes

**Share…** in the Settings dialog makes a code like `DSG1-…-1a2b3c` from the game's settings:
- the NVIDIA values set for the game (not NVIDIA's own defaults)
- colour while playing
- CPU priority
- power plan
- a built-in EQ preset, if the profile uses one

It holds nothing else: no account, name or PC details.

There's no server: the code *is* the data, compressed, with a checksum so a mistyped or cut-off code is caught.

**Use a code…** on the Games page takes a pasted code and shows what it will change before anything happens. Apply updates the matching profile (same program, otherwise same name) or creates one. Settings the code doesn't mention go back to the driver default for that game, so the result matches the sender's.

Codes come from other people, so every field is checked:
- size limits, before and after decompression
- program names must be plain `.exe` names
- NVIDIA values must be from the allowed list
- colour within range
- CPU priority Normal, Above normal or High only

NVIDIA changes are made in the app's own process. If the driver answers "needs administrator rights", or for CPU priority, the app starts a second copy of itself through the Windows permission prompt (`--nvidia-apply <job.json>`). That copy accepts only a validated job file from a `deism-nv-*` temp folder, makes the changes, and exits.

With **Auto-switch** on, the app checks running processes every 3 seconds (`tasklist`). When a profiled game starts, the profile is applied. When it exits (or you press Stop/Restore), the previous EQ, power plan, screen colour and RGB are restored. **Test now** applies a profile manually. Screen colour, RGB and power plan only apply when "Allow changes" is on; the EQ preset always applies.

### Performance tracking

Each time a game with a profile runs, Deism Studio records a session and shows it on the Games page (**Performance**) and in the game's **FPS & stats** tab:
- **Frame rate:** average, **1% low** (the average of the slowest 1% of frames, the number that shows stutter), the highest rate over a 2-second sample, and frame time in ms. Worked out from every frame's time, not from a sampled counter.
- **Load and heat:** GPU use, clock, power and temperature from `nvidia-smi` (NVIDIA cards, no admin needed), CPU use, and CPU temperature when the fan helper is running.
- **What held it back:** Graphics card limited (GPU busy 93% or more on average), CPU limited (GPU under 80%: it waited on the CPU or the game engine), At your frame cap, or Balanced.
- **What would help:** plain tips from the numbers, for example a frame cap 3 fps under the screen's refresh rate when the game runs far above it, or a stutter warning with the usual causes when the 1% lows are under half the average.
- **Did my change help:** sessions are tagged with the settings in use (NVIDIA values, CPU priority, power plan, Gaming Boost). Once you've played at least a minute with new settings and with the ones before, the game shows "+N% average fps since your last settings change", with 1% lows before → now, weighted by play time.
- **Highest frame rate seen**, next to the screen's refresh rate.
- A chart per session (fps, GPU % and CPU % over time, with the refresh rate drawn in). Sessions under 20 seconds are dropped; the last 200 are kept in `perf-sessions.json`. Each can be deleted.

**FPS counting** uses Intel's [PresentMon](https://github.com/GameTechDev/PresentMon) 2.6.1 (MIT, signed by Intel). **Turn on FPS counting** downloads it from the official GitHub release, checks its SHA-256 (`809c3396…2845a`), and, after one Windows permission prompt, adds your account to Windows' built-in **Performance Log Users** group, which lets PresentMon read frame times through Windows' event tracing without running as administrator. It takes effect after signing out and in once. PresentMon runs only while a profiled game runs, watches only that game's process, and doesn't log input. Without it, sessions still record GPU/CPU load and temperatures.

### In-game overlay

While a game with a profile runs, a small panel in a corner of the game shows the live **FPS**, **CPU** and **GPU load** and **temperatures** (the same numbers Performance tracking records, as they come in). Temperatures turn yellow, then red, when they get high. It's set up in the **In-game overlay** card on the Games page:
- On by default; the switch turns it off.
- **Corner:** top left (default), top right, bottom left or bottom right of the screen the game is on. Only the game's own window decides that screen, so alt-tabbing to an app on another monitor doesn't move it. Over a borderless game it uses the whole screen; over a windowed game it stays clear of the taskbar. **Show preview** appears on the screen Deism Studio is on.
- **What it shows:** FPS, CPU load, GPU load, temperatures, a clock, and the song playing (from Windows' media controls).
- **Show preview** shows it for 8 seconds with sample numbers, without a game.
- <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>O</kbd> hides it for the rest of that game, and shows it again. The next game starts with it shown. The hotkey is taken only while a game is being tracked and the overlay is on (never in test mode): Ctrl+Alt is AltGr on many keyboards, so holding it all the time would stop AltGr+O from typing a letter in other apps. If another program already uses it, Deism Studio says so once.

How it works: the overlay is a separate see-through window that stays on top of the game. Clicks pass through it, it never takes focus away from the game, and it has no taskbar button. Nothing is injected into the game and the game's memory isn't read, so anti-cheat (Vanguard, BattlEye, Easy Anti-Cheat) has nothing to flag. The trade-off: it shows over games in **borderless** or **windowed** mode, but a game in **exclusive fullscreen** draws over it. The overlay is hidden while Deism Studio's own window is in front, and it goes on the screen of the window in front when the game starts.
## Audio & mixer

The Audio page uses Windows Core Audio, so it works on any PC and with any device Windows sees (USB headsets, audio interfaces, mixers, Bluetooth, HDMI/DisplayPort monitors):
- **Output / Mic.** Two dropdowns at the top pick the default devices (the same "Set as default" that Windows Sound settings uses).
- **Mixer.** One strip per working device, with the defaults first. Each strip has a fader, a mute button and a Use/Default button; double-click a fader for 100. You can filter to outputs or mics. A GoXLR shows up as its Windows channels (Game, Chat, Music, System, Sample and its mics), so each channel gets its own strip. The GoXLR's internal faders, routing, mic gain and effects stay in the GoXLR App: it has no public API, and the app says so.
- **Instant buttons.** Mute and Use react the moment you press, update the screen straight away, and sync with Windows in the background. The newest click wins; if Windows refuses a change, the strip goes back to how it was. Clicks use a fast devices-only refresh; the slower installed-programs scan runs only on Refresh, and at most once a minute otherwise.
- **Plug and play.** While the Audio page is open it re-checks devices every 3 seconds, pausing while you're dragging or clicking, so a newly plugged device appears without pressing Refresh.
- **Off & unplugged.** Devices that are turned off in Windows are listed with a **Turn on** button (the same as Enable in Sound settings). Unplugged devices are listed so you know Windows remembers them.
- **Mixer apps.** Detects GoXLR App / GoXLR Utility, Voicemeeter, Wave Link, BEACN and SteelSeries Sonar, with an Open button.
- **EQ coverage.** Output devices show whether Equalizer APO is enabled on them ("EQ active").

Windows itself remembers default devices, volume and mute after a restart. First-run setup asks for your headphones and mic and makes them the defaults. The Processing check then measures as those headphones.

## Home

The first page is a personal home screen:
- **Welcome.** It greets you by name ("Welcome, Sam") with the time of day, a clock and a one-line summary (health score, protection, junk to clean, Gaming Boost). Your name is asked once (on the lock screen, in first-run setup, or in Settings → Appearance) and stored only on this PC. Each launch shows a short "Welcome back" greeting.
- **Search.** The search box opens the built-in browser with your search engine.
- **Your game behind the greeting.** The picture of the game you're playing (or played last) sits dimmed behind the greeting. **Customize → Picture at the top** picks one game, or None. Only real key art is used (never a stretched logo); it fills the header, so its edges are trimmed.
- **Playing now.** While a game with a profile runs, a line under the greeting shows it live: "Playing Rainbow Six Siege · 148 fps · GPU 97%". Clicking it opens the Performance card on the Games page.
- **Widgets.** Your games, Performance, Temperatures, PC health, live CPU/memory, Gaming Boost, Music, Protection, Current sound, Storage, Quick links, Notes, Equalizer APO, Fans, Network, Game profile, Processing check and About.
  - **Your games:** picture tiles, the game being played (or played last) first, each with its last average fps or "Playing now". A tile opens that game's Settings.
  - **Performance:** live fps, GPU temperature and CPU load while playing; otherwise the last session (average, 1% low, play time, what held it back, "+N% since your last settings change", and a small chart). Clicking it opens the session.
  - **Temperatures:** CPU first, then GPU and the hottest other sensors from the fan helper (LibreHardwareMonitor), each with a bar that turns amber at 80 °C and red at 90 °C; refreshed every 10 seconds. While a game runs, the GPU temperature from `nvidia-smi` is used if the fan helper isn't set up.
- **Customize** lets you drag widgets to reorder (or use the arrow buttons), make any widget full width or normal (⇔), hide them, add hidden ones back, choose the picture at the top, switch to a 24-hour clock, or reset the layout (order and widths). The layout and notes are saved with your settings. Layouts saved by earlier versions are kept; the new widgets can be added from the Customize tray.

## Optimize

- **PC health score** (0–100). It is built from real readings: protection status, deep-check findings, junk size, the number of startup apps, free space and memory use. Each deduction is listed and links to where to fix it.
- **Optimize my PC.** One click re-analyzes, cleans every safe category, clears the DNS cache (`ipconfig /flushdns`), optionally turns on Gaming Boost, runs the security deep check, and then shows what it did: bytes and files deleted, free space before and after, and the large categories it left alone on purpose (shader caches, the Recycle Bin) so a small number doesn't look like nothing happened.
- **Cancel.** Both Optimize my PC and a Junk files cleanup have a Cancel button. Cleanup stops between folders (a file already being deleted finishes), the remaining steps are skipped, and the report says "Stopped" with what was done so far.
- **Junk files.** Temp files (anything from the last 24 hours is kept), browser caches, app caches (Discord, Spotify, Steam web, Teams), crash dumps and error reports. Off by default: thumbnail cache, GPU shader caches (games stutter while rebuilding them) and the Recycle Bin. Admin-only items are Windows Temp, Windows Update downloads and system error reports; those run a fixed script through the Windows administrator prompt.
  - **Safety:** only fixed locations, with the renderer sending category ids and never paths. Every path is checked to be inside its folder. Links and junctions are never followed. Browser cleanup removes cache folders only; cookies, history, logins and passwords are never touched. Files in use are skipped. After cleaning, everything is measured again, so the "freed" number is real.
- **Startup apps.** Lists Run-key and Startup-folder entries. Per-user entries can be switched off and on the same way Task Manager does it (the `StartupApproved` registry key, nothing is deleted). All-user entries open Task Manager. Needs "Allow changes to this PC".
- **Storage.** Free space per drive.
- **App updates.** **Check** lists installed apps that have a newer version, using Windows' own package manager (`winget upgrade`). **Update** or **Update all** (one at a time) runs `winget upgrade --id <id> --exact --silent`. Only ids from the last check are accepted. Some installers show their own Windows prompt. Needs winget ("App Installer" from the Microsoft Store).
- **Big files.** The 40 largest files over 100 MB in Downloads, Desktop, Documents, Videos, Pictures and Music. Links are never followed, and `node_modules` and dot-folders (like `.git`) are skipped. **Show** opens the file's folder in Explorer. **Remove** moves the file to the Recycle Bin, so you can get it back. The renderer only sends ids from the list, never paths.

## Security

- **Status tiles.** Antivirus (Microsoft Defender, or whichever antivirus is registered with Windows), firewall per network type, admin prompts (UAC level), SmartScreen, Tamper Protection, Secure Boot, newest Windows update, and the last quick/full scan. All are read as the normal user.
- **Scans.** Quick, Full and Scan-a-folder run Microsoft Defender's own scanner (`MpCmdRun.exe`), with live elapsed time and Cancel. The folder is picked in a Windows dialog; the renderer never sends paths. There is also **Update virus definitions**.
- **Offline scan.** Starts Microsoft Defender Offline (`Start-MpWDOScan`, through the Windows administrator prompt). The PC restarts and Defender scans it before Windows loads, so rootkits that hide while Windows runs can't hide. It takes about 15 minutes, and results show in Threat history. It asks first and needs "Allow changes to this PC".
- **Threat hunt** (Deism Studio's own, read-only until you act). It looks for the places malware hides, including new malware Defender has no definition for yet:
  - programs sitting directly in AppData, Temp, ProgramData or Public, where installed apps don't normally live;
  - hidden or system-flagged programs in those folders;
  - fake file types (`invoice.pdf.exe`, long runs of spaces before the real extension) and hidden right-to-left characters in names;
  - scripts in the Startup folders;
  - scheduled tasks that run encoded or downloaded PowerShell, run hidden windows, skip PowerShell's script safety setting, or start unsigned programs from user folders. Medium-level findings in Windows' own `\Microsoft\` task folder are left out, because Windows itself does that.
  - registry startup entries (`Run` and `RunOnce`, for your account and for all users) that run encoded or downloaded commands, scripts, or unsigned programs from Temp or straight from AppData (unsigned programs deeper in AppData are listed as low). When a Windows program (`rundll32`, PowerShell, `cmd`...) runs a script or DLL from a user folder, that file is what's reported, for startup entries and scheduled tasks alike;
  - "image hijacks": an Image File Execution Options `Debugger` value makes Windows start another program whenever the named one runs. Malware uses it to stop security tools; pointing `sethc.exe`, `utilman.exe`, `osk.exe` and the other sign-in screen tools at `cmd.exe` is a known way into a PC without a password, so those are high. Process Explorer / System Informer replacing Task Manager, and Visual Studio's debugger in System32, are normal and not reported, but only when that program itself is what runs: a command that merely mentions it, a look-alike file, or any sign-in screen tool is still reported;
  - the sign-in screen tools themselves (`sethc`, `utilman`, `osk`, `Magnify`, `Narrator`, `DisplaySwitch`, `AtBroker` in System32) must be signed by Microsoft; a replaced one is high. A Microsoft-signed `cmd.exe`, PowerShell, Explorer or Task Manager copied over one of them still has a valid signature, so the file's own name from its version info (`OriginalFilename`) is checked too.
  - **Where a file came from:** for files it checks, Windows' "downloaded from the internet" mark (the `Zone.Identifier` stream) gives the website, and the finding shows "downloaded from cdn.example.com". Only the host name is kept, never the full address, which can contain private tokens.
  - **What was covered:** after a hunt, counts show how many files, programs, scheduled tasks, startup entries, image hijacks and sign-in screen tools were looked at.
  - **Deism Studio shows up as safe.** Its own parts are listed under **Recognised as safe**, each with the reason, instead of as findings: the app itself (it has no paid code-signing certificate, so Windows may say "unknown publisher"), its uninstaller, the fan helper's scheduled task, LibreHardwareMonitor in the fan helper folder, and Intel PresentMon. Only those exact files count, and the fan helper task only when its command is exactly the one the fan setup registers (Windows PowerShell running `launch.ps1` in `C:\Program Files\Deism Studio Fan Helper`, a folder only administrators can change) and nothing about it is high, so malware can't hide behind a look-alike name. The deep check also leaves Deism Studio's own process and startup entry out.

  Scheduled tasks, registry startup entries, image hijacks and the sign-in screen tools are read only outside test mode.
  Signatures and file attributes come from Windows (`Get-AuthenticodeSignature`, `Get-Item -Force`). Programs with a valid publisher signature aren't flagged for their location. Each finding says why it was flagged and has **Scan with Defender** (a Defender scan of that one file), **Show** (Explorer), **Quarantine** (files), **Open Task Scheduler** (tasks) or **Startup apps** (registry startup entries), and **It's fine**. Items with no file of their own (for example a hijack pointing at `cmd.exe`) have no Scan or Show. It searches a few thousand files and takes a couple of seconds.
- **Quarantine.** Moves the file into `%APPDATA%\Deism Studio\quarantine\<id>\` and renames it `file.quarantined`, so it can't run. The list shows **Put back**, which refuses if a new file has taken its place, and **Delete** (for good, after a confirm). Files in use are refused with a clear message.
- **Deep check** (Deism Studio's own, read-only):
  - unsigned programs running from folders anyone can write to (Temp, Downloads, Desktop, Public), or from AppData;
  - startup entries that point to missing files, are unsigned, or launch hidden/encoded scripts;
  - hosts-file redirects;
  - proxy and proxy-script settings;
  - Defender, firewall, UAC, SmartScreen, SMBv1, Remote Desktop, Secure Boot and update age.

  Findings are ranked high/medium/low/info and come with one-click **Fix** buttons where one exists: firewall on, real-time protection on, SMBv1 off, Remote Desktop off, UAC back to default, SmartScreen on, update definitions, remove threats, proxy off.
- **Threat history** from Defender.
- **Protection settings.** Switches for real-time protection, firewall, SmartScreen and admin prompts (UAC "never notify"). Each change runs a fixed script through the Windows administrator prompt and is checked afterwards.
  - **Keep my choices** re-applies your choices at start if Windows changed them back. This happens silently only when admin prompts are already off; otherwise the page shows a button.
  - **Don't ask me to confirm** skips Deism Studio's own "are you sure?".
  - **Tamper Protection:** Deism Studio never works around it. While it's on, Windows blocks every app from turning real-time protection off, so the app explains how to turn Tamper Protection off in Windows Security instead.
## Network

- **Speed test.**
  - Measures download, upload, ping, jitter and ping under load (bufferbloat), with a live gauge.
  - It uses Cloudflare's public speed-test endpoints (the same ones speed.cloudflare.com uses) and runs only when you press Start. A test uses roughly 10 seconds of full-speed traffic each way.
  - Download runs over parallel streams and skips the TCP ramp-up. Ping under load is probed during the download.
  - **Score** 0–100 with a grade (A+ to F), built from download 35 %, upload 20 %, ping 20 %, jitter 10 % and bufferbloat 15 %, plus "good for" badges (online gaming, 4K streaming, HD calls, Twitch streaming, big downloads).
  - The last 20 results are kept on this PC. They include the ISP and server city, but never your IP address.
- **Ethernet & Wi-Fi check** (read-only, about 20 seconds):
  - **While it runs:** a progress bar with the elapsed time, the steps (adapters, pings, DNS) ticking off, and each ping drawn as a bar the moment it comes back, for your router and for the internet side by side. Lost pings show as red bars.
  - **Adapters:** link speed (warns at 100 Mbps, usually a bad cable or port), duplex, forced speed settings, error and discard counters, Energy-Efficient Ethernet, driver version, maker and date (an old driver is pointed out), MTU, automatic or manual IP, DNS servers (named: your router, Cloudflare, Google, Quad9, OpenDNS, AdGuard, or probably your provider), whether Windows may switch the adapter off to save power, and the adapter settings that matter for games (Interrupt Moderation, Flow Control, Jumbo Packet, Receive Side Scaling, power saving modes, roaming and preferred band, …).
  - **Wi-Fi:** signal (with bars), band, channel, Wi-Fi standard (an older one is pointed out), receive and send rate, and security type.
  - **Pings:** 20 to your router and, at the same time, 20 to Cloudflare (1.1.1.1), each with average, jitter, loss, lowest and highest. Comparing the two tells a problem in your home network (the router loses pings too) from one at your provider (only the internet does).
  - **DNS:** the median time of five name lookups through your DNS servers; slow or failing lookups are pointed out with a fix.
  - **Report:** a health score (100, minus 25 for each problem and 8 for each "could be better"), tiles for link, router, internet and DNS, the ping charts, a "Beyond your router" list, then a card per adapter with its details and checks. Whether your link, rather than your internet plan, is the bottleneck is still checked against the last speed test.
  - Public IP addresses are never read or shown. The check only reads settings; it changes nothing.
- **Game server latency.** The TCP latency test moved here from the System page.

## Connect your AI (browser control)

The browser's **AI** button lets an AI assistant drive the built-in browser over the Model Context Protocol (MCP, Streamable HTTP):
- **Tools:** `browser_navigate`, `browser_snapshot` (page text plus numbered interactive elements), `browser_click`, `browser_type`, `browser_press_key`, `browser_scroll`, `browser_back`/`forward`, `browser_screenshot`, `browser_tabs`, `browser_wait`.
- **Claude Code:** "Copy setup command" gives `claude mcp add --transport http deism-browser http://127.0.0.1:47821/mcp --header "Authorization: Bearer …"`. Other MCP apps get a JSON config.
- **Safety:**
  - Off by default.
  - Localhost only, with a random 256-bit token stored encrypted with Windows DPAPI. You can regenerate it.
  - Refuses requests that carry a browser Origin or a foreign Host header, which stops websites and DNS-rebinding attacks.
  - Stops while the app is locked.
  - Only http/https pages. No file, shell or app access, and no arbitrary JavaScript (page helpers run in an isolated world).
  - Password-field values are never returned.
- **Visibility:** an "AI is controlling the browser" bar with **Stop** and an activity log show every action.
- **Prompt injection:** pages can contain text aimed at the AI, and the panel says so.

## Start menu and Windows search

The installers create Start-menu and desktop shortcuts. A packaged copy that is run without the installer (e.g. from an unzipped folder) adds or repairs its own per-user Start-menu shortcut on launch, so typing "Deism" in Windows search finds it. The app also sets its Windows app ID so the taskbar groups it correctly.
## Music (Spotify)

A **Music** card on the Audio page and a **Music** widget on Home:
- **Now playing:** album art, title, artist and album, with a progress bar.
- **Controls:** previous, play/pause and next. Play/pause flips on screen immediately.
- **Spotify's own volume:** the same per-app slider as Windows' volume mixer.
- **Search** opens Spotify's search for your text (desktop app, or the web player if the app isn't installed). There is also an **Open Spotify** button.

How it works: Windows' media session API reads now playing and drives the transport, so it works with the Spotify desktop app without Premium or logging in to anything, and with other players that show in Windows' media overlay. Volume goes through Spotify's Core Audio session; Windows only creates that session while Spotify is playing, so the slider is greyed out while paused. Searching inside the app (results listed in Deism Studio) would need Spotify's Web API with a developer key and login, so search hands off to Spotify instead. In test mode a pretend player is used, so tests never pause or skip your music.

## Watch (live TV & streaming)

- **Live TV:** free live channels (Pluto TV, Samsung TV Plus, Plex, Xumo, The Roku Channel, Tubi, PBS, NASA+, and news channels such as ABC, NBC, CBS, Bloomberg, Sky, Al Jazeera, France 24, DW), plus your cable / live-TV login (YouTube TV, Sling, Hulu + Live TV, Fubo, DIRECTV Stream, Philo, Xfinity, Spectrum).
- **Streaming:** free (YouTube, Tubi, Pluto, Plex, Kanopy, hoopla, Twitch) and subscriptions (Netflix, Disney+, Max, Prime Video, Hulu, Peacock, Paramount+, Apple TV+, Crunchyroll).
- **Where it opens:** free services open in the built-in browser. Services that use protected video (DRM) open in your default browser, because Electron has no Widevine.
- **Where to watch** searches JustWatch to show which services legally carry a title.
- **Logos:** each service shows its own icon (see [Game pictures](#game-pictures)).
- **Safety:** the main process only opens URLs from the fixed service list.

## Guides

54 short how-tos for everyday things on a Windows 10/11 PC, in eight topics: Windows basics, speed and storage, games and graphics, sound, internet and Wi-Fi, fixing problems, safety and backups, and hardware. Examples: screenshots, running a monitor at 144 Hz, updating or cleanly reinstalling the graphics driver, XMP, fixing no sound or no internet, finding a saved Wi-Fi password, Safe Mode, `sfc`/`DISM`, resetting Windows, testing RAM. Each guide has numbered steps (Windows 11 path first, the Windows 10 path where it differs) and sometimes a tip.

- **Search** needs every word you type to appear in the guide; topic buttons narrow the list.
- **Copy** puts the guide on the clipboard as plain text (title, numbered steps, tip), ready to paste into a chat for someone else.
- Where Deism Studio can do it, a button goes straight to that part of the app (for example Junk files or Fans).
- Every guide is also in the command palette (Ctrl K).

The guides are original writing, kept in `src/shared/guides.ts`. A unit test checks that every in-app link points at a page and section that exist.

## Logitech G HUB scripts

On the Games page there are eight ready-to-paste G HUB Lua scripts, each with **Copy** and **Show script**:
- find your button numbers;
- copy/paste on the side buttons;
- auto-run toggle;
- turbo scroll;
- window switcher;
- screenshot (Win+Shift+S);
- push-to-talk lock;
- quick chat message.

Paste one in G HUB → profile → Scripting. G HUB has no API for installing scripts from other apps, so pasting is manual. The scripts only use keyboard, mouse-button and scroll functions. Aim-assist, no-recoil and rapid-fire macros are not included.

## Game pictures

Profile cards and the "Find my games" list show the game's official Steam picture in HD, looked up by Steam app id. Games from other launchers are found by name in Steam's store search, and only an exact or close name match is accepted.

- **HD and never cut off.** Game tiles have the exact shape of Steam's capsule picture (616 × 353), and the app downloads the 2× version (1232 × 706) when the game has one, or the 616 × 353 one for older games. The addresses come from Steam's store item assets (`IStoreBrowseService/GetItems`), because newer games keep them under hashed paths and some (e.g. Rainbow Six Siege) use seasonal artwork. Only Steam's own file names and HTTPS image hosts are accepted. If that fails, the header image is used (from `appdetails`, then the classic address).
- **Any other shape** (a header image, or a picture you choose yourself) is shown whole, never cropped, on a dark backdrop in the picture's own colour.
- **Test builds.** Names like "Rust - Staging Branch", "… Public Test Server", "… PTS", "… Playtest" or "… Beta" also try the main game's name, so they borrow its picture.
- **Epic Games Launcher pictures.** Games not on Steam are next looked up in the Epic Games Launcher's own catalog cache on the PC (`C:\ProgramData\Epic\EpicGamesLauncher\Data\Catalog\catcache.bin`, read-only), which holds store pictures for owned games and also for League of Legends and VALORANT. The wide key art (16:9) is downloaded from Epic's CDN at 1280 × 720. Only HTTPS addresses on Epic's image hosts are accepted.
- **Otherwise** (e.g. a game with no store picture), the app uses the game's own logo from the install, at full size (up to 256 px): the icon Windows lists for it in Apps & features, or one read out of the game's .exe (found from the install folder or the Epic Games Launcher's records). Logos smaller than 64 px are ignored. The whole logo is shown centred on a plain backdrop in its own colour.
- **Misses.** A failed lookup is remembered for 7 days (1 day for local logos) and then tried again. Pictures cached by versions before 0.1.15 are fetched again once in HD.
- A logo-only picture is shown at the top of the tile with the game's name under it. Anything else shows a title tile with the full name, or you can **Change picture…** in the game's Settings → Profile tab. Pictures are cached in the profile folder and shown as data URLs.
Other pictures, so lists don't show letter tiles:
- **Watch services and quick links** show the site's own icon. It is downloaded from the site itself, never from a third-party icon service. The app picks the largest of the web-app manifest icons, `apple-touch-icon` and sized `<link rel="icon">` entries, then tries `/apple-touch-icon.png` and `/favicon.ico`. Icons are checked by their bytes (PNG, JPEG, WebP, GIF, ICO, SVG, at most 1 MB) and cached in `icons/`. A site with nothing usable keeps its letter tile and is retried after 3 days.
- White logos with a see-through background get a dark tile, other see-through logos a light tile, and square pictures fill the tile.
- **Small icons** (under 64 px, e.g. some sites' 32 px favicons) are shown at their own size in the middle of the tile, never stretched and blurred.
- **Fan & RGB apps, mixer apps and startup apps** show the program's own icon at full size: the largest icon inside the .exe (up to 256 px), so it stays sharp at any screen scale. Windows' shell icon (`app.getFileIcon`, 32-48 px) is only a fallback. Paths come only from the app's own detection, or from a startup command that points at an existing `.exe`.
- The renderer can only ask for fixed keys (`watch:<id>`, `link:<n>`, `vendor:<id>`, `mixer:<id>`, `cmd:<startup command>`); URLs come from the app's own lists.
- Test mode never downloads anything.
## Notifications

The bell in the title bar collects what needs attention, newest and most serious first:
- **Crashes:** a blue screen, sudden restart, freeze, GPU reset or hardware error in the last 14 days ("See why" opens the crash card).
- **Security:** high-severity findings from the deep check and the threat hunt.
- **To do:** BIOS items worth changing, gaming recommendations, app updates, a new Deism Studio version.
- **App errors:** unexpected errors from the app itself (including errors on screen), grouped with a count, so bugs don't vanish silently.

It checks 30 seconds after unlock and then every 30 minutes, or on **Check now**. Opening the list marks it read; read and dismissed items are remembered (`alerts.json`). A new serious item shows a toast with **View** once; while the app is in the background, crash and threat alerts also show a Windows notification (Settings → System → "Windows notifications for problems", on by default). Clicking it opens the list.

## Gaming Boost

One switch (Dashboard and System page).

Windows settings:
- Game Mode on
- background recording off
- mouse acceleration off
- Sticky Keys and Filter Keys shortcuts off
- Store apps not running in the background
- High performance power plan

NVIDIA: the global **Power management mode** is set to Prefer maximum performance, so the card doesn't clock down between frames. The previous value is remembered (`boost-state.json`) and put back when Boost turns off. This is done without a permission prompt. If the driver needs administrator rights for it, the Boost card says so, and you can set it once under NVIDIA settings.

While a game runs (any enabled game profile or known game):
- **The game gets High CPU priority.**
- **Background apps drop to Below normal:**
  - browsers: Chrome, Edge, Firefox, Brave, Opera
  - sync clients: OneDrive, Dropbox, Google Drive, Creative Cloud
  - launcher web helpers: Steam, Epic, EA, Battle.net, GOG
  - updaters, Teams, Slack, Windows Search and Phone Link
- Discord, Spotify and audio apps are left alone, so voice and music don't stutter.
- Only processes at Normal are lowered. Never realtime, never other users' or protected processes.
- When the game closes, or Boost turns off or the app quits, each process gets its old priority back, unless something else changed it meanwhile.
- The Boost card shows live what it is doing: the game, which apps were slowed, and the NVIDIA state.

Turning Boost on also turns on "Allow changes". The original values are saved first, and switching Boost off puts each one back. Boost is re-checked on every start, so if a Windows update resets something it's re-applied.

These priority changes are for the running processes only. They are separate from the per-game **CPU priority** in a game's Settings, which Windows applies itself each time the game starts.

## Settings that stay

- **Screen colour and vibrance** chosen on the System page are saved and re-applied on every start. Reset forgets them.
- **Lighting** reconnects to OpenRGB automatically and shows your effect again once you've connected (and starts OpenRGB if it's installed but not running).
- **Game profiles** still apply temporarily and return to *your saved* colour/RGB when the game closes, not to neutral.
- **Quick switches** you set (Game Mode, Game DVR, mouse acceleration, power plan) are remembered and re-applied on start if a Windows update put them back. Restore originals stops that.
- **Fan speeds** are saved and re-applied (see Fans above).
- **EQ, presets, Boost and every setting** persist in `%APPDATA%\Deism Studio`. Every file is written to a temp file and then renamed, so a crash or power cut can't leave a half-written settings file.
- The Settings page shows **Saved** after each change. If a change ever can't be saved, the switch flips back and it says **Not saved**, so nothing looks applied that isn't.

## Installers

- `release\Deism-Studio-Setup-<version>.exe`: full offline installer (~117 MB). The user chooses the install folder; a `deism-studio` sub-folder is created unless the path already contains that name, so uninstalling only removes that folder.
- `release\nsis-web\Deism-Studio-Web-Setup-<version>.exe`: small web installer (~0.7 MB). The user chooses a folder, then it downloads Deism Studio. Release builds download from your GitHub release (built by the Release workflow once `publish:` is set). `npm run package:web-local` builds one that downloads from `http://127.0.0.1:8977/` for testing.

## Look

- **Intro ("Signal").** A hairline draws out and bends into an EQ curve with a playhead, resolves into the logo mark, and the wordmark wipes in. Skip with a click or any key, or turn it off (Settings → Appearance).
- **Backgrounds.** Still (a plain dark background, the default since 0.1.14), Grain, or the animated Topographic contours, Dot matrix and Ridgelines (24 fps cap, paused when hidden). People on an older default (Grain or Topographic) are moved to Still once; anyone can pick another in Settings.
- **No glow.** Selected and active states use solid fills and thin rings; nothing has a coloured blurred shadow, text shadow, drop-shadow filter or radial-gradient blob. The layout audit checks every page for these and fails if one comes back.
- **Finish.** Styled like pro gaming hardware software, in an original design: neutral charcoal, solid panels, squarer corners (8 px cards, 6 px controls), one calm accent colour, and game tiles led by their picture. No blur, gradients, glows, sheens or spinning borders. Labels, numbers and tags use the normal UI font in sentence case (numbers keep even widths); monospace is kept only for code, file paths, the address bar and share codes.
- **Graphics panel.** The **Your changes** list is pinned to the bottom of the panel next to Apply, on a solid background, so settings no longer show through it while scrolling.
- **Security shield.** A static mark per state (check, exclamation, cross). It stays neutral and says "Checking your protection…" until the deep check is back, instead of saying "You're protected" and then switching to a warning.
- **Motion.** Follows Windows' "Show animations" setting, and Settings → Reduce motion freezes everything.

## Sidebar

Pages are grouped under small labels: **Home**; **Sound** (Equalizer, Presets, Audio); **PC** (Optimize, Security, PC check, DMA check for its 3 hours, System, Lighting, Network); **Play** (Games, Watch, Browser); then **Settings**. The arrow next to a page opens a list of its sections. A group stays open only if you pin it, so the sidebar stays short.

## Window

The window is frameless and transparent, with rounded corners drawn by the app. It has its own minimize/maximize/close buttons; double-click the title bar to maximize. Corners go square while maximized.

## Requirements

- Windows 10/11 x64
- Node.js 20+ (built with Node 24.15 / npm 11.12)
- Equalizer APO installed and enabled for your playback device. Only needed for live integration; the app runs without it and reports "Not installed".

## Commands

```powershell
npm install            # install dependencies (downloads Electron)
npm run dev            # build bundles and launch the app
npm start              # launch the last build
npm run typecheck      # TypeScript, no emit
npm test               # unit + integration tests (Vitest)
npm run test:e2e       # build, then drive the real Electron app with Playwright
npm run build          # typecheck + production bundles in dist/
npm run package        # build + Windows NSIS installer in release/
npm run package:dir    # build + unpacked app only (release/win-unpacked)
npm run icons          # regenerate build/icon.png + build/icon.ico (original artwork, generated in code)
```

To run the e2e suite against the **packaged** app instead of the dev build:

```powershell
$env:DEISM_E2E_EXE = "release\win-unpacked\Deism Studio.exe"; npx playwright test
```

### "It won't open" (fixed)

VS Code and other Electron-based hosts export `ELECTRON_RUN_AS_NODE=1` to processes they start. Electron apps that inherit it run as plain Node, exit with code 0 and never show a window. Fixes:
- The packaged exe has the `runAsNode` Electron fuse turned off (`electron-builder.yml`), so it ignores that variable. Verified by launching it with the variable set.
- `npm run dev` / `npm start` go through `scripts/run-electron.mjs`, which removes the variable before starting Electron.

### Outputs

| What | Where |
| --- | --- |
| Installer | `release\Deism-Studio-Setup-0.1.0.exe` |
| Runnable unpacked app | `release\win-unpacked\Deism Studio.exe` |
| Screenshots from the last e2e run | `e2e\.artifacts\*.png` |

The installer is **unsigned**, so Windows SmartScreen will warn on first run.

## Architecture

```
┌──────────── Renderer (sandboxed, contextIsolation, no Node) ────────────┐
│ src/renderer/  index.html · styles.css · app.ts (plain TS, no framework) │
│ strict CSP; all dynamic text via textContent                             │
└───────────────┬──────────────────────────────────────────────────────────┘
                │ window.deism.*  (src/preload/preload.ts: one method per channel)
                ▼
┌──────────── Main process (normal user, never elevated) ─────────────────┐
│ ipc.ts        sender check + validators (src/shared/ipc.ts) on every call│
│               import/export paths come only from native dialogs          │
│ controller.ts state rules, live apply, presets, snapshots (no Electron)  │
│ store.ts      settings.json: validated load, atomic save                 │
│ apo/adapter.ts   status / preview / connect / apply / disconnect         │
│ apo/fsops.ts     atomic write, hash checks, 3-path allow-list executor   │
│ apo/locate.ts    registry (reg.exe, fixed args) → default path           │
│ apo/elevate.ts   stage plan → UAC → resources/elevated-helper.ps1        │
│ apo/devices.ts · apo/measure.ts   device list + Benchmark processing check│
│ browser.ts    sandboxed WebContentsView tabs (separate session)          │
└──────────────────────────────────────────────────────────────────────────┘
       pure logic, shared by all layers and fully unit-tested:
       src/shared/eq.ts (model, clamp/validate, headroom, APO serializer, curve math)
       src/shared/config-block.ts (byte-exact block insert/remove, conflicts, diff)
       src/shared/presets.ts (built-ins, name sanitizing, JSON import/export)
```

### Built-in browser security

Each tab is a `WebContentsView` managed by `src/main/browser.ts`:
- **Isolation.** A separate persistent session (`persist:deism-browser`), so cookies and cache never mix with the app. Pages run with `sandbox`, `contextIsolation` and no Node. There's no preload, so pages have no access to `window.deism` or the app's IPC (the e2e test checks this).
- **URLs.** Only `http:`/`https:` load, including redirects and frame navigations. `file:`, `javascript:`, `data:` and similar are refused, both in the address bar and in pages. Popups open as tabs, and `<webview>` is blocked.
- **Permissions.** All requests (camera, microphone, location, notifications, USB, MIDI) are denied, except fullscreen and copying to the clipboard.
- **Clearing data.** Settings → Browser → Clear browsing data removes cookies, storage and cache.
- **Shortcuts in pages.** `Ctrl+K`/`T`/`L` pressed inside a page are passed back to the app.

The renderer only reports where the page area is and asks the main process to navigate; addresses are re-validated in main. Native views hide whenever a dialog or the palette is open, so they never cover them.

Security settings:
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`. The e2e test asserts these at runtime.
- All permission requests are denied.
- Navigation, new windows and `<webview>` are blocked.
- DevTools are disabled in packaged builds.
- No shell strings are ever built from user input. External commands (`reg.exe`, `whoami.exe`, `powershell.exe`) run through `execFile` with fixed argument lists.

## Equalizer APO integration

### What the app owns

| Resource | Purpose |
| --- | --- |
| `<APO config>\DeismStudio\` | Dedicated folder created by the app |
| `<APO config>\DeismStudio\deism-studio.txt` | Generated filters (Preamp, optional `Filter: ON HP Fc N Hz`, `GraphicEQ:`) |
| Three lines appended to `<APO config>\config.txt` | The only change to config.txt |
| `%APPDATA%\Deism Studio\backups\` | config.txt backups, plus copies of externally edited generated files |
| `%APPDATA%\Deism Studio\integration.json` | Records what the app changed (per config folder) |

`<APO config>` is read from `HKLM\SOFTWARE\EqualizerAPO\ConfigPath`, falling back to `C:\Program Files\EqualizerAPO\config`. The generated file sits inside the APO config folder so the Equalizer APO service (running inside audiodg) can read it; a profile folder such as `%APPDATA%` usually isn't readable by that service.

The block appended to config.txt:

```
# >>> Deism Studio managed block - do not edit between these markers >>>
Include: DeismStudio\deism-studio.txt
# <<< Deism Studio managed block <<<
```

### Flows

- **Connect…** (Dashboard): a dry run computes the exact config.txt diff and the generated file content, and shows both along with existing includes, backup location and warnings (old `deism.txt` includes, `Device:`/`Channel:`/`Stage:` scoping). It writes nothing.
- **Apply to Equalizer APO**:
  1. The app re-reads both files and refuses with "preview stale" if either changed since the preview.
  2. It backs up config.txt.
  3. It writes the generated file, then the include block (so APO never includes a missing file).
  4. Each write goes to a temp file in the same folder, is fsync'd, renamed over the target, and verified by hash.
  5. The block is appended with the file's own line-ending style. All other bytes are untouched (BOM, encodings and missing trailing newline included).
- **Repeat connect** is idempotent: the existing block is detected, config.txt is not rewritten, and no new backup is made.
- **Live apply** (setting, on by default) only rewrites `deism-studio.txt` while connected. config.txt changes only on Connect/Disconnect. Turn it off to use **Apply now**.
- **Conflict detection.** Nothing is overwritten silently. The app detects:
  - a tampered, duplicated or partial block (it refuses to touch it; you fix it by hand)
  - an externally edited or missing generated file (reported as "Needs attention" with an explicit **Overwrite** button)
  - a foreign file at the generated path
  - files that changed between preview and apply
- **Disconnect…**: also previewed first. It removes only the marked block (plus the newline it added, if the block is still at the end of the file), deletes `deism-studio.txt`, and removes the `DeismStudio` folder only if it's empty. Edits you made elsewhere in config.txt are kept.
- **Errors**: missing installation, missing config.txt, UTF-16/binary config.txt (refused), locked files and permission denials are reported in plain language.

### Elevation (only if Windows denies the write)

The app and renderer always run as the normal user. If a write fails with a permission error, the app offers **Retry with administrator permission** for that one operation:

1. The exact bytes to write are staged in `%APPDATA%\Deism Studio\elevation-staging\`, together with a plan that lists the SHA-256 of each staged file.
2. The bundled `resources/elevated-helper.ps1` runs through UAC. The main process first checks the helper's hash against one baked in at build time, and passes the plan's hash on the elevated command line.
3. The helper reads `ConfigPath` from the registry itself. It can only touch `config.txt`, `DeismStudio\` and `DeismStudio\deism-studio.txt` under that folder, and it re-verifies every hash before writing atomically.
4. On connect, it also grants your account Modify on the `DeismStudio` folder only, so later live updates need no elevation. Disconnect needs elevation again because it edits config.txt.

On the development PC, `BUILTIN\Users` already has full control of the APO config folder, so no elevation was needed there.

## Rollback

1. **In the app:** Dashboard → **Disconnect…** → review → **Disconnect**.
2. **By hand** (app unavailable): open config.txt in Equalizer APO's Editor or Notepad, delete the three lines from `# >>> Deism Studio managed block` through `# <<< Deism Studio managed block <<<`, then delete the `DeismStudio` folder next to config.txt.
3. **Exact original:** copy the oldest `config-*.txt` from `%APPDATA%\Deism Studio\backups\` over config.txt. File names include a timestamp and a hash prefix.

## Uninstalling

- The NSIS installer is per-user (`%LOCALAPPDATA%\Programs\deism-studio`) and needs no admin rights.
- The uninstaller first runs `"Deism Studio.exe" --uninstall-cleanup`. That command removes the app's include block and generated file only if they're intact, skips anything tampered, never deletes other files, and logs to `%APPDATA%\Deism Studio\uninstall-cleanup.log`. It is skipped during in-place updates.
- Then the uninstaller removes the app's own install folder and shortcuts.
- `%APPDATA%\Deism Studio` (presets, settings and config.txt backups) is **kept**. Delete it yourself if you don't want it.
- If config.txt needs admin rights on your PC, the cleanup may fail because the uninstaller doesn't elevate. Disconnect in the app before uninstalling, or use the manual rollback above.

## Manual audio verification

Automated tests can't hear anything. To confirm the change is audible on your PC:

1. In **Equalizer APO's Configurator**, make sure your playback device is ticked. Reboot if it asks.
2. Play steady, familiar audio (music with bass, or pink noise) at a moderate volume.
3. In Deism Studio, open the **Dashboard** → **Connect…** → read the diff → **Apply to Equalizer APO**. The badge should read *Connected*.
4. Open **Equalizer APO's Editor** (`C:\Program Files\EqualizerAPO\Editor.exe`). config.txt should show the Deism Studio block and include. The Editor's analysis panel shows the combined response of the whole chain, including the stock `Preamp: -6 dB` and `example.txt` lines, which apply *before* our block.
5. **Obvious A/B test:** on the Equalizer page, set 31 Hz and 62 Hz to −12 dB and enable the high-pass at 250 Hz. Bass should drop clearly within a second or two. Toggle **Bypass** on and off: the bass should return and disappear again.
6. **Headroom check:** boost 4 kHz by +6 dB. The effective preamp should show −6.0 dB, and the overall level shouldn't jump louder.
7. **Reset to flat**, then **Disconnect…** and confirm config.txt in the Editor is back to its original text.

If nothing changes audibly while the badge says *Connected*:
- Check **Playback devices with Equalizer APO** on the Dashboard. If the device you listen through isn't ticked there, enable it in Equalizer APO's Configurator and restart.
- Make sure Windows is actually playing through that device. The app can't tell which endpoint is in use.
- Run the **Processing check** (Bypass on, measure; Bypass off, measure). If it says the change matches, the configuration is being processed correctly, and any problem is in the device routing.

## Environment variables (testing only)

| Variable | Effect |
| --- | --- |
| `DEISM_STUDIO_APO_CONFIG_DIR` | Redirects all integration to this folder instead of the real APO install. A visible "Test mode" banner is shown, and elevation is never offered. |
| `DEISM_STUDIO_USER_DATA` | Uses this folder (absolute path) as the profile instead of `%APPDATA%\Deism Studio`. |
| `DEISM_STUDIO_CLEAN_ROOT` | Test mode only: cleanup runs inside this folder (a fixture). In test mode without it, cleanup is simulated (counted, nothing deleted). Security changes and scans are always simulated in test mode. |
| `DEISM_STUDIO_SPEED_URL` | Test mode only: speed tests use this local fake server (`http://127.0.0.1:port`). Without it, speed tests are off in test mode, so tests never touch the internet. |
| `DEISM_STUDIO_AI_PORT` | Test mode only: port for the AI bridge (default 47822 in test mode, 47821 normally). |
| `DEISM_STUDIO_FORCE_TITLE` | Test mode only: show the "press any key" start screen (normally skipped in test mode). |
| `DEISM_STUDIO_LHM_PORT` | Test mode only: reads and writes fans through a fake LibreHardwareMonitor server on this port. In test mode without this variable, fan speed changes are never sent. **Set up fans** is always simulated in test mode (no winget, downloads, scheduled task or permission prompt). |
| `DEISM_STUDIO_OPENRGB_PORT` | Test mode only: connects to a fake OpenRGB SDK server on this port. In test mode without it, nothing answers, so tests never change the PC's real lights. Installing and starting OpenRGB are always simulated in test mode. |
| `DEISM_STUDIO_PC_REPORT` | Test mode only: the file **Open report file** opens (no dialog). In test mode the PC check only talks to a relay on `127.0.0.1`, **Save as file** writes to `exports` in the data folder, and links to GitHub/Cloudflare aren't opened. |
| `DEISM_STUDIO_LHM_AUTOSETUP` | Test mode only: `1` turns on automatic fan setup (simulated). Off by default in test mode so tests can check the first-time card; always on in normal use. |
| `DEISM_STUDIO_HUNT_ROOT` | Test mode only: the threat hunt searches this fixture folder (sub-folders `Temp`, `Roaming`, `Local`, `ProgramData`, `Public`, `Downloads`, `Startup`) and skips scheduled tasks. In test mode without it, the hunt searches nothing. |
| `DEISM_STUDIO_FILES_ROOT` | Test mode only: Big files looks only in this folder, and Remove deletes the fixture file instead of using the real Recycle Bin. App updates are always simulated in test mode (winget is never run). |
| `DEISM_STUDIO_GAMECFG_ROOT` | Test mode only: game settings files are read from this folder (sub-folders `Documents`, `LocalAppData`, `Steam`). In test mode without it, none are read. |
| `DEISM_STUDIO_FAKE_GAME` | Test mode only: a program name (for example `RainbowSix.exe`) added to Gaming Boost's made-up process list. In test mode, Boost never reads or changes real process priorities. Performance tracking uses simulated frame times and GPU readings in test mode (PresentMon and `nvidia-smi` are never run), and keeps sessions of 5 seconds or more. |
| `DEISM_STUDIO_E2E_OVERLAY` | Test mode only: `1` lets the in-game overlay window be made, for `e2e/overlay.spec.ts`. Off by default, so other tests see only the main window. |
| `DEISM_STUDIO_REAL_ART` | Test mode only: `1` lets game pictures and site icons download as in normal use (read-only), for the picture check in `e2e/pictures.spec.ts` (run with `DEISM_E2E_REAL_ART=1`). Off by default, so tests never touch the internet. |

Automated tests always set both, so they never touch the real Equalizer APO config or your real profile.

## Verification log

What was run on the development PC (Windows 10 Pro 19045, Node 24.15, Electron 45.6.1):

| Check | Result |
| --- | --- |
| `npm run typecheck` | passes |
| `npm test`: 512 Vitest tests in 32 files | all pass |
| In-game overlay (unit, fake window) | numbers rounded, temperatures warn/hot, only the chosen items, a missing GPU or FPS counting off handled, clock 12/24 h, song text kept to one plain line; each corner and a screen to the left; settings default, validated and cleaned on load; the window is made only for a game, hidden over Deism Studio itself, when switched off or locked; the hotkey hides it for one game with a note, the next game shows it; the preview ends by itself; only changes are sent; it re-claims the top every 3 s; music is read only when shown |
| In-game overlay e2e (simulated game) | card defaults; Show preview opened a visible, always-on-top window that can't take focus, with sample numbers, then it closed by itself; with the game running it showed the game's live FPS and load; another corner moved the window; ticking Clock and unticking CPU load changed the rows; switching it off hid it; closing the game hid it |
| PC check browser and deleted files (unit, real script on a fixture folder) | a fake Chrome History file with a cheat seller, a cheat forum, a cheat search and ordinary sites (a video, a "cheatsheet" page) sent only the three cheat matches; a sample change-journal CSV gave the deleted program and archive and skipped a created file and a deleted `.txt`; findings: cheat seller high, search to review, deleted cheat loader high, Recycle Bin emptied, BAM program since deleted; older reports without these lists still open; the relay reports its check's fingerprint and Deism Studio shows **Update needed** when it differs (line endings ignored). Not yet run as administrator on a real PC, so `fsutil`'s live output is checked only against the sample |
| Resolution while playing (unit, dry-run screen) | the main screen switched when the game started, at the highest refresh rate offered for that resolution (240 Hz, not 144), and back when it closed; the resolution changed before the colour and was put back before it; the saved System-page colour was re-applied after the change; a resolution the screen doesn't offer was skipped with a note about custom resolutions while the rest of the profile applied; skipped when changes aren't allowed; a driver that won't stretch gave the black-bars note; a refused mode was put back and reported; after a simulated crash mid-game the next start put the screen back once, even with changes off; mode list one entry per resolution, largest first; saved values checked, older profiles get it switched off |
| Resolution while playing e2e | the Resolution tab listed the PC's modes, picking one switched it on and counted one change, Apply saved it with the profile (simulated) and the card showed it; reopening kept it; switching it off removed the chip |
| Display modes (read-only, development PC) | the main screen offered 20 resolutions including 1440×1080 at 240 Hz; Windows' test-only check (`CDS_TEST`, nothing changed) accepted 1440×1080 and 1280×960 with the stretch request and 1920×1080 without it. Not yet applied for real on this PC |
| Foreground window lookup (read-only, development PC) | `GetForegroundWindow` + `GetWindowRect` returned the front window (1920 × 1080 at 0,0) |
| Bug-fix pass (unit) | PC check: several first requests at once make one owner key and keep every check; a key file that can't be opened is set aside, never written over. Performance: an fps held at the screen's refresh rate with the GPU under 80% reads as capped, not CPU-limited. Fans: one curve update at a time, and Auto chosen during an update wins. Lighting: devices OpenRGB finds late are picked up, edits keep custom mode, colours go back to the right device after a reorder, two connects at once make one client. Threat hunt: a Microsoft-signed `cmd.exe` renamed to `sethc.exe` is caught by its version-info name (the real tools' names, such as Narrator's `SR.exe`, are not flagged); the Process Explorer / VS debugger exceptions no longer match a mere mention; a DLL or script run from AppData through `rundll32` or PowerShell is reported; the fan helper task is trusted only with its exact command. Connection check: ping times read in French, Russian (also as streamed bytes) and Spanish; failed DNS lookups warn; it can't run during a speed test |
| Second review pass (unit) | Overlay: borderless games use the whole screen, windowed ones the work area; only the game's own program moves it. CPU rules: 13th/14th Gen desktop i5/i7/i9 on the affected die match, laptops and the i5-13400 don't; "Distance to TjMax" isn't read as a temperature. LibreHardwareMonitor set to °F is converted. A preset name can't add lines to the EQ file (characters above U+00FF), and curly quotes become plain ones. Only near-neutral calibration ramps are put back on Reset. Settings that can't be read are never written over. Gaming Boost off puts back only its own switches, and not one the user changed since. Security and PC check: bare startup commands are looked up on PATH and checked for scripts first, status 107 is a failed block, Proxy off also removes the setup script, Run values named PS… are listed, every short form of -EncodedCommand is caught, `\Users\<name>` paths without a drive letter are scrubbed from PC-check reports, new reports past the first 200 still sync, the relay refuses oversized uploads before reading them, and keys typed without "DS" that start with DS are accepted | version-info names: `sethc.exe`, `utilman2.exe`, `osk.exe`, `ScreenMagnifier.exe`, `SR.exe`, `DisplaySwitch`, `ATBroker.exe`; none flagged |
| `npm run test:e2e` (test mode, fixtures) | 30 passed, 1 skipped (the opt-in picture check); layout audit (including the new overlay card): no problems |
| Performance tracking (unit) | 1% low is the average of the slowest 1% of frames; bottleneck rules; tips (frame cap 3 fps under the refresh rate, stutter, heat); "did my change help" weighted by play time and only with 60 s+ sessions on both sides; `nvidia-smi` and PresentMon 1.x/2.x output parsed; a tracker with fake frames recorded a 250 fps, GPU-limited session and kept it on disk |
| Performance tracking e2e (simulated frames and GPU) | the Games page showed the live game with its fps; after the game closed, a session tile opened a dialog with stats, a chart and tips; the game's FPS & stats tab showed the last session; Home showed "Playing Rainbow Six Siege · N fps", the game tile marked Playing now and the live Performance widget |
| Home e2e | empty Your games state, Temperatures from the fake fan helper (CPU 48 °C, Cool), a widget made full width and back (saved in settings), the picture picker |
| Epic pictures and HD art, real data (read-only, `DEISM_E2E_REAL_ART=1`) | every picture on every page fit its box, sharp and uncropped, at 1300 and 1000 px wide; all 11 games on the development PC got HD art, with Fortnite, League of Legends and VALORANT from the Epic Games Launcher's catalog |
| PresentMon 2.6.1 download (read-only check on the development PC) | SHA-256 `809c3396…2845a` matched and the file is signed by Intel Corporation; `nvidia-smi` returned GPU load, temperature, clock and power without admin rights. FPS counting was not turned on here (it changes the Performance Log Users group) |
| HD game pictures on the development PC (read-only: real Steam, installed games, shown in the test-mode app with a pre-filled cache) | 9 of 10 profiles got a picture: 7 Steam capsules (5 at 1232 × 706 including Rainbow Six Siege's seasonal artwork, Raft and Wallpaper Engine at 616 × 353), Fortnite and VALORANT their own 256 px logos shown whole; every tile 340 × 195 at 1300 px wide with nothing cropped; League of Legends isn't installed, so it shows an LL letter tile |
| Game pictures (unit, fake Steam server and fixtures) | hashed `appdetails` header used and other hosts refused; a test build borrowed the main game's picture; local logo used only after Steam found nothing; old miss markers retried; uninstall entries parsed; DisplayIcon, install-folder and Epic manifest searches; icons read from a synthetic .exe and from the real `C:\Windows\explorer.exe` (read-only); broken files return nothing |
| Game pictures on the development PC (read-only, real Steam + installed games) | 9 of 10 profiles got a picture: 7 Steam headers (including ROB RUN via the new hashed address and Rust - Staging Branch borrowing Rust's), VALORANT and Fortnite their own 256 px logos; League of Legends isn't installed here, so it keeps a letter tile |
| Optimize analyze, read-only on the development PC | 458 ms: user temp 0.1 MB (the temp folder holds 353 MB, nearly all of it under 24 hours old, so it's kept), browser caches 10.9 MB, app caches 2.1 MB, shader caches 1.8 GB (not cleaned by Optimize my PC), update cache 110 MB, 11 startup items. Cleaning works; this PC simply has little safe junk, and the report now says where the rest of the space is. Nothing was deleted |
| Optimize Cancel (unit, temp fixture) | a cleanup cancelled while running stopped early, reported `cancelled`, and left the rest of the fixture files in place; a second cleanup at the same time is refused |
| Fan setup (unit + e2e, dry-run backend) | settings file built and merged (web server on, sign-in off, other keys kept); setup script quotes paths, runs only files in the Program Files helper folder elevated, tries winget before the pinned download, checks SHA-256, installs PawnIO only for 0.9.5+ when missing, picks a free port; launcher restarts LibreHardwareMonitor only when it isn't answering; both scripts parse in Windows PowerShell with 0 errors; automatic setup waits for the window, stops after "No", retries a failed download at most 3 times, sets up again when the launcher reports it can't fix things; the chosen port is remembered and followed; e2e: started with automatic setup on, fans were set up with no click; the one-click button still works |
| Site and program icons | icon links, web app manifests and fallbacks parsed and ranked (unit); file type checked from the bytes, misses remembered for 3 days, no fetching in test mode. Against the real sites (read-only), 38 of the 40 Watch and quick-link sites gave a logo; the other two show the name's first letter |
| Graphics changes list e2e (test mode) | changing two global NVIDIA settings listed "Your changes (2)" and marked the rows before Apply, and the button read "Apply 2 changes"; the per-game panel listed its changes as they were made |
| Guides (unit + e2e) | 54 guides, unique ids, every in-app link points at a real section; search ("wifi password" → one guide), topic filter, Copy put the numbered plain text with the tip on the clipboard, Open Audio went to the Audio page, and the palette opened a guide |
| Game settings files, read-only on the development PC | Rainbow Six Siege: 1920×1080, 165 Hz, borderless (tip), unlimited fps, V-Sync off, Reflex On + Boost. Fortnite: borderless (tip), 120 fps cap below the 165 Hz screen (warning), Reflex On (tip), dynamic resolution on (tip). VALORANT and CS2 files aren't on this PC (CS2 checked against a fixture in Valve's format). Nothing was written |
| Process priority, read-only on the development PC | 293 processes listed; this process and Explorer read as Normal through `GetPriorityClass`. Nothing was set |
| Setups / share codes / Boost (unit) | recommendations for an RTX 4080 and RTX 3060 at 165 Hz; codes round-trip and survive chat line breaks; tampered, foreign, oversized, newer-version, bad-program, bad-value and compression-bomb codes refused; Boost raised the game, lowered only Normal background apps (not Discord, not itself), restored them on exit, left alone a process the user changed, and set and put back the NVIDIA power mode across a restart |
| Setups e2e (test mode) | adding a game asked about recommended settings and applied them; the Graphics panel listed 4 setups and the fixture R6 file (Reflex off flagged); picking Best looks filled the panel and applied only on Apply; a share code made from one profile recreated it after deleting it; a mistyped code was refused; Boost showed the fake game at High priority with OneDrive and Chrome slowed and Discord untouched, and turning it off put the NVIDIA power mode back |
| NVIDIA hue, read-only on the development PC | `NvAPI_GetHUEInfo` answered for both displays (hue 0°, default 0°); `NvAPI_SetHUEAngle` is present. Nothing was set |
| Per-game colour (unit, dry-run backend) | vibrance and hue applied when the game started and the originals put back when it closed; profiles saved before hue existed leave the hue unchanged |
| Crash analyzer, read-only on the development PC | 1.1 s: 19 sudden restarts and 0 blue screens in 90 days against 41 normal shutdowns. Ranked causes: CPU instability (Intel 13th/14th Gen), then the power supply |
| NVIDIA settings, read-only on the development PC (RTX 4080) | 741 ms: Base Profile read (preferred refresh rate set); NVIDIA's own Counter-Strike 2 and Rainbow Six Siege profiles found by program name |
| NVIDIA writes in an unsaved driver session on the development PC | all seven settings set and read back, "use global" removed a value, a profile was created for an unknown program, and a global change applied. The session was then closed without saving, and a fresh session confirmed nothing had been stored |
| Crash / NVIDIA / notifications / tweaks e2e (test mode) | crash card explained the sample records (1 blue screen 0xD1, 2 sudden restarts, CPU first with the BIOS step); bell listed the crash alert and "See why" opened the System page; global NVIDIA card and the per-game Graphics panel saved to the in-memory driver and read back, Restore defaults cleared them; an error thrown on screen appeared in the list |
| Threat hunt, read-only on the development PC | 1.5 s: 3,672 files and 85 scheduled tasks looked at, 2 findings, both medium: the "Spicetify Auto Apply" task (PowerShell with a hidden window and the script safety setting skipped) and `SpotifyWindowHelper.vbs` in the Startup folder. Both are Spotify add-ons the owner installed. Nothing was moved |
| App updates, read-only on the development PC | `winget upgrade` output parsed: 23 apps with updates (names, ids, versions); nothing was updated |
| Threat hunt, new checks (read-only on the development PC) | 3 s: 3,769 files, 116 programs, 87 scheduled tasks, 9 registry startup entries, 0 image hijacks, 7 sign-in screen tools (all signed by Microsoft). Same 2 findings as before; Deism Studio's fan helper task and the app were listed under Recognised as safe |
| Threat hunt, new checks (unit) | encoded/hidden startup commands high, unsigned programs from Temp or straight in AppData medium, deeper ones low, signed and Program Files entries not reported; image hijacks (sign-in screen tools high, Process Explorer for Task Manager ignored); replaced accessibility tools; only host names kept as the download source; the fan helper task trusted only with its script in the admin-only folder (look-alike folders and AppData scripts still reported); a swapped PresentMon file not trusted |
| Threat hunt e2e (fixture folder) | found the hidden `hid.exe` and `invoice.pdf.exe` (high), a Startup `.vbs` and an unsigned `svchost.exe` in Roaming (medium); a normal app folder wasn't flagged; Scan with Defender (simulated) started; Quarantine moved the file out and Put back restored it; It's fine removed a row |
| Offline scan e2e | refused with a clear message while "Allow changes" was off; with it on, asked first, then simulated |
| App updates / Big files e2e (test mode) | simulated winget list updated with Update all; two large fixture files listed largest first; Remove deleted the fixture file |
| BIOS reading, read-only on the development PC (MSI MAG Z790 Tomahawk) | read in under 1 s: UEFI, Secure Boot on, TPM 2.0, virtualization on, Resizable BAR on (RTX 4080, BAR1 16 GB), BIOS H.I0 from March 2026; memory flagged at 4800 MT/s against a 6000 MT/s kit (XMP off) |
| Settings persistence e2e | switches, accent, background and search engine changed in the UI were all still set after closing and reopening the app |
| Fan / switch persistence (unit, fake LibreHardwareMonitor and dry-run backend) | saved speed written to disk and re-applied after a simulated LibreHardwareMonitor restart and after a new app run; nothing sent with "Allow changes" off; Auto forgets; switches reset by a "Windows update" re-applied on start; Restore originals stops it |
| BIOS e2e (test mode) | card shows the XMP item with the MSI path; Restart into BIOS dialog lists it; the restart was simulated |
| Layout audit e2e (every page at 1300×880 and the minimum 1000×660) | no clipped text, nothing sticking out of its card, no overlapping controls, sidebar never cut off |
| Music, read-only on the development PC | found Spotify, read title/artist/album and album art (PNG); no play/pause/skip was sent |
| Game pictures against real Steam (read-only) | Rainbow Six Siege by app id and by name, Counter-Strike 2 by name; VALORANT correctly not matched |
| Music / Logitech / Watch e2e (test mode) | pretend player next/play/pause, script shown and copied, both Watch tabs listed |
| Speed test against a local fake server (unit + e2e) | download/upload/ping/jitter/loaded ping measured, progress events, cancel, score and grade shown, history saved, IP never stored |
| Ethernet check, read-only on the development PC | 1 Gbps full duplex, no link errors, router 1 ms with 0 % loss |
| AI bridge (unit + e2e) | wrong/missing token 401, browser Origin 403, foreign Host 403, locked 423, MCP initialize/tools/list/tools/call; in the e2e an MCP client opened a local page, typed "Claude" into a field, clicked a button, read back "Hi Claude", took a screenshot, was refused a `file:` URL, and Stop shut the server |
| "Press any key" start screen e2e | waits on the new logo until a key is pressed, then shows the lock screen |
| Security status and deep check, read-only on the development PC | Defender on, Tamper Protection on, firewall on, UAC default, 0 threats; deep check reviewed 60 programs and 14 startup entries |
| Junk measurement, read-only on the development PC | about 28 GB found (16 GB temp, 8 GB shader caches, 2.4 GB browser caches); admin-only folders that can't be listed show as unknown, not 0 |
| Home / Optimize / Security e2e (test mode) | name shown in the welcome; widgets hidden and added; cleanup deleted the fixture junk while keeping a fresh temp file and the browser's Login Data; firewall switch and its Fix were simulated, and the real firewall state was identical before and after |
| Ethernet & Wi-Fi check (unit) | per-ping lines read in English and German, unreachable counted as lost; a series summed (average, loss, jitter, lowest, highest); DNS servers named; power saving, a 2018 driver, MTU 1300, DNS servers and adapter settings reported, score 92 for one warning; loss only after the router blamed on the provider, loss at home blamed on the home network, high internet ping and jitter, slow and failed DNS; a real 3-ping run to 127.0.0.1 reported each reply as it came (read-only) |
| Ethernet & Wi-Fi check (e2e, real adapters on the development PC, read-only; test mode never pings the internet) | live view with progress bar and steps; router pings drawn as they came back (only the router chart, since the internet isn't pinged in test mode); then a health score, four tiles (internet and DNS "skipped in test mode"), the ping chart, and the adapter card with driver details. On this PC: Intel I225-V at 1 Gbps full duplex, router 1 ms with 0% loss over 20 pings, driver from 2021 pointed out, health 92 |
| Lighting (unit, in-memory OpenRGB) | Static/device/zone colours and brightness, a device switched off left alone, breathing levels, colour cycle and wave hues, Temperature at 30/62.5/95 °C; settings checked (bad effect, colours, keys and speeds fixed or dropped); zones, serial and location read from a controller blob (with a zone matrix skipped); engine: static written once, custom mode once per device, unchanged devices skipped, stops when OpenRGB goes; service: nothing sent on connect alone, lighting shown and kept after a restart, a switched-off device gets its colours back, Restore, game colour replaces the lighting and the lighting comes back after, nothing without "Allow changes", an old single colour becomes Static, simulated install + start + connect |
| Lighting page (e2e, fake OpenRGB SDK server with a 3-zone fan hub and RAM) | install and start simulated, connected with 2 devices / 34 LEDs, nothing sent on connect; Static sent (94, 225, 255) to all 34 LEDs, 50% brightness (47, 113, 128), RAM own colour, second fan zone green on LEDs 8–15 only, the device preview matched; Rainbow wave sent more than 10 frames a second with different colours along the hub (about 20–23 measured); RAM switched off got (10, 20, 30) back and got no more frames while the hub did; custom mode under 40 times in total; Restore put (10, 20, 30) back and stopped the frames; System page summary and its button |
| Fan curves (unit + e2e, fake LibreHardwareMonitor) | curve checks (rising temperatures, 2–8 points, temperature sensors only), interpolation and flat ends, 3 °C hysteresis; the controller sets 39% at 48 °C on Balanced and 80% at 75 °C, keeps the curve after a restart, and a fixed speed or Auto replaces it; in the app: Curve mode sent 39%, the Performance button 59%, five arrow-key presses on the 50 °C point 63%, Auto handed the fan back |
| PC check (unit) | a report encrypted by Node opens only with the right key, a changed byte is refused; check ids only valid with the owner secret; reports checked (bad ones dropped, IP addresses stripped); cheat file, Cheat Engine, deleted spoofer, recently opened aimbot config, Cheat Engine driver, unsigned driver and kdmapper in Prefetch flagged, a normal PC clean; relay (real code on a local HTTP server with a fake GitHub): consent page and `.cmd` only for real check links, reports saved, the 6th refused, owner-only listing/reading, bad paths refused; owner service: wrong owner secret reported, link → report → sync → view → delete (also from the repository); **the real PowerShell checker** on a sample folder: Node opens its report, user folder/email/IP taken out, the download site read, the loader and injector flagged; **the downloaded `.cmd`** run with "Y" typed sent its report through the relay; without "Y" nothing was checked or written |
| PC check page (e2e, real relay code + fake GitHub on this PC) | a check saved as a file without a relay; relay code copied; wrong owner secret shown as "Not working", then "Connected" after the secret was copied over; the link copied and its consent page served; a report sent to it showed up after **Get new reports** as Suspicious with the loader (and its download site), deleted spoofer, Cheat Engine in Prefetch and a vulnerable driver; a report file opened as "Nothing found"; deleting removed it from the fake repository |
| DMA check (unit, e2e, and the hardware scan on the development PC) | FPGA vendor and kept FPGA subsystem ids, FT601 and CH347 USB parts, driverless non-chipset devices, a card removed 2 h before the check and DMA program names are flagged at the right level; an ordinary PC and old reports without hardware data come out clean or "Not checked"; the checker's USB filter and that no instance ids are sent are checked in the script. In the app the section shows "DMA signs found" with both findings and the device table. The real scan on this PC (read-only, run on its own, nothing sent) took 0.8 s, listed 27 PCI devices and DMA protection Supported, and the analysis gave Nothing found with four Intel chipset parts under worth knowing. Not tested against a real DMA card. |
| DMA check page (unit, e2e, and a real scan on the development PC) | the 3 hours start at the first opening and not before; opening it again doesn't add time; a restart keeps the start; after 3 hours, or with the clock moved back, it reports over and scans are refused; the scan script is the checker's DMA part only (no prompt, no upload). In the app: the sidebar item, "3 h left", a scan of a test hardware list showing "DMA signs found" with the Xilinx board and no DMA protection, and a report's DMA results opened from the page. The page disappearing after 3 hours is covered by unit tests only, not watched in the app. The real scan through Windows PowerShell 5.1 (encoded script) took about 1 s and read 27 PCI devices; this run caught and fixed a PowerShell 5.1 error on an empty notes list. |
| PC check on the development PC (read-only, report kept in a temporary folder, then deleted) | took about 13 s (80 s before signatures were limited to files up to 40 MB); the report had no user name, PC name, IP or email address in it; 461 files, 102 programs, 165 drivers (all signed), Prefetch/BAM noted as needing administrator; verdict Needs a look (one AutoHotkey script) |
| Fans against a fake LibreHardwareMonitor server (unit + e2e) | readings parsed (comma and dot locales, older trees without `Type`), fans paired with their controls, slider/preset/Auto sent the right requests, non-control IDs refused without a request |
| Audio page e2e (test mode: real device list, simulated changes) | mute flips on screen within 250 ms of the click; mic filter; a turned-off device can be turned on (simulated) |
| `npm run test:e2e`: 25 Playwright tests (including the layout audit, now with the Guides page and a no-glow check on every page) driving the real Electron app against a temp fixture and a local HTTP test server (no internet) | all pass (dev build, 0.1.14 look) |
| Test isolation from this PC's fans | with the real fan helper running on the development PC, test mode used to read its port and the two fan tests saw real fans; test mode now contacts no LibreHardwareMonitor unless a fake one is given (unit test checks no request is made) |
| Game auto-switch e2e: a renamed copy of `node.exe` started as `DeismFakeGame.exe` | profile applied (EQ → Voice) within seconds; restored to Flat after the process exited |
| System page in test mode | real read-only scan; toggling a switch was simulated and the real registry value was unchanged |
| Native bindings, read-only | displays and max refresh, gamma ramp, mouse setting and NVIDIA vibrance all read correctly |
| Real screen capture of the browser with a local page loaded | page renders in the right place under the address bar; hidden while the palette is open |
| Same e2e suite against `release\win-unpacked\Deism Studio.exe` | all pass |
| `npm run package` | produced `release\Deism-Studio-Setup-0.1.0.exe` with fuses applied; asar contains only `dist/` and `package.json` |
| Packaged exe launched with `ELECTRON_RUN_AS_NODE=1` set | opens its window (before the fuse it exited with code 0 and no window) |
| Installer round trip in `.install-test\` (inside the project), with fixture overrides | silent install OK; shortcuts and HKCU uninstall entry created; installed app connected a fixture; silent uninstall ran the hook, which restored the fixture config.txt byte-for-byte and removed only the `DeismStudio` folder; install folder, shortcuts and uninstall entry removed; profile and backups kept |
| Read-only run against the **real** install (temp profile, no override): Connect preview (cancelled) and Processing check | found via registry; correct diff; device list matched the registry; Benchmark measured the stock chain (−6 dB plus `example.txt` bass lift); correctly reported Deism Studio's file as not loaded; every file in the real config folder unchanged |
| Real `Benchmark.exe` integration test (read-only) | passes; live config.txt hash unchanged |
| Core Audio on the real PC | lists every device with volume/mute/default; re-applying the same values (no-op writes) succeeded |
| Web installer round trip in `.install-test\` (local server standing in for GitHub) | downloaded the app package, installed into the chosen folder, launched, uninstalled with nothing left behind |

The unit and integration tests cover:
- EQ serialization: exact text, determinism, newline-injection resistance
- rejection of malformed input and clamping of out-of-range numbers
- headroom math
- byte-exact preservation and restoration (CRLF/LF/mixed, BOM, non-UTF-8 bytes, missing trailing newline, empty file)
- repeat-connect idempotency
- atomic updates, including a simulated rename failure that leaves the old file intact and no temp files
- conflicts: tampered, duplicated or partial blocks; external edits; stale previews; foreign files
- disconnect restoration, including keeping your other edits and your files in our folder
- missing install / missing config / UTF-16 config
- simulated permission denial with no changes
- the exact plan handed to the elevated executor
- plan executor allow-list and path-traversal rejection
- store recovery from corrupt or invalid data
- IPC validators
- import/export validation
- the real PowerShell helper in non-elevated test mode: writes, hash conflicts, swapped plan or staged files rejected, allow-list, unknown operations

The feature e2e test covers:
- **Browser:** start page, navigation, the page's sandbox/no-Node/separate-session flags, microphone request denied, popups becoming tabs, `file:` navigation blocked, `javascript:` refused, back/forward, closing tabs.
- **Palette:** command palette applying a preset.
- **Editing:** undo/redo (including an edit still waiting to be saved), A/B slots, dragging a curve point.
- **Settings:** accent and search engine persisting across a restart, global hotkeys registered only while enabled, close-to-tray hiding the window.

The main e2e tests cover:
- renderer security flags
- keyboard slider input and typed-value clamping
- reset, presets, bypass
- save, rename, duplicate-name error, delete
- export, import, and an invalid import showing an error
- preview with nothing written, then connect
- live apply and bypass changing the generated file
- external-edit conflict and overwrite
- disconnect restoring the original bytes
- persistence across a restart
- the not-installed state
- the uninstaller's `--uninstall-cleanup` command

### Not verified / known limits

- **In-game overlay over a real game:** tested over a simulated game in test mode, not yet over a real game on this PC. It can't show over exclusive-fullscreen games (see In-game overlay); some games also take the topmost spot for themselves, which the overlay re-claims every 3 seconds.

- **Appearance vs. Deism:** web searches found no public screenshots, docs or listings for a Deism audio app, so it can't be compared. The UI is original. Send screenshots to refine it.
- **Audible effect:**
  - What's verified: Benchmark proves Equalizer APO's engine loads and applies the configuration it would load for real playback.
  - What's not: nobody has listened yet, and Deism Studio's file has not been measured *loaded* on this PC, because connecting the real config requires your click (CLAUDE.md). After you Connect, run the Processing check with Bypass on, then off.
- **UAC elevation path:** the empty-plan administrator test and the real connect-with-elevation path need someone to answer the Windows permission prompt, so they haven't been run. This PC doesn't need elevation anyway. The helper is tested in non-elevated test mode, including the empty plan.
- **Device in use:** the app can show which endpoints have Equalizer APO registered, but not which one Windows is currently playing through, and not whether a pending Configurator change has taken effect without a restart.
- **Scoping:** if config.txt ends with a `Device:`, `Channel:` or `Stage:` selection, our appended block inherits it. The preview warns about this.
- **Encoding:** UTF-16 config.txt files are refused rather than edited.
- **Curve drawing:** the response curve models GraphicEQ as log-frequency interpolation and draws the high-pass at 48 kHz. It's a close visual guide, not a measurement.
- **Race window:** hash checks happen immediately before each atomic rename. A program writing in that tiny window could still race us.
- **Threat model:** UAC is not a security boundary against malware already running as you. The hash checks raise the bar but can't make it one.
- **System changes not exercised live:** automated tests use a dry-run backend, so the switches, screen colour, vibrance and power plan were never applied to the development PC. Their Windows APIs were verified read-only, and the logic with the dry-run backend.
- **Logitech scripts** use Logitech's documented G-series Lua functions and pass a syntax-balance check, but weren't run inside G HUB here.
- **Spotify volume** only works while Spotify is playing, because that's when Windows creates its audio session.
- **Not tried against real services:** the speed test (only the local fake server; Cloudflare's endpoints weren't called from tests). The AI bridge was used by a scripted MCP client, not by Claude Code itself. The Start-menu self-registration only runs in packaged builds and wasn't run here, to avoid changing the real Start menu.
- **Protected video:** the built-in browser has no Widevine DRM, so services like Netflix won't play inside it.
- **Security changes and scans not run live:** the protection switches, fixes, admin cleanup and Defender scans were run only in test mode (simulated). Their fixed scripts are unit-tested, and status reading was verified on the real PC. Real cleanup was verified only inside a temp fixture folder.
- **Threat hunt is a second opinion, not an antivirus.** It flags *where* and *how* a file hides, not what the file does. Expect some false alarms (unsigned tools and mod launchers look like malware hiding), and it can miss malware that is signed or sits in a normal app folder. Use **Scan with Defender** or the Offline scan for a verdict. It was run on the real PC read-only; Quarantine, Put back and Delete were only run on fixture files.
- **Offline scan and app updates not run live:** the offline scan restarts the PC, and updating apps changes them, so both ran simulated only. The winget list was read on the real PC.
- **Windows update age** comes from `Get-HotFix`, which doesn't list every kind of update, so "overdue" can be a false alarm.
- **Fan control** is verified against a fake LibreHardwareMonitor server built from its web API, not a real install: LibreHardwareMonitor isn't installed on the development PC, and its fans are on a Lian Li hub. Whether a given motherboard chip accepts software fan control depends on LibreHardwareMonitor's support for it.
- **Fan setup not run live:** the install (winget, the pinned downloads, PawnIO), the copy into Program Files, the launcher and the scheduled task were only run with the dry-run backend, because they install software and a driver and need the permission prompt. Both generated PowerShell scripts were checked by Windows PowerShell's parser (parsed, never run). The setting names come from LibreHardwareMonitor's source on GitHub (master, `LibreHardwareMonitor.Windows.Forms`), and the download hashes, PawnIO's silent switch and the 0.9.5 switch to PawnIO from winget's manifests and the GitHub release notes, not from a real install. Starting the task with `schtasks /run` without a prompt is how Windows handles tasks you own, but it wasn't run here. "No matter what" has real limits: fans on a USB hub (Lian Li, Corsair, NZXT) can't be reached through LibreHardwareMonitor, kernel anti-cheats like Vanguard can block it while a game runs, Windows still needs one Yes the first time, and a motherboard chip LibreHardwareMonitor doesn't support shows no fans.
- **NVIDIA settings not saved live:** writes were verified on the real driver only in a session that was closed without saving. Saving (`NvAPI_DRS_SaveSettings`), whether this driver needs administrator rights for it (the app falls back to the permission prompt), and CPU priority writes were not run on the development PC. Only DWORD settings are shown; values set by other tools that aren't in the list show as "Custom".
- **Crash causes are a best guess:** Windows records *that* the PC restarted, not why, when there's no blue screen. The ranking uses the patterns above and what the app knows about the CPU, memory and GPU; it can't see a failing power supply or overheating directly. Blue-screen drivers are only named from the stop code; reading the minidump (WinDbg) is left to the user.
- **The new Windows tweaks** (accessibility shortcuts, fullscreen optimizations, Game Bar button, file extensions, tips and ads, web search, background apps, transparency, startup delay) were tested with the dry-run backend only, like the original switches.
- **Restart into BIOS** was only simulated (test mode), because a real run restarts the PC. The menu paths are written from each brand's current BIOS layout and can differ slightly between BIOS versions.
- **Turning audio devices on/off** uses Windows' undocumented `IPolicyConfig` interface (the same one Sound settings and common tools use). It was exercised in test mode only, never on the real devices.
- **OpenRGB and the Lighting page** are verified against a fake SDK server built from the protocol (version 0) and an in-memory fake, not a real OpenRGB install or real RGB hardware: none is on the development PC, and OpenRGB wasn't installed there (installing and starting it are simulated in tests). Which devices OpenRGB finds, and whether they accept direct mode, depends on OpenRGB's support for them. Effects use OpenRGB's direct mode; OpenRGB's own hardware effects (and plugins) aren't used.
- **PC check relay** was tested with the real relay code on a local server and a fake GitHub API, not deployed to Cloudflare or against real GitHub during development (that needs your Cloudflare and GitHub accounts). The checker is a `.cmd` running PowerShell, so Windows SmartScreen or an antivirus may warn before it runs. Name-based flags can miss renamed cheats and can flag harmless files with matching names; the report lists everything so you can judge. Prefetch and BAM need the check to be run as administrator.
- **Gamma ramps:** Windows rejects extreme ramps (the app reports which monitor refused), and some games in exclusive fullscreen reset them.
- **Hue** was never set on the real screens during development (only read); setting it was tested with the dry-run backend.
- **Gaming Boost not run live:** process priorities and the NVIDIA power setting were only changed in memory (unit tests and test mode). Reading priorities was verified on the real PC. Windows lets a normal user lower their own processes and raise them to High, but some games' anti-cheat (for example Vanguard or BattlEye) can refuse the priority change. Boost then just leaves that game alone.
- **Game setups are common practice, not statistics:** the app has no server and doesn't collect what players use. Graphics card tiers are worked out from the card's name, so new or unusual names count as "unknown" and get the general advice.
- **In-game settings:** the setting names and value meanings come from how players document each game's files. Rainbow Six Siege and Fortnite were checked against real files on the development PC. VALORANT and CS2 were checked only against fixtures written in their formats. A game update can rename settings, and those settings then just don't show.
- **Vibrance and hue:** use NVAPI functions that NVIDIA doesn't document publicly (the same ones community tools use). A future driver could change them.
- **Auto-update** checks the GitHub releases of `Jordan0416/deism-studio` (set in `electron-builder.yml`). v0.1.0 is published by the release workflow; the update download and install from one release to the next hasn't been watched end to end yet.
- **Browser limits:** it is a lightweight Chromium shell, not a full browser. There are no extensions, password manager, bookmarks sync or download manager (downloads use Windows' save dialog), and no favicons in tabs, because the app's own CSP blocks remote images (the Watch and quick-link icons are downloaded by the main process instead). Some sites may still detect a non-standard browser.
- **Tray menu:** its items (Bypass, presets, Quit) have no automated test. Close-to-tray and hotkey registration do.
- **Unsigned build:**
  - SmartScreen only checks files carrying the "downloaded from the internet" mark (Zone.Identifier). The locally built installer has none, so it runs on this PC without a warning; a copy downloaded through a browser or chat app will warn.
  - Removing the warning everywhere requires signing with a code-signing certificate from a public CA. That costs money and needs identity verification. Once you have one, set `win.certificateFile` / `CSC_LINK` for electron-builder.
  - A self-signed certificate only helps on PCs where you install it as trusted.

## Project layout

```
src/shared/    pure logic (eq, config-block, presets, ipc validators, types)
src/main/      Electron main: main.ts, ipc.ts, controller.ts, store.ts, errors.ts, apo/*
src/preload/   contextBridge API (overlay-preload.ts: the overlay can only receive updates)
src/renderer/  UI (overlay.html/.ts/.css: the in-game overlay page)
src/relay/     PC check relay (Cloudflare Worker; built to dist/relay-worker.js)
resources/     elevated-helper.ps1 (shipped as an extra resource), DeismPCCheck.ps1 (the PC checker, built into the relay and the app)
build/         icon.png / icon.ico (generated), installer.nsh (uninstall hook)
scripts/       build.mjs (esbuild), make-icons.mjs, run-electron.mjs
test/          Vitest unit/integration tests (temp dirs, in-code fixtures)
e2e/           Playwright Electron tests
```
