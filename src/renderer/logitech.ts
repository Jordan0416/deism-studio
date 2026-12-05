/**
 * Ready-made Logitech G HUB Lua scripts (G-series Lua API: OnEvent,
 * PressKey/ReleaseKey/PressAndReleaseKey, MoveMouseWheel, Sleep,
 * IsMouseButtonPressed, IsModifierPressed, OutputLogMessage).
 *
 * Mouse buttons: 1 left, 2 right, 3 middle, 4 back, 5 forward; extra G-keys
 * on bigger mice are 6+. Use the "Find my button numbers" script first if you
 * are unsure.
 */
export interface LogiScript {
  id: string;
  title: string;
  description: string;
  code: string;
}

export const LOGI_SCRIPTS: readonly LogiScript[] = [
  {
    id: 'button-finder',
    title: 'Find my button numbers',
    description: 'Prints the number of every mouse button you press in G HUB\'s script console. Use it to adjust the other scripts to your mouse.',
    code: `-- Deism Studio: show button numbers in the G HUB script console
EnablePrimaryMouseButtonEvents(true)

function OnEvent(event, arg)
  if event == "MOUSE_BUTTON_PRESSED" then
    OutputLogMessage("Mouse button %d pressed\\n", arg)
  elseif event == "G_PRESSED" then
    OutputLogMessage("G-key %d pressed\\n", arg)
  end
end
`,
  },
  {
    id: 'copy-paste',
    title: 'Copy & paste on the side buttons',
    description: 'Back button copies (Ctrl+C), forward button pastes (Ctrl+V). Hold Shift for Cut (Ctrl+X) on the back button.',
    code: `-- Deism Studio: copy / paste on the side buttons
local COPY_BUTTON = 4
local PASTE_BUTTON = 5

local function chord(key)
  PressKey("lctrl")
  PressAndReleaseKey(key)
  ReleaseKey("lctrl")
end

function OnEvent(event, arg)
  if event ~= "MOUSE_BUTTON_PRESSED" then return end
  if arg == COPY_BUTTON then
    if IsModifierPressed("shift") then chord("x") else chord("c") end
  elseif arg == PASTE_BUTTON then
    chord("v")
  end
end
`,
  },
  {
    id: 'auto-run',
    title: 'Auto-run toggle',
    description: 'Press the forward button to keep W held down, press it again (or W) to stop. Handy in open-world and MMO games; check the game\'s rules for online play.',
    code: `-- Deism Studio: auto-run (hold W) toggle
local TOGGLE_BUTTON = 5
local KEY = "w"
local running = false

function OnEvent(event, arg)
  if event == "MOUSE_BUTTON_PRESSED" and arg == TOGGLE_BUTTON then
    running = not running
    if running then PressKey(KEY) else ReleaseKey(KEY) end
  elseif event == "PROFILE_DEACTIVATED" and running then
    ReleaseKey(KEY)
    running = false
  end
end
`,
  },
  {
    id: 'fast-scroll',
    title: 'Turbo scroll',
    description: 'Hold the back button to scroll down quickly, the forward button to scroll up. Great for long pages and documents.',
    code: `-- Deism Studio: hold side buttons to scroll fast
local DOWN_BUTTON = 4
local UP_BUTTON = 5
local DELAY_MS = 15

function OnEvent(event, arg)
  if event ~= "MOUSE_BUTTON_PRESSED" then return end
  if arg == DOWN_BUTTON then
    repeat
      MoveMouseWheel(-1)
      Sleep(DELAY_MS)
    until not IsMouseButtonPressed(DOWN_BUTTON)
  elseif arg == UP_BUTTON then
    repeat
      MoveMouseWheel(1)
      Sleep(DELAY_MS)
    until not IsMouseButtonPressed(UP_BUTTON)
  end
end
`,
  },
  {
    id: 'window-tools',
    title: 'Window switcher',
    description: 'Back button = Alt+Tab (switch to the last window). Forward button = Win+Tab (Task View). Shift + forward = Win+D (show desktop).',
    code: `-- Deism Studio: window switching on the side buttons
local function combo(mod, key)
  PressKey(mod)
  PressAndReleaseKey(key)
  ReleaseKey(mod)
end

function OnEvent(event, arg)
  if event ~= "MOUSE_BUTTON_PRESSED" then return end
  if arg == 4 then
    combo("lalt", "tab")
  elseif arg == 5 then
    if IsModifierPressed("shift") then combo("lgui", "d") else combo("lgui", "tab") end
  end
end
`,
  },
  {
    id: 'screenshot',
    title: 'Screenshot button',
    description: 'Forward button opens the Windows snipping overlay (Win+Shift+S) so you can grab part of the screen.',
    code: `-- Deism Studio: snip a screenshot (Win+Shift+S)
local BUTTON = 5

function OnEvent(event, arg)
  if event == "MOUSE_BUTTON_PRESSED" and arg == BUTTON then
    PressKey("lgui")
    PressKey("lshift")
    PressAndReleaseKey("s")
    ReleaseKey("lshift")
    ReleaseKey("lgui")
  end
end
`,
  },
  {
    id: 'push-to-talk-lock',
    title: 'Push-to-talk lock',
    description: 'Middle-click once to hold your push-to-talk key (default V) down; middle-click again to let go. Set PTT_KEY to the key your voice chat uses.',
    code: `-- Deism Studio: latch your push-to-talk key
local BUTTON = 3
local PTT_KEY = "v"
local held = false

function OnEvent(event, arg)
  if event == "MOUSE_BUTTON_PRESSED" and arg == BUTTON then
    held = not held
    if held then PressKey(PTT_KEY) else ReleaseKey(PTT_KEY) end
    OutputLogMessage("Push-to-talk %s\\n", held and "ON" or "off")
  elseif event == "PROFILE_DEACTIVATED" and held then
    ReleaseKey(PTT_KEY)
    held = false
  end
end
`,
  },
  {
    id: 'chat-message',
    title: 'Quick chat message',
    description: 'Types a message and presses Enter, e.g. "gg wp". Change MESSAGE (letters, numbers, spaces and . , ! ? only). Most games need you to open chat first, so OPEN_CHAT_KEY presses it for you.',
    code: `-- Deism Studio: type a quick chat message
local BUTTON = 5
local OPEN_CHAT_KEY = "enter"   -- set to "t", "y" or nil depending on the game
local MESSAGE = "gg wp"

local SHIFTED = { ["!"] = "1", ["?"] = "slash" }
local NAMES = { [" "] = "spacebar", ["."] = "period", [","] = "comma", ["/"] = "slash" }

local function typeChar(ch)
  if SHIFTED[ch] then
    PressKey("lshift"); PressAndReleaseKey(SHIFTED[ch]); ReleaseKey("lshift")
  elseif NAMES[ch] then
    PressAndReleaseKey(NAMES[ch])
  elseif ch:match("%u") then
    PressKey("lshift"); PressAndReleaseKey(ch:lower()); ReleaseKey("lshift")
  elseif ch:match("[%l%d]") then
    PressAndReleaseKey(ch)
  end
  Sleep(12)
end

function OnEvent(event, arg)
  if event == "MOUSE_BUTTON_PRESSED" and arg == BUTTON then
    if OPEN_CHAT_KEY then PressAndReleaseKey(OPEN_CHAT_KEY); Sleep(60) end
    for i = 1, #MESSAGE do typeChar(MESSAGE:sub(i, i)) end
    PressAndReleaseKey("enter")
  end
end
`,
  },
];
