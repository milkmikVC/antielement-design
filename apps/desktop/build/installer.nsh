!macro customHeader
  !ifndef BUILD_UNINSTALLER
    InstallDir "$PROGRAMFILES64\${APP_FILENAME}"
  !endif
!macroend
