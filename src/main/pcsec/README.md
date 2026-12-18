# PC 보안 점검 (브라우저 안에 넣은 판)

따로 만든 PC 보안 점검 프로그램 0.1(첫 판, 2026-12-19 커밋 fd9744a)을 브라우저 코어 보호 기능으로 넣은 것입니다.
브라우저를 설치하면 함께 들어오고, [🔒 보호] 창의 **🛡 PC 보안 점검** 단추로 엽니다.

## 약속(원래 프로그램과 같음)
- 점검은 읽기만 합니다(`collector/collect.ps1` 은 Get-* 와 레지스트리 읽기만, `test/pcsec/safety.test.js` 가 확인).
- 비밀값은 값을 읽어 오지 않고 위치·종류·줄 번호만 적습니다.
- 결과를 PC 밖으로 보내지 않습니다. 창은 file:// 말고 아무 주소도 불러오지 못하고, AI 옆 창으로도 보내지 않습니다.
- 고치기는 ① 창의 확인 창(메인 프로세스) ② Windows 관리자 확인 창을 모두 통과해야 실행되고,
  이전·이후 상태를 `%LOCALAPPDATA%\PcSecurityCheck\fix-log.jsonl` 에 남깁니다.
- 화면이 잠기면(자리 비움) 창을 숨기고, 잠긴 동안에는 점검·고치기를 받지 않습니다.

## 원래 프로그램에서 바꾼 곳
- `lib/` = 원래의 `src/`(명령줄 `cli.js` 는 뺌).
- `lib/collect/windows.js`, `lib/fix/runner.js`: 설치본에서는 `app.asar.unpacked` 안의 PowerShell 파일을 씁니다
  (`package.json` `build.asarUnpack` 에 `collector`·`fixes` 를 넣음).
- 창 코드는 `src/main/pcsec-ui.js`, `src/preload/pcsec-preload.js`, `src/renderer/pcsec.*` 입니다.
- 시험은 `test/pcsec/`(가상회사 한빛세무회계의 지어낸 PC 자료, 가짜 토큰은 실행할 때 조립).

## 원래 프로그램이 고쳐지면
점검 기준표(`lib/data/*.json`)나 점검 규칙이 바뀌면 같은 자리에 덮어쓰고, 위 "바꾼 곳" 두 줄을 다시 넣은 뒤
`npm test` 로 확인합니다.
