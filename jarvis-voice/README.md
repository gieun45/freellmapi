# Jarvis Voice — 전화 + 핸즈프리 음성

자비스가 **나에게 전화를 걸고**, 통화 중이든 컴퓨터 앞이든 **버튼 없이 말만 하면 대답**하게 해 주는 작은 서버입니다.
Python 표준 라이브러리만 씁니다 (설치할 패키지 없음, Python 3.10+).

두뇌는 OpenAI 호환 API라면 무엇이든 됩니다. 이 저장소의 freellmapi(`http://localhost:3001/v1`), Ollama(`http://localhost:11434/v1`), OpenJarvis 앞단 등.

## 1. 버튼 없이 대화하기 (브라우저)

```bash
cd jarvis-voice
cp .env.example .env        # LLM_BASE_URL / LLM_API_KEY 채우기
python -m jarvis_voice serve
```

`http://127.0.0.1:8765` 를 열고 가운데 원을 **처음 한 번만** 누르세요 (브라우저가 마이크 허락을 받으려면 한 번의 클릭이 꼭 필요합니다).
그 다음부터는 계속 듣고 있다가, 말을 멈추면 알아서 답하고, 답한 뒤 다시 듣습니다. 다음에 페이지를 열면 자동으로 다시 켜집니다.

- **음성 인식 엔진**
  - 브라우저: Chrome / Edge / Safari 내장 인식. 설정 없이 바로 됩니다.
  - 서버 STT: 소리 크기로 말의 시작과 끝을 감지(VAD)해서 `/v1/audio/transcriptions` 로 보냅니다. Firefox 포함 모든 브라우저. freellmapi에 Groq/OpenAI 같은 Whisper 지원 키가 있어야 합니다.
- **"자비스"라고 부를 때만 대답**: 켜 두면 TV나 옆 사람 말에는 반응하지 않습니다. 한 번 부르면 20초 동안은 이름 없이 이어서 말해도 됩니다.
- 자비스가 말하는 동안에는 듣기를 잠시 멈춰서 자기 목소리에 대답하지 않습니다.

## 2. 자비스가 나에게 전화하기 (Twilio)

전화망에 연결하려면 Twilio 계정과 번호가 필요합니다 (유료, 체험 계정은 인증한 번호로만 전화 가능).

1. [Twilio](https://www.twilio.com) 가입 → 음성 가능한 번호 구매 → Account SID / Auth Token 복사.
2. 한국 번호로 걸려면 Console › Voice › Settings › **Geo permissions** 에서 South Korea 허용.
3. 전화 웹훅 포트(8766)를 인터넷에 공개합니다. 예:
   ```bash
   cloudflared tunnel --url http://127.0.0.1:8766
   ```
   나온 `https://...trycloudflare.com` 주소를 `.env` 의 `PUBLIC_BASE_URL` 에 넣습니다.
   **8765(음성 페이지)는 공개하지 마세요.** 8766은 Twilio 서명이 맞는 요청만 받습니다.
4. `.env` 에 `TWILIO_*`, `OWNER_PHONE_NUMBER` 를 채우고 `python -m jarvis_voice serve` 재시작.
5. 테스트:
   ```bash
   python -m jarvis_voice call "보스, 내일 광고 집행을 진행할까요?" --force
   ```
   받으면 자비스가 그 말로 시작하고, 이후엔 **키패드 없이 말로** 대화합니다. "끊어", "그만", "바이" 라고 하면 인사하고 끊습니다.

**내가 자비스에게 전화하기**: Twilio 번호의 Voice 설정 › "A call comes in" 웹훅을 `PUBLIC_BASE_URL/twilio/voice` (POST)로 지정하세요. `OWNER_PHONE_NUMBER` 에서 온 전화만 받습니다.

### 다른 작업에서 전화 걸기

다른 스크립트(아침 브리핑, 결제 감시 등)가 "이건 사람이 꼭 확인해야 한다"고 판단하면:

```bash
python -m jarvis_voice call "신규 광고 예산 50만원 승인이 필요합니다."
# 또는 실행 중인 서버에
curl -X POST http://127.0.0.1:8765/api/call -H 'Content-Type: application/json' \
     -d '{"reason":"신규 광고 예산 승인이 필요합니다."}'
```

`--force` 없이 부르면 하루 최대 `MAX_CALLS_PER_DAY` 번, 최소 `MIN_MINUTES_BETWEEN_CALLS` 분 간격만 허용해서, 영상처럼 "정말 필요할 때 한 번만" 전화합니다.

## 구조

| 파일 | 역할 |
| --- | --- |
| `jarvis_voice/server.py` | 음성 페이지 + API (8765, localhost 전용), Twilio 웹훅 (8766, 서명 검증) |
| `jarvis_voice/phone.py` | 전화 걸기, TwiML (`<Gather input="speech">`), 서명 검증, 전화 횟수 제한 |
| `jarvis_voice/llm.py` | OpenAI 호환 채팅/STT 호출, 세션별 대화 기록 |
| `web/index.html` | 핸즈프리 음성 화면 |

## 테스트

```bash
python -m pytest -q tests
```
