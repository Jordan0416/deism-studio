/**
 * Guides: short, plain-English how-tos for common things people do on a
 * Windows PC. Each one can be copied as plain text and sent to someone.
 * Steps name the Windows 11 path first and the Windows 10 path where it differs.
 */
export interface Guide {
  id: string;
  title: string;
  cat: GuideCategory;
  /** Extra words people might search for. */
  keys: string;
  steps: string[];
  tip?: string;
  /** Where this can be done in Deism Studio instead. */
  app?: { label: string; nav: string; section?: string };
}

export const GUIDE_CATEGORIES = ['Windows basics', 'Speed & storage', 'Games & graphics', 'Sound', 'Internet & Wi-Fi', 'Fix problems', 'Safety & backups', 'Hardware'] as const;
export type GuideCategory = (typeof GUIDE_CATEGORIES)[number];

export const GUIDES: readonly Guide[] = [
  // ------------------------------------------------------------ Windows basics
  {
    id: 'screenshot',
    title: 'Take a screenshot',
    cat: 'Windows basics',
    keys: 'snip print screen capture picture',
    steps: [
      'Press Windows + Shift + S. The screen dims.',
      'Drag a box around what you want (or pick window or full screen at the top).',
      'It is copied: paste it anywhere with Ctrl + V. Click the pop-up in the corner to mark it up or save it.',
      'For the whole screen saved straight to a file, press Windows + Print Screen. It goes to Pictures > Screenshots.',
    ],
  },
  {
    id: 'record-screen',
    title: 'Record your screen or a game clip',
    cat: 'Windows basics',
    keys: 'video capture clip game bar record',
    steps: [
      'Open the game or app you want to record.',
      'Press Windows + Alt + R to start recording. Press it again to stop.',
      'Recordings are saved in Videos > Captures.',
      'Press Windows + G to open Game Bar for more options (microphone, the last 30 seconds, settings).',
    ],
    tip: 'Game Bar records one app at a time, not the desktop. On Windows 11 the Snipping Tool also has a Record button for any part of the screen.',
  },
  {
    id: 'specs',
    title: "Find your PC's specs",
    cat: 'Windows basics',
    keys: 'cpu gpu ram graphics card processor memory what pc do i have',
    steps: [
      'Open Settings (Windows + I) > System > About. It shows the processor, RAM and Windows version.',
      'For the graphics card: press Ctrl + Shift + Esc to open Task Manager > Performance, then click GPU.',
      'For everything at once: press Windows + R, type dxdiag and press Enter.',
    ],
    app: { label: 'See it in System', nav: 'system', section: 'sys-overview' },
  },
  {
    id: 'shortcuts',
    title: 'Keyboard shortcuts worth knowing',
    cat: 'Windows basics',
    keys: 'hotkeys keys fast',
    steps: [
      'Windows + E: File Explorer.  Windows + I: Settings.  Windows + L: lock the PC.',
      'Windows + D: show the desktop.  Alt + Tab: switch apps.',
      'Windows + V: clipboard history.  Windows + . (full stop): emoji.',
      'Windows + Left / Right: snap a window to half the screen.',
      'Ctrl + Shift + Esc: Task Manager.  Windows + X: the power-user menu.',
    ],
  },
  {
    id: 'clipboard',
    title: 'Turn on clipboard history',
    cat: 'Windows basics',
    keys: 'copy paste history win v',
    steps: ['Press Windows + V.', 'Click Turn on.', 'From now on, Windows + V shows the last things you copied. Click one to paste it, or pin ones you use often.'],
  },
  {
    id: 'desktops',
    title: 'Snap windows and use more than one desktop',
    cat: 'Windows basics',
    keys: 'split screen virtual desktop multitask',
    steps: [
      'Windows + Left or Right snaps a window to half the screen. Windows + Up maximises it.',
      'Windows + Tab shows every window and your desktops.',
      'Windows + Ctrl + D makes a new desktop. Windows + Ctrl + Left / Right switches between them. Windows + Ctrl + F4 closes the current one.',
    ],
  },
  {
    id: 'dark-mode',
    title: 'Turn on dark mode',
    cat: 'Windows basics',
    keys: 'theme black night colours',
    steps: ['Open Settings > Personalization > Colors.', 'Windows 11: set "Choose your mode" to Dark. Windows 10: set "Choose your default app mode" and "Windows mode" to Dark.'],
  },
  {
    id: 'default-apps',
    title: 'Change your default browser or app',
    cat: 'Windows basics',
    keys: 'default browser chrome open with',
    steps: [
      'Open Settings > Apps > Default apps.',
      'Windows 11: pick the app (for example Chrome) and press "Set default". Windows 10: click Web browser and pick one.',
      'To change one file type only: right-click a file > Open with > Choose another app, tick "Always use this app".',
    ],
  },
  {
    id: 'rename-pc',
    title: 'Rename your PC',
    cat: 'Windows basics',
    keys: 'computer name hostname',
    steps: ['Open Settings > System > About.', 'Press "Rename this PC", type the new name and press Next.', 'Restart when asked.'],
  },
  {
    id: 'install-winget',
    title: 'Install apps safely from the command line (winget)',
    cat: 'Windows basics',
    keys: 'winget install software package manager',
    steps: [
      'Right-click Start > Terminal (or Windows PowerShell).',
      'Search: winget search "app name"',
      'Install: winget install --id Exact.Id   (use the Id from the search)',
      'Update everything: winget upgrade --all',
    ],
    tip: 'winget installs from the publisher\'s official download, so you skip fake download sites.',
    app: { label: 'App updates', nav: 'optimize', section: 'opt-apps' },
  },
  // ---------------------------------------------------------- Speed & storage
  {
    id: 'free-space',
    title: 'Free up disk space',
    cat: 'Speed & storage',
    keys: 'storage full clean junk temp delete',
    steps: [
      'In Deism Studio: Optimize > Junk files, tick what to clean and press Clean.',
      'Or in Windows: Settings > System > Storage > Temporary files, tick the items and press Remove files.',
      'Empty the Recycle Bin.',
      'Check Optimize > Big files for large videos, downloads and installers you no longer need.',
      'Uninstall games and apps you don\'t use (Settings > Apps).',
    ],
    app: { label: 'Open Junk files', nav: 'optimize', section: 'opt-clean' },
  },
  {
    id: 'startup-apps',
    title: 'Stop apps starting with Windows',
    cat: 'Speed & storage',
    keys: 'boot slow startup sign in faster',
    steps: [
      'Press Ctrl + Shift + Esc to open Task Manager.',
      'Open the Startup apps tab (Startup on Windows 10).',
      'Right-click anything you don\'t need straight away and choose Disable. It still works when you open it yourself.',
    ],
    app: { label: 'Startup apps', nav: 'optimize', section: 'opt-startup' },
  },
  {
    id: 'whats-slow',
    title: 'Find out what is slowing your PC down',
    cat: 'Speed & storage',
    keys: 'lag slow high cpu memory disk 100%',
    steps: [
      'Press Ctrl + Shift + Esc to open Task Manager.',
      'Click the CPU, Memory or Disk column header to sort by it. The top entries are using the most.',
      'If something you don\'t need is near the top, select it and press End task.',
      'Disk at 100% for a long time on an old hard drive is a sign it is time for an SSD.',
    ],
  },
  {
    id: 'uninstall',
    title: 'Uninstall an app',
    cat: 'Speed & storage',
    keys: 'remove program delete app',
    steps: ['Open Settings > Apps > Installed apps (Apps & features on Windows 10).', 'Find the app, press the three dots (or click it) and choose Uninstall.', 'Follow its uninstaller.'],
  },
  {
    id: 'move-steam',
    title: 'Move a Steam game to another drive',
    cat: 'Speed & storage',
    keys: 'steam library ssd move game',
    steps: [
      'In Steam: Steam menu > Settings > Storage.',
      'Use the drive menu at the top to add the other drive if it isn\'t there yet.',
      'Tick the game, press the three dots > Move, and pick the drive.',
    ],
  },
  {
    id: 'storage-sense',
    title: 'Let Windows clean up on its own',
    cat: 'Speed & storage',
    keys: 'storage sense automatic cleanup',
    steps: ['Open Settings > System > Storage.', 'Turn on Storage Sense.', 'Click it to choose how often it runs and how long files stay in the Recycle Bin and Downloads.'],
  },
  // --------------------------------------------------------- Games & graphics
  {
    id: 'refresh-rate',
    title: 'Run your monitor at its full refresh rate (144 Hz, 165 Hz, 240 Hz…)',
    cat: 'Games & graphics',
    keys: 'hz 144hz 240hz monitor refresh rate stuck 60',
    steps: [
      'Windows 11: Settings > System > Display > Advanced display > Choose a refresh rate.',
      'Windows 10: Settings > System > Display > Advanced display settings > Refresh rate.',
      'Pick the highest number.',
      'If it isn\'t listed, use a DisplayPort cable (or HDMI 2.0 or newer) plugged into the graphics card, not the motherboard.',
    ],
    app: { label: 'Check displays', nav: 'system', section: 'sys-display' },
  },
  {
    id: 'driver-update',
    title: 'Update your graphics driver',
    cat: 'Games & graphics',
    keys: 'nvidia amd intel driver update geforce',
    steps: [
      'NVIDIA: open the NVIDIA app (or GeForce Experience) > Drivers > Check for updates, then install the Game Ready driver. Or download it from nvidia.com/drivers.',
      'AMD: open AMD Software: Adrenalin Edition > the gear icon > System > Check for updates.',
      'Intel: use Intel Driver & Support Assistant from intel.com.',
      'Restart the PC after installing.',
    ],
  },
  {
    id: 'driver-clean',
    title: 'Reinstall the graphics driver cleanly',
    cat: 'Games & graphics',
    keys: 'driver crash black screen clean install ddu',
    steps: [
      'Download the latest driver from your graphics card maker\'s website.',
      'Run it and choose Custom (Advanced) install.',
      'Tick "Perform a clean installation" and continue.',
      'Restart when it finishes.',
    ],
    tip: 'If problems stay after that, Display Driver Uninstaller (DDU), run in Safe Mode, removes every trace of the old driver before you install again.',
  },
  {
    id: 'game-mode',
    title: 'Turn on Game Mode',
    cat: 'Games & graphics',
    keys: 'game mode gaming performance',
    steps: ['Open Settings > Gaming > Game Mode.', 'Turn it on. Windows then holds back updates and background work while a game runs.'],
    app: { label: 'Gaming Boost', nav: 'system', section: 'sys-boost' },
  },
  {
    id: 'hags',
    title: 'Turn on hardware-accelerated GPU scheduling',
    cat: 'Games & graphics',
    keys: 'hags gpu scheduling latency frame generation',
    steps: [
      'Windows 11: Settings > System > Display > Graphics > Change default graphics settings.',
      'Windows 10: Settings > System > Display > Graphics settings.',
      'Turn on "Hardware-accelerated GPU scheduling" and restart.',
    ],
    tip: 'NVIDIA Frame Generation (DLSS 3 and later) needs this on.',
  },
  {
    id: 'mouse-accel',
    title: 'Turn off mouse acceleration',
    cat: 'Games & graphics',
    keys: 'enhance pointer precision aim mouse',
    steps: [
      'Press Windows + R, type main.cpl and press Enter.',
      'Open the Pointer Options tab.',
      'Untick "Enhance pointer precision" and press OK.',
    ],
    tip: 'Aim feels the same no matter how fast you move the mouse, which is what most players want.',
  },
  {
    id: 'gpu-per-app',
    title: 'Make a game use the fast graphics card (laptops)',
    cat: 'Games & graphics',
    keys: 'laptop integrated dedicated gpu high performance',
    steps: [
      'Open Settings > System > Display > Graphics.',
      'Add the game (Browse to its .exe if it isn\'t listed).',
      'Click it > Options and choose High performance. Save, then restart the game.',
    ],
  },
  {
    id: 'game-settings',
    title: 'Get good settings for a game',
    cat: 'Games & graphics',
    keys: 'fps settings competitive recommended profile',
    steps: [
      'In Deism Studio: Games > add the game (or Find my games).',
      'Say yes to recommended settings, or press Settings… on the game and pick a setup.',
      'Your changes are listed before you press Apply, and Restore defaults undoes them.',
    ],
    app: { label: 'Open Games', nav: 'games' },
  },
  {
    id: 'two-monitors',
    title: 'Set up two monitors',
    cat: 'Games & graphics',
    keys: 'dual monitor second screen extend',
    steps: [
      'Plug both monitors into the graphics card (not the motherboard).',
      'Press Windows + P and choose Extend.',
      'Open Settings > System > Display. Drag the screens so they match your desk.',
      'Click the one in front of you and tick "Make this my main display".',
      'Set each monitor\'s refresh rate (see "Run your monitor at its full refresh rate").',
    ],
  },
  {
    id: 'night-light',
    title: 'Turn on night light',
    cat: 'Games & graphics',
    keys: 'blue light warm screen eyes',
    steps: ['Open Settings > System > Display > Night light.', 'Turn it on or schedule it, and set the strength.'],
  },
  {
    id: 'scaling',
    title: 'Make text and apps bigger or smaller',
    cat: 'Games & graphics',
    keys: 'scale dpi text size zoom',
    steps: ['Open Settings > System > Display.', 'Change Scale (for example 100% or 125%).', 'For text only: Settings > Accessibility > Text size.'],
  },
  // --------------------------------------------------------------------- Sound
  {
    id: 'no-sound',
    title: 'Fix no sound',
    cat: 'Sound',
    keys: 'audio not working speakers headphones silent',
    steps: [
      'Click the speaker icon on the taskbar and check the right output is picked (the arrow or the > next to the volume).',
      'Make sure it isn\'t muted and the volume is up, also in the app itself.',
      'Unplug and plug back the headphones or speakers.',
      'Open Settings > System > Sound > Volume mixer (Advanced on Windows 10) and check the app isn\'t muted or sent to another device.',
      'Still nothing: Settings > System > Troubleshoot > Other troubleshooters > Audio (Playing Audio).',
    ],
    app: { label: 'Open Audio', nav: 'audio', section: 'aud-devices' },
  },
  {
    id: 'default-mic',
    title: 'Pick and test your microphone',
    cat: 'Sound',
    keys: 'mic microphone input headset not working',
    steps: [
      'Open Settings > System > Sound.',
      'Under Input, choose your microphone.',
      'Speak: the input bar should move. If it doesn\'t, open Settings > Privacy & security > Microphone and allow access for apps.',
    ],
    app: { label: 'Open Audio', nav: 'audio', section: 'aud-devices' },
  },
  {
    id: 'mic-quiet',
    title: 'Make a quiet microphone louder',
    cat: 'Sound',
    keys: 'mic boost level volume quiet',
    steps: [
      'Press Windows + R, type mmsys.cpl and press Enter.',
      'Open the Recording tab, double-click your microphone.',
      'On the Levels tab, raise Microphone and, if there is one, Microphone Boost (+10 dB is usually enough).',
    ],
  },
  {
    id: 'eq',
    title: 'Change how your headphones sound (EQ)',
    cat: 'Sound',
    keys: 'equalizer bass treble eq',
    steps: ['In Deism Studio: open Equalizer.', 'Pick a preset or drag the points on the curve.', 'It applies live. Press Bypass to compare with the original sound.'],
    app: { label: 'Open Equalizer', nav: 'equalizer' },
  },
  // ---------------------------------------------------------- Internet & Wi-Fi
  {
    id: 'no-internet',
    title: 'Fix "no internet"',
    cat: 'Internet & Wi-Fi',
    keys: 'wifi not working connected no internet ethernet',
    steps: [
      'Turn the router and modem off for 30 seconds, then on again. Wait 2 minutes.',
      'On the PC: forget the Wi-Fi network and connect again.',
      'Right-click Start > Terminal (Admin) and run, one at a time: ipconfig /flushdns   then   netsh winsock reset   then restart the PC.',
      'Still broken: Settings > Network & internet > Advanced network settings > Network reset (Windows 10: Status > Network reset), then restart.',
    ],
    tip: 'Network reset removes saved Wi-Fi networks and VPN adapters, so have your Wi-Fi password ready.',
    app: { label: 'Open Network', nav: 'network' },
  },
  {
    id: 'dns',
    title: 'Change your DNS server',
    cat: 'Internet & Wi-Fi',
    keys: 'dns 1.1.1.1 8.8.8.8 cloudflare google',
    steps: [
      'Windows 11: Settings > Network & internet > Wi-Fi or Ethernet > (your connection) > DNS server assignment > Edit.',
      'Choose Manual, turn on IPv4, and enter 1.1.1.1 and 1.0.0.1 (Cloudflare) or 8.8.8.8 and 8.8.4.4 (Google). Save.',
      'Windows 10: Control Panel > Network and Sharing Center > Change adapter settings > right-click your connection > Properties > Internet Protocol Version 4 > Properties > "Use the following DNS server addresses".',
    ],
  },
  {
    id: 'wifi-password',
    title: 'See the Wi-Fi password you are connected to',
    cat: 'Internet & Wi-Fi',
    keys: 'wifi password key forgot',
    steps: [
      'Press Windows + R, type ncpa.cpl and press Enter.',
      'Double-click your Wi-Fi > Wireless Properties > Security tab.',
      'Tick "Show characters".',
    ],
    tip: 'For a network you saved earlier: open Terminal and run  netsh wlan show profile name="NETWORK NAME" key=clear  and look for "Key Content".',
  },
  {
    id: 'speed-test',
    title: 'Test your internet speed and ping',
    cat: 'Internet & Wi-Fi',
    keys: 'speed test ping lag latency download upload',
    steps: ['In Deism Studio: open Network and press Start test.', 'Plug in an Ethernet cable if gaming feels laggy on Wi-Fi: it gives a steadier ping.'],
    app: { label: 'Open Network', nav: 'network' },
  },
  {
    id: 'bluetooth',
    title: 'Fix a Bluetooth device that won\'t connect',
    cat: 'Internet & Wi-Fi',
    keys: 'bluetooth pair headphones controller',
    steps: [
      'Turn Bluetooth off and on (Settings > Bluetooth & devices).',
      'Remove the device there, then put the device in pairing mode and press Add device.',
      'Keep it close to the PC, away from USB 3 ports and hubs, which can interfere.',
      'Still failing: right-click Start > Device Manager > Bluetooth > right-click the adapter > Update driver.',
    ],
  },
  // -------------------------------------------------------------- Fix problems
  {
    id: 'frozen',
    title: 'Close a frozen app or fix a frozen screen',
    cat: 'Fix problems',
    keys: 'not responding stuck freeze hang',
    steps: [
      'Press Ctrl + Shift + Esc, select the app and press End task.',
      'If the screen is black or stuck: press Windows + Ctrl + Shift + B. It restarts the graphics driver (you hear a beep).',
      'If nothing responds: press Ctrl + Alt + Delete and use the power button in the corner to restart.',
      'Last resort: hold the PC\'s power button for 10 seconds.',
    ],
  },
  {
    id: 'crashes',
    title: 'Find out why your PC crashed or restarted',
    cat: 'Fix problems',
    keys: 'blue screen bsod restart crash why',
    steps: ['In Deism Studio: System > Crashes & blue screens explains what Windows recorded and the likely causes.', 'Or press Windows + R, type perfmon /rel and press Enter for Reliability Monitor.'],
    app: { label: 'Open Crashes', nav: 'system', section: 'sys-crash' },
  },
  {
    id: 'repair-windows',
    title: 'Repair broken Windows files',
    cat: 'Fix problems',
    keys: 'sfc dism corrupt repair system files',
    steps: [
      'Right-click Start > Terminal (Admin) or Command Prompt (Admin).',
      'Run: DISM /Online /Cleanup-Image /RestoreHealth   (it can sit at 20% for a while; let it finish).',
      'Then run: sfc /scannow',
      'Restart the PC.',
    ],
  },
  {
    id: 'safe-mode',
    title: 'Start in Safe Mode',
    cat: 'Fix problems',
    keys: 'safe mode boot troubleshoot',
    steps: [
      'Hold Shift and click Start > Power > Restart.',
      'Choose Troubleshoot > Advanced options > Startup Settings > Restart.',
      'Press 4 for Safe Mode (5 for Safe Mode with internet).',
      'Restart normally to leave Safe Mode.',
    ],
  },
  {
    id: 'rollback-driver',
    title: 'Undo a driver update',
    cat: 'Fix problems',
    keys: 'roll back driver previous version',
    steps: ['Right-click Start > Device Manager.', 'Find the device, right-click > Properties > Driver tab.', 'Press Roll Back Driver and pick a reason. Restart if asked.'],
  },
  {
    id: 'bad-update',
    title: 'Pause or uninstall a Windows update',
    cat: 'Fix problems',
    keys: 'windows update broke uninstall pause',
    steps: [
      'Open Settings > Windows Update (Update & Security on Windows 10).',
      'To wait: press "Pause updates".',
      'To remove one: Update history > Uninstall updates, pick the newest one and Uninstall.',
    ],
  },
  {
    id: 'reset-pc',
    title: 'Reset Windows and keep your files',
    cat: 'Fix problems',
    keys: 'reset reinstall fresh start keep files',
    steps: [
      'Back up anything important first (see "Back up your files").',
      'Open Settings > System > Recovery (Update & Security > Recovery on Windows 10).',
      'Press Reset PC > Keep my files > Cloud download.',
      'Apps are removed; your documents stay. Reinstall your apps afterwards.',
    ],
  },
  // ---------------------------------------------------------- Safety & backups
  {
    id: 'scan',
    title: 'Scan for viruses',
    cat: 'Safety & backups',
    keys: 'virus malware scan defender antivirus',
    steps: [
      'In Deism Studio: Security > Quick scan (or Full scan).',
      'Or in Windows: Windows Security > Virus & threat protection > Quick scan.',
      'Something keeps coming back: Scan options > Microsoft Defender Offline scan. The PC restarts and scans before Windows loads.',
    ],
    app: { label: 'Open Security', nav: 'security', section: 'sec-scans' },
  },
  {
    id: 'restore-point',
    title: 'Make a restore point before changing things',
    cat: 'Safety & backups',
    keys: 'system restore point undo',
    steps: [
      'Press Start, type "restore point" and open "Create a restore point".',
      'If Protection is Off for C:, select it > Configure > Turn on system protection > OK.',
      'Press Create, give it a name.',
      'To go back later: same window > System Restore.',
    ],
  },
  {
    id: 'backup',
    title: 'Back up your files',
    cat: 'Safety & backups',
    keys: 'backup onedrive external drive file history',
    steps: [
      'Easiest: OneDrive. Open Settings > OneDrive (or the OneDrive icon) > Backup > Manage backup, and turn on Desktop, Documents and Pictures.',
      'To an external drive: Control Panel > File History > Turn on, with the drive plugged in.',
      'Keep at least one copy somewhere other than this PC.',
    ],
  },
  {
    id: 'pin',
    title: 'Lock your PC and sign in with a PIN',
    cat: 'Safety & backups',
    keys: 'lock pin password sign in hello',
    steps: ['Press Windows + L whenever you leave the PC.', 'For a quicker sign-in: Settings > Accounts > Sign-in options > PIN (Windows Hello) > Set up.'],
  },
  {
    id: 'usb-installer',
    title: 'Make a Windows install USB',
    cat: 'Safety & backups',
    keys: 'usb installer media creation tool reinstall',
    steps: [
      'Use an empty USB stick of 8 GB or more (it gets wiped).',
      'Search "Download Windows 11" (or 10) on microsoft.com and download the Media Creation Tool.',
      'Run it, choose "Create installation media" and pick the USB stick.',
    ],
  },
  {
    id: 'activation',
    title: 'Check that Windows is activated',
    cat: 'Safety & backups',
    keys: 'activation license key genuine',
    steps: ['Open Settings > System > Activation (Update & Security > Activation on Windows 10).', 'It should say "Active". If not, press Troubleshoot or enter your product key there.'],
  },
  // ------------------------------------------------------------------ Hardware
  {
    id: 'temps',
    title: 'Check your CPU and GPU temperatures',
    cat: 'Hardware',
    keys: 'temperature hot overheating fans',
    steps: [
      'In Deism Studio: System > Fans shows temperatures once fans are set up.',
      'The GPU temperature is also in Task Manager > Performance > GPU.',
      'Under load, a CPU in the 80s °C and a GPU in the 70s–low 80s °C is normal. Constant 90+ °C means it is time to clean dust or check the cooler.',
    ],
    app: { label: 'Open Fans', nav: 'system', section: 'sys-fans' },
  },
  {
    id: 'xmp',
    title: 'Run your RAM at its rated speed (XMP / EXPO)',
    cat: 'Hardware',
    keys: 'xmp expo docp ram memory speed bios',
    steps: [
      'Check first: Task Manager > Performance > Memory shows "Speed". If it is well below what the RAM kit says, XMP/EXPO is off.',
      'Restart and press Delete (or F2) to open the BIOS.',
      'Find XMP, EXPO or DOCP (often on the main screen or under OC / Ai Tweaker) and pick Profile 1.',
      'Press F10 to save and restart.',
    ],
    app: { label: 'See your BIOS card', nav: 'system', section: 'sys-bios' },
  },
  {
    id: 'bios-update',
    title: 'Update your BIOS',
    cat: 'Hardware',
    keys: 'bios uefi update firmware motherboard',
    steps: [
      'Find your exact motherboard model (System > Overview in Deism Studio, or msinfo32).',
      'Download the newest BIOS from the maker\'s support page for that exact model.',
      'Copy it to a FAT32 USB stick, restart into the BIOS and use its flash tool (EZ Flash, M-Flash, Q-Flash…).',
      'Don\'t turn the PC off while it updates. Turn XMP/EXPO back on afterwards.',
    ],
  },
  {
    id: 'test-ram',
    title: 'Test your RAM',
    cat: 'Hardware',
    keys: 'memory test ram errors crash',
    steps: [
      'Save your work. Press Windows + R, type mdsched and press Enter.',
      'Choose "Restart now and check for problems". It takes 15–30 minutes.',
      'The result shows after you sign in again (or in Event Viewer > Windows Logs > System, source MemoryDiagnostics-Results).',
    ],
  },
  {
    id: 'drive-health',
    title: 'Check your drives\' health',
    cat: 'Hardware',
    keys: 'ssd hdd health failing disk',
    steps: [
      'Right-click Start > Terminal and run: Get-PhysicalDisk | Select FriendlyName, MediaType, HealthStatus',
      'Every drive should say Healthy.',
      'Windows 11 also shows SSD health in Settings > System > Storage > Advanced storage settings > Disks & volumes > Properties.',
    ],
  },
];

/** A guide as plain text, ready to paste into a chat or email. */
export function guideText(g: Guide): string {
  const lines = [g.title, '', ...g.steps.map((s, i) => `${i + 1}. ${s}`)];
  if (g.tip) lines.push('', `Tip: ${g.tip}`);
  return lines.join('\n');
}

/** Guides matching a search (every word must appear in the title, steps or keywords). */
export function searchGuides(q: string, list: readonly Guide[] = GUIDES): Guide[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...list];
  return list.filter((g) => {
    const hay = `${g.title} ${g.keys} ${g.cat} ${g.steps.join(' ')}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
