# 실시간 믹서 화면 구현 계획

> **작업하는 에이전트에게:** 이 계획은 superpowers:subagent-driven-development 또는 superpowers:executing-plans로 작업 하나씩 진행한다. 단계는 체크박스(`- [ ]`)로 표시한다.

상태: 사용자 확인 전 (코드 없음)

**목표:** 스트림덱 키와 항상 같은 값을 보여 주는 믹서 화면을 플러그인 안에 만들고, 원하면 TOPPING 앱이 켜지지 않게 막는다.

**구조:** 믹서 값은 지금처럼 `E2x2Connection.state` 한 벌뿐이다. 플러그인이 `http://127.0.0.1:8756`에 화면을 띄우고, 화면은 SSE로 값을 받고 `POST /command`로 바꾼다. 마지막 값은 플러그인이 파일에 저장했다가 시작할 때 장치에 보낸다.

**쓰는 것:** Node 24 기본 모듈(`http`, `fs`, `child_process`), TypeScript 6, `node --test`, 틀 없는 HTML/CSS/JS.

**설계:** [2026-12-19-mixer-screen-design.md](../specs/2026-12-19-mixer-screen-design.md), 시안: [2026-12-19-mixer-screen-mockup.html](../specs/2026-12-19-mixer-screen-mockup.html)

## 쉽게 말하면

| 순서 | 만드는 것 | 끝나면 되는 일 |
|---|---|---|
| 1 | 값 기억하기 | 플러그인이 마지막 값을 기억했다가 다시 보낸다 |
| 2 | 토핑 앱 막기 | 앱이 켜지면 닫고 값을 되돌린다 (기본 꺼짐) |
| 3 | 조작 검사 | 화면에서 온 잘못된 조작을 거른다 |
| 4 | 화면 서버 | 이 컴퓨터에서만 열리는 주소가 생긴다 |
| 5 | 믹서 화면 | 브라우저와 OBS 독에서 조작한다 |
| 6 | 화면 여는 키 | 스트림덱 키로 화면을 연다 |
| 7 | 실제 장치 확인 | 사용자와 함께 소리와 값을 확인한다 |
| 8 | 설명서 | README와 매뉴얼 3개 언어 |

설계의 순서에서 '토핑 앱 막기'만 앞으로 옮겼다. 화면과 서버가 앱 상태를 쓰기 때문이다.

## 공통 규칙

- 새 라이브러리를 넣지 않는다.
- 브랜치 `feat/mixer-screen`에서 작업한다. 커밋 전에 매번 `git branch --show-current`로 확인한다 (다른 세션이 브랜치를 바꾼 적이 있다). 푸시, 버전 올리기, 릴리스는 하지 않는다.
- `release/` 폴더는 건드리지 않는다.
- 자동 테스트는 `C:\Program Files\TOPPING Pro`, 실제 레지스트리, 실제 프로세스, 실제 장치를 건드리지 않는다. 전부 가짜로 바꿔 넣는다.
- 장치 확인에서 48V를 켜지 않는다. USB 드라이버를 바꾸지 않는다.
- 주기적으로 도는 코드에서 `execFileSync`를 쓰지 않는다. 키의 미터가 멈춘다.
- 주소 `127.0.0.1`, 기본 번호 `8756`. 번호가 쓰이고 있어도 다른 번호로 옮기지 않는다.
- 자동 저장 1초, 값 묶음 30 ms, 미터 68 ms, 앱 확인 1초.
- 볼륨 범위 -∞, -60 ~ +12 dB. 디지털 게인 0 ~ +20 dB.
- 화면 글자는 한국어, 영어, 일본어. TOPPING 앱의 코드, 그림, 모양은 가져오지 않는다.
- 각 작업은 `npm test`가 전부 통과해야 끝난다.

## 특히 조심할 것

