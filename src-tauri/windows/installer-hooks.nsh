; Doleun_Zip 탐색기 우클릭 메뉴와 설치 중 파일 연결 해제

Var DoleunZipAssociateFiles
Var DoleunZipUpdateOrSilent
Var DoleunZipExistingInstall
Var DoleunZipExistingAssoc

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

; Tauri 기본 설치 스크립트의 APP_ASSOCIATE는 다시 설치할 때 _backup 값을 덮어쓴다.
; 그래서 이전에 연결되어 있던 경우 원래 _backup을 따로 보관했다가 되돌린다.
!macro DoleunZipStashAssociationBackup EXT
  ReadRegStr $R0 SHCTX "Software\Classes\.${EXT}" ""
  ${If} $R0 == "DoleunZip.${EXT}"
    ReadRegStr $R1 SHCTX "Software\Classes\.${EXT}" "DoleunZip.${EXT}_backup"
    WriteRegStr SHCTX "Software\DoleunZipInstaller\Backups" "${EXT}" "$R1"
    WriteRegStr SHCTX "Software\DoleunZipInstaller\Backups" "${EXT}_present" "1"
  ${Else}
    DeleteRegValue SHCTX "Software\DoleunZipInstaller\Backups" "${EXT}_present"
  ${EndIf}
!macroend

!macro DoleunZipRestoreAssociationBackup EXT
  ReadRegStr $R2 SHCTX "Software\DoleunZipInstaller\Backups" "${EXT}_present"
  ${If} $R2 == "1"
    ReadRegStr $R1 SHCTX "Software\DoleunZipInstaller\Backups" "${EXT}"
    WriteRegStr SHCTX "Software\Classes\.${EXT}" "DoleunZip.${EXT}_backup" "$R1"
  ${EndIf}
!macroend

!macro DoleunZipSetAssociationLabel EXT
  WriteRegStr SHCTX "Software\Classes\DoleunZip.${EXT}\shell\open" "" "Doleun_Zip으로 열기"
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "DoleunZip.${EXT}" ""
!macroend

!macro DoleunZipCapabilityAssociation EXT
  WriteRegStr SHCTX "Software\Doleun_Zip\Capabilities\FileAssociations" ".${EXT}" "DoleunZip.${EXT}"
!macroend

!macro DoleunZipRegisterAppCapabilities
  WriteRegStr SHCTX "Software\Doleun_Zip\Capabilities" "ApplicationName" "Doleun_Zip"
  WriteRegStr SHCTX "Software\Doleun_Zip\Capabilities" "ApplicationDescription" "압축 풀기와 ZIP 압축, 만화 뷰어"
  WriteRegStr SHCTX "Software\Doleun_Zip\Capabilities" "ApplicationIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  !insertmacro DoleunZipCapabilityAssociation "zip"
  !insertmacro DoleunZipCapabilityAssociation "7z"
  !insertmacro DoleunZipCapabilityAssociation "rar"
  !insertmacro DoleunZipCapabilityAssociation "tar"
  !insertmacro DoleunZipCapabilityAssociation "gz"
  !insertmacro DoleunZipCapabilityAssociation "z01"
  !insertmacro DoleunZipCapabilityAssociation "001"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Doleun_Zip" "Software\Doleun_Zip\Capabilities"
!macroend

!macro DoleunZipRemoveOpenWith EXT
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "DoleunZip.${EXT}"
  DeleteRegKey /ifempty SHCTX "Software\Classes\.${EXT}\OpenWithProgids"
!macroend

!macro DoleunZipRemoveAppRegistration
  DeleteRegKey SHCTX "Software\Doleun_Zip"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Doleun_Zip"
  !insertmacro DoleunZipRemoveOpenWith "zip"
  !insertmacro DoleunZipRemoveOpenWith "7z"
  !insertmacro DoleunZipRemoveOpenWith "rar"
  !insertmacro DoleunZipRemoveOpenWith "tar"
  !insertmacro DoleunZipRemoveOpenWith "gz"
  !insertmacro DoleunZipRemoveOpenWith "z01"
  !insertmacro DoleunZipRemoveOpenWith "001"
!macroend

