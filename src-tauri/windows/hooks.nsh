; AUREL installer hooks (Tauri NSIS bundle).
!include "FileFunc.nsh"
!include "LogicLib.nsh"

; Uninstall: if folders were set to open in AUREL, give them back to File Explorer.
; Skipped when the updater reinstalls (/UPDATE), so the user's choice survives updates.
!macro NSIS_HOOK_PREUNINSTALL
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  ${If} ${Errors}
    ExecWait '"$INSTDIR\aurel.exe" --unregister-shell'
  ${EndIf}
!macroend