1. **막은 앱이 파일을 다시 쓰는 경우.** 앱은 켜지고 1초 안에 작업 공간 파일을 다시 쓴다 (2026-12-20 18:40:01 시작, 18:40:02 기록). 막는 동안에는 이 변경을 따라가지 않아야 한다. → 작업 1, 2
2. **스트림덱이 꺼진 동안 앱만 쓴 경우.** 자동 저장이 더 오래된 값이다. 그대로 보내면 소리가 갑자기 커질 수 있으므로, 더 최근 파일을 쓴다. → 작업 1
3. **L과 R 볼륨이 다른 채널을 화면에서 끄는 경우.** 둘을 같은 값으로 만들면 한쪽이 갑자기 커진다. 차이를 지킨다. → 작업 3
4. **자동 저장 파일이 깨진 경우.** 다른 사본, 그다음 작업 공간 파일로 넘어간다. 반쯤 읽힌 값을 보내지 않는다. → 작업 1
5. **다른 웹사이트가 주소로 조작을 보내는 경우.** 거절한다. 48V는 주소가 맞아도 `confirm`이 없으면 켜지 않는다. → 작업 3, 4

---

### 작업 1: 값 기억하기

**파일**
- 만들기: `src/state/autosave.ts`, `test/autosave.test.mjs`
- 고치기: `src/connection.ts`, `test/connection.test.mjs`, `src/actions/workspace-spec.ts`, `src/actions/workspace.ts`, `src/plugin.ts`

**내놓는 것**
```ts
// src/state/autosave.ts
export function parseSaved(json: string): MixerState | undefined
export type Autosave = {
	load(): { state: MixerState; savedAt: number } | undefined   // savedAt = 파일 수정 시각(ms)
	start(): void
	flush(force?: boolean): void   // force: 값이 그대로여도 다시 써서 수정 시각을 올린다
	stop(): void                   // 남은 것을 저장하고 끝낸다
}
export function autosave(conn: Pick<E2x2Connection, 'state' | 'loaded' | 'rev' | 'onChange'>, files: string[], deps?): Autosave

// src/connection.ts 에 추가
rev: number                        // 믹서 값이 바뀔 때만 1씩 는다. 미터로는 늘지 않는다
workspaceName?: string             // 마지막으로 불러온 작업 공간 (키와 화면이 같이 쓴다)
resend(): void                     // 지금 값 전체를 장치에 다시 보낸다
// ConnectionDeps 에 추가
appRunning?: () => boolean         // 시작할 때 한 번만 묻는다. 알 수 없으면 true
saved?: () => { state: MixerState; savedAt: number } | undefined
workspaceSavedAt?: () => number | undefined
followApp?: () => boolean          // false면 작업 공간 파일의 변경을 무시한다. 기본 true
```

**시작할 때의 규칙**

| 토핑 앱 | 자동 저장 | 쓰는 값 | 장치에 보내나 |
|---|---|---|---|
| 켜짐 | 상관없음 | 작업 공간 파일 (지금과 같음) | 아니요 |
| 꺼짐 | 작업 공간 파일보다 최근 | 자동 저장 | 네, 전체 |
| 꺼짐 | 없음, 깨짐, 더 오래됨 | 작업 공간 파일 | 네, 전체 |

- [ ] **1. 실패하는 테스트 쓰기.** 기존 `setup`에는 `appRunning: () => true`를 넣어 지금 테스트의 뜻을 지킨다.

```js
test('start with the app closed sends the autosaved state', ...)
// saved.state: out12.volL = 1000, savedAt 200, workspaceSavedAt 100
// → conn.state.outputs.out12.volL === 1000, port.written.length === stateReports(conn.state).length
test('a workspace file newer than the autosave wins', ...)      // savedAt 100, workspaceSavedAt 200 → 파일의 값
test('start with the app running reads the workspace and sends nothing', ...)  // written.length === 0
test('workspace changes are ignored while followApp is false', ...)  // watched(다른 값) → state와 written 그대로
test('changes made while disconnected are not replayed', ...)
// 끊긴 채 volL을 2000, 이어서 0으로 바꾸고 다시 연결 → 보낸 것 중 2000이 없고, 마지막 값은 0
test('rev moves on update, loadState and a device button, not on meters', ...)

test('saves one second after the last change, into every file', ...)
test('a meter does not cause a save', ...)
test('a broken first copy falls back to the second', ...)
test('parseSaved refuses a missing section, a wrong type and three mixes', ...)   // undefined
test('parseSaved limits volumes to +12 dB and gains to +20 dB', ...)
test('nothing is saved before a workspace is loaded', ...)
```

