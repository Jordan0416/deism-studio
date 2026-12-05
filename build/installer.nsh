; Deism Studio uninstall hook.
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
