# AURA — 음성으로 대화하는 개인 AI 비서

> 말을 걸면 듣고, 생각하고, 목소리로 답하는 개인 비서.
> 22,000개 파티클로 된 구체가 상태에 따라 색과 움직임을 바꾸고, 생각하는 동안에는 뇌 모양으로 모입니다.
> 대구 버스·지하철 실시간 정보와 일정 역산으로 "몇 시에 일어나서 몇 시에 나가야 하는지"까지 알려 줍니다.

<p align="center">
  <img src="docs/images/aura-orb-states.png" width="860" alt="AURA 상태별 화면 (대기·듣기·생각·말하기)">
</p>

<table>
  <tr>
    <td><img src="docs/images/route-hologram-desktop.png" alt="홀로그램 경로 카드"></td>
    <td><img src="docs/images/route-nav-preview.png" alt="3D 따라가기 모드"></td>
  </tr>
  <tr>
    <td align="center">경로를 물으면 구체가 작아지고 홀로그램 경로 카드가 투사됨</td>
    <td align="center">3D 따라가기 모드 (진행 방향이 위로 오는 홀로그램 바닥)</td>
  </tr>
</table>

---

## 주요 기능

| 기능 | 설명 |
|---|---|
| **음성 대화** | 마이크·스페이스바로 말하면 자동 인식 → Claude가 답변 → 자연스러운 한국어 음성으로 읽어 줌. 말하는 중에 마이크를 누르면 끊고 바로 듣기 |
| **살아 있는 3D 인터페이스** | 상태(대기·듣기·생각·말하기)마다 색·움직임이 바뀌는 파티클 구체. 생각하는 동안 뇌 모양으로 모핑, 마이크 크기와 실제 음성 파형에 반응 |
| **기억** | 대화 중 알게 된 사실(집 앞 정류장, 프로젝트, 마감 등)을 스스로 저장·수정·삭제하고 다음 대화에서 활용 |
| **대구 교통** | 버스 실시간 도착, 1·2·3호선 전체 열차 시각표, 환승 경로(반월당·명덕·청라언덕), 막차·중간 종착 열차 구분 |
| **경로 찾기** | 장소 이름·주소·현재 위치만으로 버스+지하철 경로 후보 검색, 홀로그램 카드와 지도로 표시 |
| **일정 역산 + 출발 안내** | 도착 시각에서 기상·준비·출발 시각을 거꾸로 계산하고, 출발 후에는 "937번 3분 후 · 2정거장 전", "내려서 바로 가야 해요" 같은 실시간 단계 카드 |
| **3D 따라가기** | 내 위치 화살표와 앞쪽 경로를 기울어진 홀로그램 바닥에 표시, 다음 할 일 음성 안내, 경로 이탈 경고, 미리 따라가기 재생 |

---

## 기술 스택

| 영역 | 기술 |
|---|---|
| **Frontend** | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4 |
| **3D·그래픽** | three.js — 직접 작성한 GLSL `ShaderMaterial`(모핑·파동·자기력선 흐름), `UnrealBloomPass`, CSS 3D transform(홀로그램 카드·따라가기 바닥), SVG |
| **음성 인식 (STT)** | Web Speech API `SpeechRecognition` (ko-KR) + Web Audio `AnalyserNode`(마이크 크기) |
| **음성 합성 (TTS)** | Google Cloud Text-to-Speech (Chirp 3 HD) → XTTS v2 로컬 서버(Python·FastAPI·PyTorch) → 브라우저 `speechSynthesis` 순서의 폴백 체인 |
| **AI** | Claude API (Anthropic SDK) Tool Use, 기본 모델 Claude Haiku |
| **Backend** | Next.js Route Handlers (Node.js), 파일 기반 JSON 저장소 · **Spring Boot 3.5 / Java 21** 에이전트 서버(JPA, H2, RestClient, Gradle) |
| **외부 API** | 대구광역시 버스정보시스템(공공데이터포털), ODsay LAB 대중교통 길찾기, Kakao Local·Kakao Maps, 브라우저 Geolocation |
| **데이터** | 대구교통공사 1·2·3호선 열차시각표 CSV, 역 구간정보 CSV → 빌드 스크립트로 JSON 변환해 내장 |

---

## 아키텍처