- [ ] **2. 실패 확인.** `npm test` → 새 테스트만 실패.
- [ ] **3. `autosave.ts` 만들기.** 파일은 `backupFiles(uuid)`와 같은 두 폴더의 `mixer-state.json`. `settings-backup.ts`처럼 임시 파일에 쓰고 이름을 바꾼다. `parseSaved`는 `emptyState()`를 본으로 이름과 종류를 끝까지 비교한다. 소스 번호는 `SOURCES`에 있는 것만 받는다.
- [ ] **4. `connection.ts` 고치기.** 연결이 없으면 `send()`는 쌓지 않고 버린다 (다시 연결되면 어차피 전체를 보낸다). `loadWorkspace`가 `workspaceName`을 적고, `WorkspaceAction.loaded`는 없앤다.
- [ ] **5. `plugin.ts`에 연결.** 종료할 때 `autosave.stop()`을 `connection.stop()`보다 먼저 부른다.
- [ ] **6. `npm test` 전부 통과 확인 후 커밋.** `feat: keep the last mixer values and send them at start`

### 작업 2: 토핑 앱 막기

**파일**
- 만들기: `src/workspace/app-block.ts`, `src/workspace/run-entry.ts`, `test/app-block.test.mjs`
- 고치기: `src/workspace/app.ts` (`kill`, 비동기 `isRunning` 내보내기), `src/actions/app-restart.ts`, `src/actions/workspace.ts`, `src/plugin.ts`

**내놓는 것**
```ts
export type BlockState = 'off' | 'ask' | 'blocking' | 'allowed'
export class AppGuard {
	start(): Promise<void>; stop(): void
	status(): { running: boolean; block: BlockState; closedAt?: number; error?: 'kill-failed' | 'run-entry' }
	blocking(): boolean            // followApp = () => !guard.blocking()
	enable(): Promise<void>; disable(): Promise<void>
	allow(): void; resume(): void  // 잠깐 허용, 다시 막기
	closeApp(): Promise<void>      // 앱 끄기, 그리고 'ask'에 대한 "닫기"
	watch(on: boolean): void       // 화면이 열려 있는 동안 앱 상태를 확인한다
	onChange(cb: () => void): () => void
}
// src/workspace/run-entry.ts
export type RunEntry = { kind: 'String' | 'ExpandString'; value: string }
export type RunStore = { read(): Promise<RunEntry | undefined>; write(e: RunEntry): Promise<void>; remove(): Promise<void> }
```

**상태가 바뀌는 규칙**

| 지금 | 일어난 일 | 다음 |
|---|---|---|
| `off` | 켜기, 앱 꺼짐 / 켜짐 | `blocking` / `ask` |
| 시작할 때 옵션 켜짐 | 앱 꺼짐 / 켜짐 | `blocking` / `ask` |
| `ask` | 닫기 / 그대로 두기 / 앱이 스스로 꺼짐 | `blocking` / `allowed` / `blocking` |
| `blocking` | 앱이 보임 | 닫고, 전체 값을 다시 보내고, `flush(true)`. 계속 `blocking` |
| `blocking` | 잠깐 허용 | `allowed` |
| `allowed` | 다시 막기 / 앱이 5번 연속 안 보임 | `blocking` |
| 아무 상태 | 끄기 | `off`, 자동 시작 되돌리기 |

5번(5초)을 기다리는 이유: 앱이 꺼지며 쓴 파일을 따라갈 시간을 주고, 다시 켜기 키로 앱이 잠깐 꺼진 것을 종료로 보지 않으려고.

