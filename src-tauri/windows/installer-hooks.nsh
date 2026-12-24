; Doleun_Zip 탐색기 우클릭 메뉴와 설치 중 파일 연결 해제

Var DoleunZipAssociateFiles

!macro DoleunZipInstallArchiveMenus EXT
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractHere" "" "여기에 풀기"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractHere" "MultiSelectModel" "Single"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractHere" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractHere\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --extract-here $\"%1$\""

  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractToNameFolder" "" "파일명 폴더에 풀기"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractToNameFolder" "MultiSelectModel" "Single"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractToNameFolder" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractToNameFolder\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --extract-to-name-folder $\"%1$\""

  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractEach" "" "각자 파일명 폴더에 풀기"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractEach" "MultiSelectModel" "Player"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractEach" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractEach\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --extract-each $\"%1$\""
!macroend

!macro DoleunZipRemoveArchiveMenus EXT
  DeleteRegKey SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractHere"
  DeleteRegKey SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractToNameFolder"
  DeleteRegKey SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell\DoleunZipExtractEach"
  DeleteRegKey /ifempty SHCTX "Software\Classes\SystemFileAssociations\.${EXT}\shell"
  DeleteRegKey /ifempty SHCTX "Software\Classes\SystemFileAssociations\.${EXT}"
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $DoleunZipAssociateFiles "1"
  IfSilent DoleunZipAssociateChoiceDone
  MessageBox MB_YESNO|MB_ICONQUESTION "지원하는 압축 파일(ZIP, 7Z, RAR, TAR, GZ)을 Doleun_Zip과 연결할까요?$\r$\n나중에 설정 화면에서 바꿀 수 있습니다." IDYES DoleunZipAssociateChoiceDone
  StrCpy $DoleunZipAssociateFiles "0"
DoleunZipAssociateChoiceDone:
!macroend

!macro NSIS_HOOK_POSTINSTALL
  StrCmp $DoleunZipAssociateFiles "1" DoleunZipAssociationKept
    !insertmacro APP_UNASSOCIATE "zip" "DoleunZip.zip"
    !insertmacro APP_UNASSOCIATE "7z" "DoleunZip.7z"
    !insertmacro APP_UNASSOCIATE "rar" "DoleunZip.rar"
    !insertmacro APP_UNASSOCIATE "tar" "DoleunZip.tar"
    !insertmacro APP_UNASSOCIATE "gz" "DoleunZip.gz"
    !insertmacro APP_UNASSOCIATE "z01" "DoleunZip.z01"
    !insertmacro APP_UNASSOCIATE "001" "DoleunZip.001"
DoleunZipAssociationKept:

  WriteRegStr SHCTX "Software\Classes\AllFilesystemObjects\shell\DoleunZipCreateZip" "" "ZIP으로 압축하기"
  WriteRegStr SHCTX "Software\Classes\AllFilesystemObjects\shell\DoleunZipCreateZip" "MultiSelectModel" "Player"
  WriteRegStr SHCTX "Software\Classes\AllFilesystemObjects\shell\DoleunZipCreateZip" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\AllFilesystemObjects\shell\DoleunZipCreateZip\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --create-zip $\"%1$\""

  !insertmacro DoleunZipInstallArchiveMenus "zip"
  !insertmacro DoleunZipInstallArchiveMenus "7z"
  !insertmacro DoleunZipInstallArchiveMenus "rar"
  !insertmacro DoleunZipInstallArchiveMenus "tar"
  !insertmacro DoleunZipInstallArchiveMenus "gz"
  !insertmacro DoleunZipInstallArchiveMenus "z01"
  !insertmacro DoleunZipInstallArchiveMenus "001"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegKey SHCTX "Software\Classes\AllFilesystemObjects\shell\DoleunZipCreateZip"
  DeleteRegKey /ifempty SHCTX "Software\Classes\AllFilesystemObjects\shell"
  DeleteRegKey /ifempty SHCTX "Software\Classes\AllFilesystemObjects"

  !insertmacro DoleunZipRemoveArchiveMenus "zip"
  !insertmacro DoleunZipRemoveArchiveMenus "7z"
  !insertmacro DoleunZipRemoveArchiveMenus "rar"
  !insertmacro DoleunZipRemoveArchiveMenus "tar"
  !insertmacro DoleunZipRemoveArchiveMenus "gz"
  !insertmacro DoleunZipRemoveArchiveMenus "z01"
  !insertmacro DoleunZipRemoveArchiveMenus "001"
  DeleteRegKey /ifempty SHCTX "Software\Classes\SystemFileAssociations"
!macroend