```mermaid
flowchart LR
    subgraph Browser["브라우저 (Next.js 클라이언트)"]
        MIC["🎙 SpeechRecognition<br/>+ AnalyserNode"]
        UI["three.js 파티클 구체<br/>홀로그램 경로 카드 · 3D 따라가기"]
        PLAY["Audio 재생<br/>+ 파형 분석"]
        GEO["Geolocation"]
    end

    subgraph Server["Next.js 서버 (Route Handlers)"]
        CHAT["/api/agent/chat<br/>Claude 도구 호출 루프"]
        TTS["/api/tts<br/>TTS 폴백 체인"]
        PLANS["/api/plans · /api/plans/live<br/>역산 · 실시간 진행"]
        STORE[("data/*.json<br/>기억 · 대화 · 일정 · 캐시")]
        METRO["1·2·3호선 시각표<br/>(내장 JSON)"]
    end

    subgraph External["외부 서비스"]
        CLAUDE["Claude API"]
        GTTS["Google Cloud TTS"]
        XTTS["XTTS v2 (로컬 Python)"]
        BIS["대구 BIS 버스 실시간"]
        ODSAY["ODsay 경로 검색"]
        KAKAO["Kakao Local · Maps"]
    end

    MIC -->|인식된 문장 + 위치| CHAT
    GEO --> CHAT
    CHAT <--> CLAUDE
    CHAT --> STORE
    CHAT --> METRO
    CHAT --> BIS
    CHAT --> ODSAY
    CHAT --> KAKAO
    CHAT -->|답변 + 경로 카드 데이터| UI
    UI -->|답변 문장| TTS
    TTS --> GTTS
    TTS -.실패 시.-> XTTS
    TTS -->|MP3| PLAY
    PLANS --> BIS
    PLANS --> METRO
    PLANS --> STORE
```

API 키는 모두 서버(`.env.local`)에만 있고 브라우저에는 노출되지 않습니다. 브라우저에 보이는 키는 도메인 제한이 걸린 Kakao Maps JavaScript 키 하나뿐입니다.

---

## 음성 동작 방식

### 한 번의 대화가 흐르는 순서

```mermaid
sequenceDiagram
    participant U as 사용자
    participant B as 브라우저
    participant S as Next.js 서버
    participant C as Claude API
    participant T as Google TTS

    U->>B: 말하기 (마이크 / 스페이스바)
    Note over B: LISTENING · 청록<br/>SpeechRecognition(ko-KR) 중간 결과 표시<br/>마이크 크기 → 구체 물결
    B->>S: POST /api/agent/chat {문장, 세션, 현재 위치}
    Note over B: THINKING · 보라<br/>구체가 뇌 모양으로 모핑
    S->>C: 시스템 프롬프트(시각·위치·기억·규칙) + 대화 기록
    loop 도구 호출 (최대 N회)
        C-->>S: tool_use (예: get_bus_arrivals)
        S->>S: 도구 실행 (BIS · 시각표 · ODsay …)
        S->>C: tool_result
    end
    C-->>S: 최종 답변
    S-->>B: {답변, 실행한 도구, 경로 카드 데이터}
    B->>S: POST /api/tts {답변}
    S->>T: 텍스트 → 음성
    T-->>S: MP3
    S-->>B: audio/mpeg
    Note over B: SPEAKING · 주황<br/>실제 파형 크기 → 구체 파동
    B->>U: 음성 재생
```

### 단계별 설명

**① 듣기 — 브라우저**
- Web Speech API의 `SpeechRecognition`(크롬은 `webkitSpeechRecognition`)으로 한국어를 인식합니다. 중간 결과는 화면에 바로 보이고, 말을 멈추면 자동으로 전송됩니다.
- 동시에 `getUserMedia` + `AnalyserNode`로 마이크 음량을 따로 측정해 셰이더 유니폼으로 넘깁니다. 크게 말할수록 구체 표면이 크게 물결칩니다.

**② 생각하기 — 서버 + Claude**
- 시스템 프롬프트에 현재 시각(KST), 현재 위치, 저장된 기억, 답변 규칙을 넣고 최근 대화와 함께 보냅니다.
- Claude가 필요한 도구를 고르면 서버가 실행해 결과를 돌려주고, 답이 나올 때까지 반복합니다(Tool Use 루프).
- 규칙 예: 짧게 말로 답하기, **실제로 호출하지 않은 조회를 했다고 말하지 않기**, 도구 결과에 없는 숫자를 만들지 않기.

**③ 말하기 — 서버 TTS + 브라우저 재생**
- 답변에서 마크다운 기호를 지우고 "AURA" → "아우라"처럼 읽기 좋게 바꿔 `/api/tts`로 보냅니다.
- 서버는 **Google Cloud TTS → XTTS v2(로컬) → CLOVA → 501** 순서로 시도하고, 성공한 엔진을 `X-TTS-Engine` 헤더로 알려 줍니다.
- 브라우저는 받은 오디오를 Web Audio로 재생하며 **실제 파형 크기**를 읽어 구체를 움직입니다. 서버 음성이 전부 실패하면 `speechSynthesis`로 대신 읽고, 이때는 음절 경계에 맞춘 가상 진폭으로 움직입니다.

### 상태별 연출