- [ ] **1. 실패하는 테스트 쓰기.** 가짜 프로세스, 가짜 `RunStore`, 가짜 시계를 쓴다.

```js
test('blocking: the app is killed, then the state is resent and saved', ...)  // 순서 ['kill', 'resend', 'flush']
test('turning it on while the app runs asks first', ...)        // 'ask', kill 0번
test('the plugin starting while the app runs asks first', ...)  // 'ask', kill 0번
test('an allowed app is never killed, however long it runs', ...)   // 1시간 → kill 0번
test('a restart of the app while allowed stays allowed', ...)       // 4번 안 보였다가 다시 보임
test('blocking returns after the allowed app is gone for 5 checks', ...)
test('the autostart value is stored before it is removed', ...) // 저장 실패 → remove 0번, 'off' 유지, error 'run-entry'
test('turning it off puts the same value and kind back', ...)
test('turning it off keeps a value the app made again', ...)    // 이미 있으면 덮어쓰지 않는다
test('an autostart value made again while blocking is removed again', ...)
test('no autostart value: turning it off creates none', ...)
test('checks never overlap and stop when off and no screen is open', ...)
test('a failed kill is reported and logged once', ...)
test('restart key while blocking: no launch, no file written, alert', ...)
test('save and load keys while blocking do their work without launching the app', ...)
```

- [ ] **2. 실패 확인 후 만들기.** 옵션과 보관한 자동 시작 값은 작업 1과 같은 두 폴더의 `app-block.json`. 앱 확인은 `tasklist`를 비동기로 부르고, 앞의 것이 끝나야 다음을 부른다.
- [ ] **3. `run-entry.ts`.** PowerShell로 `ToppingPro` 값 하나만 다룬다. 값은 명령 글자에 끼워 넣지 않고 환경 변수로 넘기고, 출력은 UTF-8로 받는다 (한글 경로). 읽을 때 환경 변수를 풀지 않는다.
- [ ] **4. 키 고치기.** 막는 동안 다시 켜기 키는 `showAlert()`와 `APP BLOCKED` 표시만 한다. 저장·불러오기 키는 `restartApp`만 건너뛴다.
- [ ] **5. `npm test` 통과 후 커밋.** `feat: option to keep the TOPPING app closed`

### 작업 3: 조작 검사와 화면에 보낼 값

**파일:** 만들기 `src/web/commands.ts`, `src/web/view.ts`, `test/web-commands.test.mjs`

**내놓는 것**
```ts
export type Result = { ok: true } | { ok: false; status: 400 | 409 | 500; error: string }
export function runCommand(body: unknown, deps: { conn: E2x2Connection; guard: AppGuard; dir: string }): Promise<Result>
export function stateView(conn: E2x2Connection, guard: AppGuard, language: 'ko' | 'en' | 'ja'): object
export function meterLevels(conn: E2x2Connection): (number | null)[]   // 소리 6줄, 출력 3개, 루프백 3개의 L/R. null = 무음
```

**조작 (이 밖의 것은 400 `bad-command`)**

| `op` | 나머지 값 |
|---|---|
| `vol` | `kind`, `mix`, `channel`, `db` (`null` = 무음) |
| `gain` | `input`, `db` |
| `mute` | `kind`, `mix`, `channel`, `side`, `on` |
| `solo`, `phase`, `link` | `mix`, `channel`, `side`, `on` |
| `pan` | `mix`, `channel`, `side`, `value` (-100 ~ 100) |
| `input` | `input`, `option` (`p48v` `inst` `mon` `phase` `mute`), `on`, `confirm` |
| `source` | `target`, `source` |
| `room` | `button` (`gain` `hp` `trs` `aux`), `on` |
| `workspace` | `action` (`load` `save`), `name`, `overwrite` |
| `app` | `action` (`close` `block` `unblock` `allow` `resume`) |