!macro DoleunZipCleanupAssociation EXT
  !insertmacro DoleunZipRemoveOpenWith "${EXT}"
  DeleteRegValue SHCTX "Software\Classes\.${EXT}" "DoleunZip.${EXT}_backup"
  ReadRegStr $R0 SHCTX "Software\Classes\.${EXT}" ""
  ${If} $R0 == ""
    DeleteRegValue SHCTX "Software\Classes\.${EXT}" ""
  ${EndIf}
  DeleteRegKey /ifempty SHCTX "Software\Classes\.${EXT}"
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro DoleunZipStashAssociationBackup "zip"
  !insertmacro DoleunZipStashAssociationBackup "7z"
  !insertmacro DoleunZipStashAssociationBackup "rar"
  !insertmacro DoleunZipStashAssociationBackup "tar"
  !insertmacro DoleunZipStashAssociationBackup "gz"
  !insertmacro DoleunZipStashAssociationBackup "z01"
  !insertmacro DoleunZipStashAssociationBackup "001"

  StrCpy $DoleunZipAssociateFiles "1"
  StrCpy $DoleunZipUpdateOrSilent "0"
  ${If} ${Silent}
  ${OrIf} $UpdateMode == "1"
  ${OrIf} $PassiveMode == "1"
    StrCpy $DoleunZipUpdateOrSilent "1"
  ${EndIf}

  ${If} $DoleunZipUpdateOrSilent == "1"
    ; 업데이트·조용한 설치는 이전 파일 연결 상태를 유지하고, 처음 설치면 기본 연결한다.
    ReadRegStr $DoleunZipExistingInstall SHCTX "${UNINSTKEY}" "DisplayName"
    ${If} $DoleunZipExistingInstall != ""
      ReadRegStr $DoleunZipExistingAssoc SHCTX "Software\Classes\.zip" ""
      ${If} $DoleunZipExistingAssoc == "DoleunZip.zip"
        StrCpy $DoleunZipAssociateFiles "1"
      ${Else}
        StrCpy $DoleunZipAssociateFiles "0"
      ${EndIf}
    ${Else}
      StrCpy $DoleunZipAssociateFiles "1"
    ${EndIf}
  ${Else}
    MessageBox MB_YESNO|MB_ICONQUESTION "지원하는 압축 파일(ZIP, 7Z, RAR, TAR, GZ)을 Doleun_Zip과 연결할까요?$\r$\n나중에 설정 화면에서 바꿀 수 있습니다." IDYES DoleunZipAssociateChoiceDone
    StrCpy $DoleunZipAssociateFiles "0"
DoleunZipAssociateChoiceDone:
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro DoleunZipRestoreAssociationBackup "zip"
  !insertmacro DoleunZipRestoreAssociationBackup "7z"
  !insertmacro DoleunZipRestoreAssociationBackup "rar"
  !insertmacro DoleunZipRestoreAssociationBackup "tar"
  !insertmacro DoleunZipRestoreAssociationBackup "gz"
  !insertmacro DoleunZipRestoreAssociationBackup "z01"
  !insertmacro DoleunZipRestoreAssociationBackup "001"
  DeleteRegKey SHCTX "Software\DoleunZipInstaller"

  StrCmp $DoleunZipAssociateFiles "1" 0 DoleunZipAssociationOptOut
    !insertmacro DoleunZipSetAssociationLabel "zip"
    !insertmacro DoleunZipSetAssociationLabel "7z"
    !insertmacro DoleunZipSetAssociationLabel "rar"
    !insertmacro DoleunZipSetAssociationLabel "tar"
    !insertmacro DoleunZipSetAssociationLabel "gz"
    !insertmacro DoleunZipSetAssociationLabel "z01"
    !insertmacro DoleunZipSetAssociationLabel "001"
    !insertmacro DoleunZipRegisterAppCapabilities
    Goto DoleunZipAssociationDone
DoleunZipAssociationOptOut:
    !insertmacro APP_UNASSOCIATE "zip" "DoleunZip.zip"
    !insertmacro APP_UNASSOCIATE "7z" "DoleunZip.7z"
    !insertmacro APP_UNASSOCIATE "rar" "DoleunZip.rar"
    !insertmacro APP_UNASSOCIATE "tar" "DoleunZip.tar"
    !insertmacro APP_UNASSOCIATE "gz" "DoleunZip.gz"
    !insertmacro APP_UNASSOCIATE "z01" "DoleunZip.z01"
    !insertmacro APP_UNASSOCIATE "001" "DoleunZip.001"
    !insertmacro DoleunZipRemoveAppRegistration
DoleunZipAssociationDone:

  WriteRegStr SHCTX "Software\Classes\AllFilesystemObjects\shell\DoleunZipCreateZip" "" "ZIP으로 압축하기"
  WriteRegStr SHCTX "Software\Classes\AllFilesystemObjects\shell\DoleunZipCreateZip" "MultiSelectModel" "Player"
  WriteRegStr SHCTX "Software\Classes\AllFilesystemObjects\shell\DoleunZipCreateZip" "AppliesTo" "NOT System.FileExtension:=.zip AND NOT System.FileExtension:=.7z AND NOT System.FileExtension:=.rar AND NOT System.FileExtension:=.tar AND NOT System.FileExtension:=.gz AND NOT System.FileExtension:=.z01 AND NOT System.FileExtension:=.001"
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

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro DoleunZipCleanupAssociation "zip"
  !insertmacro DoleunZipCleanupAssociation "7z"
  !insertmacro DoleunZipCleanupAssociation "rar"
  !insertmacro DoleunZipCleanupAssociation "tar"
  !insertmacro DoleunZipCleanupAssociation "gz"
  !insertmacro DoleunZipCleanupAssociation "z01"
  !insertmacro DoleunZipCleanupAssociation "001"
  !insertmacro DoleunZipRemoveAppRegistration
  DeleteRegKey SHCTX "Software\DoleunZipInstaller"
!macroend
