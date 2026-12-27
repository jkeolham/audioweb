# AudioWeb STT 리뷰 개선 (유리, 검증 윤아)

기준: main@87bd084. 후보 11개 전부 검토, 전부 근거 있어 수정.

1. play() AudioContext 재사용(playCtx) + suspended resume, stop 예외 가드
2. decode용 AudioContext finally close
3. mono.buffer transfer 의도 주석(재생은 audio 버퍼, 재시도는 파일 재선택 재디코딩)
4. worker 오류 시 input value 초기화(같은 파일 재선택), worker terminate 후 재생성. done/no_speech/file_error도 초기화
5. store() 손상 JSON/비배열 허용(parseStoredList), 저장 실패·용량 초과 시 sttSaveError 안내(ko/en)
6. parse() 깨진 줄은 이전 턴 연속 줄로, 첫 헤더 전 잡줄은 건너뜀. 개행 포함 텍스트 왕복 유지
7. splitTurns 적응형 임계값(창 피크 10퍼센타일 노이즈 플로어, 0.004~0.1 클램프). 명시 threshold 우선
8. 30초 초과 턴 stride_length_s=5
9. render() 포커스·캐럿 보존, 라벨 토글은 제자리 갱신
10. txt 다운로드 revokeObjectURL
11. logic.test.js 회귀 테스트 7건 추가, npm test 23건 통과

미확인: 실브라우저 재생/모델 추론(윤아 검증), stride 실효는 긴 턴 실측 필요.
운영 반영 없음.