이름과 범위는 이미 있는 `targetOf`, `volSpec`, `gainSpec`, `muteSpec`, `soloSpec`, `linkSpec`, `panSpec`, `outputRoomSpec`을 그대로 써서 키와 똑같이 움직이게 한다. `on`은 참/거짓만 받는다. 뒤집기(toggle)는 없다.

- [ ] **1. 실패하는 테스트 쓰기.**

```js
test('vol sets both sides when they are equal', ...)
test('vol keeps the difference between L and R', ...)    // L 0 dB, R -6 dB, db -10 → -10, -16
test('vol keeps a silent side silent', ...)              // L 0 dB, R 무음, db -10 → -10, 무음
test('vol over +12 dB, NaN and text are refused', ...)   // 400, 값 그대로
test('48V on without confirm is refused', ...)           // 409 'confirm', 보낸 것 없음
test('48V off needs no confirm', ...)
test('OTG has no 48V, INST or monitor', ...)             // 400
test('disconnected: every mixer command is refused', ...) // 409 'offline', 값 그대로
test('not loaded: only workspace load works', ...)       // 409 'not-loaded'
test('saving over an existing workspace needs overwrite', ...)  // 409 'exists'
test('the open workspace can be saved only while the app is closed', ...)
test('a name with a path in it is refused', ...)         // '..\\x'
test('__proto__ and unknown names are refused', ...)
test('stateView sends silence as null and never Infinity', ...)
```

- [ ] **2. 만들기.** 저장은 키의 기본값처럼 장치에도 기록한다 (`store = true`). `saveWorkspace`의 `restart` 자리에는 '앱이 꺼져 있음'을 넘긴다.
- [ ] **3. `npm test` 통과 후 커밋.** `feat: checked commands for the mixer screen`

### 작업 4: 화면 서버

**파일**
- 만들기: `src/web/server.ts`, `test/web-server.test.mjs`
- 고치기: `src/plugin.ts`

**내놓는 것**
```ts
export class MixerServer {
	constructor(deps: { conn; guard; dir: string; pageDir: string; language: () => 'ko' | 'en' | 'ja' })
	listen(port: number): void       // 번호가 바뀌면 닫고 다시 연다
	close(): void
	status(): { port: number; state: 'starting' | 'on' | 'port-busy' }
	onChange(cb: () => void): () => void
}
```
- `GET /`, `/mixer.css`, `/mixer.js`, `/i18n.js`: 정해 둔 네 파일만. 주소를 파일 경로로 바꾸지 않는다.
- `GET /events`: `state`, `meters`, `workspaces` 세 가지. 연결하면 세 가지를 바로 한 번 보낸다.
- `POST /command`: 본문 4 KB까지.

- [ ] **1. 실패하는 테스트 쓰기.** 0번 포트로 실제 서버를 띄워 요청한다.

```js
test('listens on 127.0.0.1 only', ...)
test('a foreign Host is refused', ...)                 // 403 (DNS 바꿔치기)
test('a command needs our Origin', ...)                // 없음, 'null', 다른 사이트 → 403
test('a command must be application/json', ...)        // text/plain → 415
test('events from another site are refused', ...)      // 403
test('no answer carries Access-Control-Allow-Origin', ...)
test('the page cannot be framed', ...)                 // CSP frame-ancestors 'none'
test('a body over 4 KB is refused', ...)               // 413
test('/../manifest.json is not served', ...)           // 404
test('five changes within 30 ms send one state event with the last value', ...)
test('meters alone send no state event', ...)
test('a key change reaches an open screen', ...)       // conn.update → state 이벤트
test('a busy port is reported and tried again', ...)   // 'port-busy' → 비면 'on'
test('a screen that stops reading gets no more meters', ...)   // 밀린 양 64 KB 초과
test('closing the last screen stops the meter timer and guard.watch', ...)
```

