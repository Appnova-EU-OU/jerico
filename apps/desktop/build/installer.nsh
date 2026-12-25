; Included by electron-builder's NSIS script (electron-builder.yml nsis.include).
;
; Windows will not overwrite or delete an executable that is running, and the
; daemon (resources\bridge-agent.exe) outlives the app by design. The updater
; stops it before installing (updater.ts quitAndInstallNow), but a user running a
; newer installer by hand, or uninstalling, hits a live daemon — and NSIS then
; fails with "cannot close jerico". Stop it here as the last line of defence.
;
; Only this install's image: stop-install-daemons.ps1 selects by exact path, so a
; same-named daemon from another install survives. Its exit codes 2 and 3 are
; refusals, and the install stops here.
;
; Any other result means it gave no verdict, and a lock probe on the image decides
; instead: without that, such a machine could never upgrade or uninstall, even with
; no daemon running. That covers an execution policy blocking the script (exit 1),
; PowerShell failing to start ("error"), and AppLocker or WDAC running it in
; Constrained Language (exit 4). The probe only proves the image is free: it stops
; nothing, so on those machines a running daemon means the user has to close it. A
; policy that made PowerShell itself return 2 or 3 would still read as a refusal.
;
; The probe retries for about 5 seconds, as the helper's own lock check does: the
; `bridge-agent stop` the app starts while quitting for an update, or a scanner, can
; hold the file briefly. No /SD on the MessageBox on purpose: an updater run is
; silent, and that failure still has to reach the user.

; Tests point this at a missing path to exercise the no-verdict case.
!ifndef JERICO_POWERSHELL_EXE
  !define JERICO_POWERSHELL_EXE "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
!endif

; OUTCOME finishes the sentence "Jerico was not ...".
!macro jericoStopInstallDaemons OUTCOME
  Push $0
  Push $1
  Push $2
  ; First install: nothing to stop, and no reason to depend on PowerShell.
  IfFileExists "$INSTDIR\resources\bridge-agent.exe" 0 jericoStopDone
    InitPluginsDir
    File "/oname=$PLUGINSDIR\stop-install-daemons.ps1" "${BUILD_RESOURCES_DIR}\stop-install-daemons.ps1"
    nsExec::ExecToStack '"${JERICO_POWERSHELL_EXE}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop-install-daemons.ps1" -ExePath "$INSTDIR\resources\bridge-agent.exe"'
    Pop $0
    Pop $1
    StrCmp $0 "0" jericoStopDone
    StrCmp $0 "2" jericoStopRefused
    StrCmp $0 "3" jericoStopRefused
    ; Mode "a" keeps the file's contents. A running image refuses to open for writing.
    StrCpy $2 0
  jericoProbe:
    ClearErrors
    FileOpen $0 "$INSTDIR\resources\bridge-agent.exe" a
    IfErrors 0 jericoProbeFree
    IntCmp $2 10 jericoStopLocked
    IntOp $2 $2 + 1
    Sleep 500
    Goto jericoProbe
  jericoProbeFree:
    FileClose $0
    Goto jericoStopDone
  jericoStopLocked:
    MessageBox MB_OK|MB_ICONSTOP "bridge-agent.exe is in use by Jerico or another program, so Jerico was not ${OUTCOME}.$\r$\n$\r$\nClose Jerico and end bridge-agent.exe in Task Manager if it is listed, then try again."
    SetErrorLevel 2
    Abort
  jericoStopRefused:
    MessageBox MB_OK|MB_ICONSTOP "Jerico could not stop its background daemon, so Jerico was not ${OUTCOME}.$\r$\n$\r$\n$1"
    SetErrorLevel 2
    Abort
  jericoStopDone:
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro customInit
  !insertmacro jericoStopInstallDaemons "updated"
!macroend

!macro customUnInit
  !insertmacro jericoStopInstallDaemons "removed"
!macroend