| 상태 | 색 | 구체 움직임 |
|---|---|---|
| STANDBY | 파랑·남색 | 숨 쉬듯 부풀었다 줄어듦, 자기력선 고리를 따라 점이 흐름 |
| LISTENING | 청록 | 마이크 크기만큼 표면이 물결침 |
| THINKING | 보라·자홍 | 뇌 모양으로 모핑, 앞뒤로 훑는 빛의 띠, 시냅스 발화 |
| SPEAKING | 주황·산호 | 중심에서 바깥으로 퍼지는 파동, 음성 파형에 반응 |

### 한국어 TTS를 위한 처리
- **숫자 읽기 변환**(XTTS용): `8:10` → "여덟 시 십 분", `937번 버스 3분 후` → "구백삼십칠 번 버스 삼 분 후", `2정거장` → "두 정거장" (고유어/한자어 수사 구분, 오후 시각, 퍼센트, 소수, 천 단위 쉼표)
- **같은 문장 캐시**: 반복되는 출발 안내 문장은 서버가 만들어 둔 음성을 바로 재생

---

## AI 에이전트

Claude Tool Use로 동작하며, 도구는 서버의 실제 함수와 1:1로 연결됩니다.

| 분류 | 도구 | 하는 일 |
|---|---|---|
| 기억 | `save_memory` `update_memory` `delete_memory` `search_memory` | 사용자 정보를 스스로 저장·수정·삭제·검색 |
| 지하철 | `get_subway_times` `plan_subway_trip` | 다음 열차·행선지·막차, 출발역→도착역(환승 포함) |
| 버스 | `find_bus_stop` `get_bus_arrivals` | 정류장 이름→ID, 실시간 도착 |
| 경로 | `search_route` | ODsay 경로 후보 + 홀로그램 카드 데이터 |
| 일정 | `save_route` `add_event` `list_events` `set_routine` | 자주 가는 경로 등록, 일정 역산, 준비 시간 설정 |

- 경로 도구가 실행되면 응답에 **화면용 구조화 데이터**(`RouteView`)가 함께 실려 프론트가 홀로그램 카드를 띄웁니다. 평소 대화에는 뜨지 않습니다.
- 위치 권한을 허용하면 현재 좌표가 대화에 함께 전달되어 "여기서 계명대 가는 길"이 바로 동작합니다. 좌표는 저장하지 않습니다.

---

## 교통 · 출발 안내

### 지하철: API 대신 전체 시각표 내장
- 대구교통공사 열차시각표 CSV(열 하나가 열차 한 대)를 빌드 스크립트로 변환해 **열차별 역별 도착·출발 시각**을 내장했습니다.
- 그래서 "도착역까지 실제로 가는 열차만", "그 열차의 시각표상 도착 시각", "행선지별 막차", "중간 종착 열차는 타지 말 것"을 API 호출 없이 계산합니다.
- 환승은 첫 구간 열차마다 환승역 도착 + 환승 시간 이후 첫 열차를 이어 붙여 **최종 도착이 빠른 순**으로 고릅니다.
- **검증**: 홈페이지 각역 첫차·막차 PDF와 자동 대조 — 1호선 213개, 2호선 154개, 3호선 120개, **총 487개 값 전부 일치**.

### 일정 역산과 실시간 진행
1. 도착 시각에서 거꾸로: 도보 → (지하철이면 도착 시각 전 마지막 열차) → 승강장 여유 → 버스 대기 여유 → 준비 시간 → **기상 시각**
2. 출발 후에는 20초마다 현재 단계를 다시 계산: 버스는 BIS 실시간 도착으로, 지하철은 시각표로, 위치가 정류장·역 반경 안에 들어오면 자동으로 다음 단계
3. 놓치면 다음 차 기준으로 재계산하고 지각 여부를 경고

### 경로 찾기와 지도
- 장소 이름·주소는 Kakao Local로 좌표화(현재 위치 근처 우선). "계명대"처럼 역 이름과 같은 장소는 "역"이라고 말했을 때만 역으로 처리하고, 비슷한 장소가 여럿이면 AURA가 확인합니다.
- ODsay 응답의 버스 정류장 `localStationID`(`DGB7021025700`)를 대구 BIS 정류소 ID(`7021025700`)로 변환해 **검색한 경로가 그대로 실시간 안내에 연결**됩니다.
- 무료 하루 30회 제한 → 같은 출발·도착은 7일 캐시, 오늘 사용량 표시, 실시간 안내에는 호출하지 않음.

---

## 문제 해결 기록