- [ ] **2. 만들기.** 허용하는 `Host`와 `Origin`은 `127.0.0.1:<번호>`와 `localhost:<번호>`. 번호가 쓰이고 있으면 3초마다 다시 시도한다.
- [ ] **3. `plugin.ts`에 연결.** 번호는 전역 설정 `mixerPort`(1024 ~ 65535, 아니면 8756). 언어는 전역 설정 `language`, `auto`면 스트림덱 언어. 서버가 실패해도 키는 그대로 동작해야 한다.
- [ ] **4. `npm test` 통과 후 커밋.** `feat: local server for the mixer screen`

### 작업 5: 믹서 화면

**파일**
- 만들기: `com.haeunga0822.topping-e2x2.sdPlugin/mixer/` 안의 `index.html`, `mixer.css`, `mixer.js`, `i18n.js`, 그리고 `test/mixer-page.test.mjs`

frontend-design 스킬을 쓰고, 모양은 확인받은 시안을 따른다.

- [ ] **1. 실패하는 테스트 쓰기.** `mixer.js`의 값 다루는 함수는 화면 없이 부를 수 있게 내보낸다.

```js
test('every text has Korean, English and Japanese', ...)
test('a control being dragged ignores values from the plugin', ...)
test('300 ms after the last send it takes the plugin value again', ...)
test('a drag sends at most one command per 30 ms, and always the last value', ...)
test('typed dB: "-12", "+3.5", "-inf" and "-∞" are read; "abc" is not', ...)
```

- [ ] **2. 시안을 실제 값으로 잇기.** Mix 표, 입력, 출력과 루프백, 작업 공간, 좁은 화면의 Mix 탭.
- [ ] **3. 칸 자세히.** Pan, LINK, 솔로, 위상, L/R 따로 음소거, dB 직접 입력. 두 번 누르면 0 dB.
- [ ] **4. 안전 장치.** 48V는 4초 안에 다시 눌러야 켜진다. 장치나 플러그인과 끊기면 흐려지고 조작이 막힌다. 소스 고르는 칸에 "볼륨이 달라질 수 있음"을 적는다. 거절된 조작은 이유를 알리고 원래 값으로 돌아간다.
- [ ] **5. 토핑 앱 알림.**
  - 앱이 켜져 있으면 "TOPPING 앱이 켜져 있어 값이 어긋날 수 있습니다"와 앱 끄기 버튼.
  - 막기 스위치. 켤 때 설계의 펌웨어 경고를 그대로 보이고, "플러그인을 지우기 전에 이 옵션을 먼저 끄세요. 그래야 자동 시작이 되돌아옵니다."를 덧붙인다.
  - `ask`면 닫기 / 그대로 두기. 닫은 뒤에는 "토핑 앱을 닫았습니다"와 잠깐 허용.
  - 앱을 닫는 버튼에는 "앱에서 저장하지 않은 변경은 사라집니다"를 적는다.
- [ ] **6. 눈으로 확인.** 가짜 장치로 서버를 띄워 1280, 900, 380 px 너비와 세 언어를 본다. 키보드만으로 모든 조작이 되는지, 콘솔 오류가 없는지 확인한다.
- [ ] **7. `npm test` 통과 후 커밋.** `feat: mixer screen`

### 작업 6: 믹서 화면 열기 키

**파일**
- 만들기: `src/actions/mixer-screen.ts`, `<플러그인>/ui/mixer-screen.html`, `test/mixer-screen.test.mjs`
- 고치기: `manifest.json`, `ko.json`, `ja.json`, `src/render/keys.ts`, `src/plugin.ts`, `ui/common.js`

- [ ] **1. 실패하는 테스트 쓰기.**

```js
test('pressing opens http://127.0.0.1:<port>/', ...)
test('a busy port shows PORT IN USE and alerts instead of opening', ...)
test('a waiting question shows CHECK APP', ...)   // guard 'ask'
```

- [ ] **2. 만들기.** UUID `com.haeunga0822.topping-e2x2.mixer-screen`, 이름은 영어 `Open mixer screen`, 한국어 `믹서 화면 열기`, 일본어 `ミキサー画面を開く`. `streamDeck.system.openUrl`로 연다. 설정에는 번호 칸 하나와 OBS 독에 넣을 주소. 장치가 끊겨 있어도 화면은 열린다.
- [ ] **3. 커밋.** `npm test`(번역 검사 포함)와 `streamdeck validate` 통과 후 `feat: key that opens the mixer screen`

