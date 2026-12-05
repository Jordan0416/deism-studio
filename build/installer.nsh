; Deism Studio installer customisation (electron-builder NSIS include).

; Footer text instead of "Nullsoft Install System".
BrandingText "Deism Studio ${VERSION}"

!ifndef BUILD_UNINSTALLER
  ; Finish page (used by electron-builder's default finish page, which keeps the
  ; "Run Deism Studio" checkbox).
  !define MUI_FINISHPAGE_TITLE "Deism Studio is ready"
  !define MUI_FINISHPAGE_TEXT "Deism Studio was installed on this PC.$\r$\n$\r$\nOpen it any time from the Start menu or by searching for $\"Deism$\". To keep it on your taskbar, right-click its icon while it's open and choose Pin to taskbar.$\r$\n$\r$\nIt updates itself: every time it opens it checks for a newer version."
  !define MUI_FINISHPAGE_RUN_TEXT "Open Deism Studio now"
!endif

; Welcome page with our own wording (shown before choosing the folder).
!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Welcome to Deism Studio"
  !define MUI_WELCOMEPAGE_TEXT "This sets up Deism Studio ${VERSION} on your PC: equalizer, game profiles, PC optimizer and security, network tools, music controls and more.$\r$\n$\r$\nOn the next page you can choose where to install it. You'll need the access key you were given the first time you open it.$\r$\n$\r$\nClick Next to continue."
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_WELCOME
!macroend

; Uninstall hook.
; Before the app files are removed, ask the app to remove ONLY what it owns
; from Equalizer APO: its marked include block in config.txt (if intact) and
; its DeismStudio\deism-studio.txt file. Skipped during in-place updates.
; The uninstaller itself only removes the app's own install folder and
; shortcuts (electron-builder default); app data and backups are kept.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    IfFileExists "$INSTDIR\Deism Studio.exe" 0 +2
      ExecWait '"$INSTDIR\Deism Studio.exe" --uninstall-cleanup'
  ${endIf}
!macroend