| 문제 | 원인 | 해결 |
|---|---|---|
| 지하철 시간표를 서버에서 못 받음 | 대구교통공사 API가 서버 요청에 봇 차단 페이지를 응답 | 우회하지 않고 공식 CSV 시각표를 내장, PDF와 자동 대조 스크립트로 정확도 검증 |
| 2호선 휴일 시각표 방향이 뒤섞임 | 원본 CSV 하선 파일의 휴일 행이 `(상)`으로 잘못 표기 | 파일 단위 방향을 다수결로 판정해 변환 시 보정 |
| AI가 조회하지 않고 "조회했다"고 답함 | 가벼운 모델의 환각 | 시스템 프롬프트에 정직성 규칙 추가, 도구 실패 원인을 결과에 명시 |
| "○○역 가는 길"에 지하철만 추천 | 도구 설명이 "역 → 지하철 도구"로 읽힘 | 길 묻기는 버스+지하철 경로 도구가 기본이 되도록 도구 설명·프롬프트 재설계 |
| 로컬 음성 복제(XTTS)가 느리고 발음이 어색 | CPU 추론, 한국어 숫자 읽기 미지원 | 숫자→한글 읽기 변환, 속도·temperature 튜닝 후 Google TTS를 1순위로 두는 폴백 체인으로 전환 |
| 홀로그램 카드 안 내비 오버레이가 잘림 | CSS 3D transform 조상이 `position: fixed`를 가둠 | React Portal로 `body`에 렌더 |

---

## 프로젝트 구조

```
aura-assistant/                 Next.js 앱 (메인)
├─ app/
│  ├─ page.tsx                  메인 화면: 구체, 마이크, 대화 패널, 경로 카드
│  ├─ plans/  trip/[id]/        일정·경로 관리, 실시간 출발 안내 카드
│  └─ api/                      agent/chat · tts · plans · plans/live · plans/search · where · memories
├─ components/aura/
│  ├─ scene.tsx  brain.ts       three.js 장면, 셰이더, 뇌·구체 포인트 생성
│  ├─ route-sheet.tsx           홀로그램 경로 카드
│  ├─ route-map.tsx             카드 안 지도 (Kakao Maps / SVG 폴백)
│  └─ route-nav.tsx             3D 따라가기 모드
├─ lib/
│  ├─ voice.ts  tts-client.ts   STT·TTS·파형 분석
│  ├─ bus.ts  location.ts       React ↔ 3D 공유 상태, 위치 스토어
│  └─ server/
│     ├─ agent.ts               Claude 도구 호출 루프, 시스템 프롬프트
│     ├─ route-view.ts          경로 → 지금 출발 기준 타임라인
│     ├─ plans/                 역산(planner) · 실시간 진행(live) · 저장(store)
│     └─ transit/               지하철 시각표·환승 · 버스 · ODsay · Kakao
├─ scripts/                     CSV → JSON 변환, PDF 대조 검증
└─ tts-server/                  XTTS v2 로컬 음성 서버 (Python, FastAPI)

aura-server/                    Spring Boot 3.5 · Java 21 에이전트 서버 (대화·기억)
```

---

## 실행 방법

```bash
cd aura-assistant
npm install
cp .env.example .env.local     # 키 입력
npm run dev                    # http://localhost:3000
```

| 환경 변수 | 용도 | 없으면 |
|---|---|---|
| `ANTHROPIC_API_KEY` | Claude 대화 | 데모 모드(대본 응답) |
| `GOOGLE_TTS_API_KEY` | 음성 답변 | XTTS → 브라우저 음성 |
| `DATA_GO_KR_KEY` | 대구 버스 실시간 | 버스 기능 비활성 |
| `ODSAY_API_KEY` | 경로 찾기 | 경로를 직접 입력 |
| `KAKAO_REST_KEY` | 장소 이름·주소 → 좌표 | 정류장·역 이름만 인식 |
| `NEXT_PUBLIC_KAKAO_JS_KEY` | 카드 안 지도 | SVG 홀로그램 경로도 |

- 음성 인식은 크롬·엣지에서 `localhost` 또는 HTTPS로 열어야 동작합니다.
- Spring Boot 서버는 `aura-server/README.md` 참고 (`./gradlew bootRun`).

---

## 앞으로

- **출발 도우미 분리**: 교통·일정 기능을 전담 서비스로 분리하고 `TransitProvider` 인터페이스로 지역 확장
- **모바일 앱화**: Capacitor로 감싸 화면이 꺼져도 기상·출발 알림과 백그라운드 위치 추적
- **응답 속도**: 답변을 문장 단위로 스트리밍해 첫 문장부터 바로 읽기
- **보안**: Spring Security 기반 로그인, 위치 데이터 최소 저장

---

## 데이터 출처 · 라이선스

- 버스 정보: 공공데이터포털 「대구광역시_대구버스정보시스템」
- 지하철 시각표·역 구간정보: 대구교통공사 공공데이터
- 경로 검색: ODsay LAB · 장소 검색·지도: Kakao
- XTTS v2 모델은 Coqui Public Model License(비상업 용도)로, 이 프로젝트에서는 개인용 선택 기능으로만 사용합니다.