### 작업 7: 실제 장치로 확인

자동 테스트로 알 수 없는 것만 본다. 토핑 앱을 켜거나 닫기 전, 전원을 껐다 켜기 전에는 사용자에게 먼저 묻는다.

- [ ] **1. 설치.** `npm run bundle`, 플러그인 폴더 복사, 이 플러그인의 node만 다시 시작, 시작 시각과 파일 해시 확인. 새 키 때문에 스트림덱 프로그램은 사용자가 한 번 다시 켠다.
- [ ] **2. 양쪽 맞춤.** 키로 바꾸면 화면이, 화면에서 바꾸면 키와 출력 미터가 따라온다. 작은 음(-40 dB)으로 잰다.
- [ ] **3. 저장하지 않은 값이 돌아오는지.** 화면에서 `Out 1/2`를 장치에 저장된 값보다 6 dB 낮추고 저장하지 않은 채 전원을 껐다 켠다. 낮춘 값으로 돌아오면 플러그인이 다시 보낸 것이다. 2026-12-20 사전 확인에서는 두 값이 같아 구분하지 못했다.
- [ ] **4. 플러그인만 다시 시작.** 값이 그대로이고 소리가 커지지 않는다.
- [ ] **5. 토핑 앱 막기.** 켠 뒤 앱을 실행한다. 닫히는지, 값이 그대로인지, 잠깐 허용한 앱이 남는지, 끄면 `ToppingPro` 자동 시작 값이 원래와 같은지 본다. 레지스트리는 Claude 셸이 아니라 앱의 터미널에서 읽는다.
- [ ] **6. 자원.** 화면을 닫았을 때와 열었을 때, 막기를 켰을 때의 CPU를 30초씩 잰다. 다른 작업과 동시에 하지 않는다. 키의 미터가 느려지면 실패다.
- [ ] **7. OBS 독.** 사용자의 OBS에 주소를 넣어 좁은 화면을 확인한다.

### 작업 8: 설명서

**파일:** `README.md`, `README.en.md`, `README.ja.md`, `docs/manual/manual.{ko,en,ja}.html`과 PDF 3개, `docs/usb-protocol.md`, `ui/common.js`

- [ ] **1. README와 매뉴얼.** 화면 여는 법, OBS 독에 넣는 법, 값의 주인, 토핑 앱 막기와 펌웨어 주의, 지우기 전에 막기 끄기, 번호가 겹칠 때. 화면 사진은 실제 화면으로 찍는다.
- [ ] **2. 권장 사용법.** 설정 화면의 안내에 믹서 화면을 넣는다. "토핑 앱과는 실시간 연동이 되지 않는다"는 그대로 둔다.
- [ ] **3. `usb-protocol.md`.** `11 01 = 1` 없이도 소리와 미터가 돌아온다는 2026-12-20 결과를 적는다.
- [ ] **4. PDF 다시 만들기.** 세 파일을 그림으로 바꿔 글자와 줄 넘침을 확인한다 (Noto Sans KR).
- [ ] **5. 커밋.** `docs: mixer screen`. 버전 번호와 릴리스는 사용자가 정한다.

## 설계와 맞춰 보기

| 설계 | 작업 |
|---|---|
| 화면 구성, 좁은 화면, 3개 언어 | 5 |
| 48V 확인, 끊김, 소스 안내 | 3, 5 |
| 값의 주인, 자동 저장 | 1 |
| 토핑 앱 막기 전체 | 2, 5 |
| 서버, 조작 검사, 다른 사이트 막기 | 3, 4 |
| 화면 여는 키, 번호 설정 | 4, 6 |
| 매뉴얼과 README | 8 |
| '실패로 볼 것' 네 가지 | 1, 2, 4 테스트와 7 |
