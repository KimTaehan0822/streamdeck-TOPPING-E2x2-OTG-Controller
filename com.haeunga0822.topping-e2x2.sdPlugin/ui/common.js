// Shared Property Inspector code. Every PI loads sdpi-components.js, then this file.
// It puts the sync limitation and the recommended workflow at the top of the screen, then the Language choice,
// and translates the screen (see TEXT below).
const NOTICE = `
<style>
	body { font-family: "Segoe UI", "Yu Gothic UI", "Malgun Gothic", sans-serif; }
	.value { display: flex; align-items: center; min-height: 28px; color: #d8d8d8; font-size: 9pt; user-select: text; }
	.notice { margin: 4px 0 12px; padding: 8px 10px; border-left: 3px solid #e2b23a; background: #2d2d2d; color: #d8d8d8; font-size: 9pt; line-height: 1.4; }
	.notice b { color: #e2b23a; }
	.notice details { margin-top: 6px; }
	.notice summary { cursor: pointer; color: #e2b23a; font-weight: 600; text-decoration: underline; text-underline-offset: 2px; user-select: none; }
	.notice summary:hover { color: #ffd36a; }
	.notice h4 { margin: 10px 0 4px; color: #f0f0f0; font-size: 9pt; }
	.notice ol { margin: 6px 0 0; padding-left: 18px; }
	.notice.danger { border-left-color: #e5483e; }
	.notice.danger b, .notice.danger summary { color: #e5483e; }
	details.meter > summary { cursor: pointer; color: #969696; font-size: 9pt; padding: 4px 0 10px; user-select: none; }
	details.meter > summary:hover, details.meter > summary:focus-visible { color: #d8d8d8; }
	.notice.danger details { margin-top: 0; }
	.notice.danger details > span { display: block; margin-top: 6px; }
</style>
<div class="notice">
	<b>Heads up:</b> <span>values changed from Stream Deck are not shown in the TOPPING app, and the app can overwrite them (it goes back to the values it remembers when you change the Mix view or restart it).</span>
	<details><summary>Recommended workflow</summary>
	<h4>Way 1: the official TOPPING app together with the plugin</h4>
	<b>(Important) This Stream Deck plugin and the TOPPING Control Center app do not sync with each other in real time.</b> <span>After a change you have to save it yourself.</span>
	<ol>
		<li><span>Changed values in the TOPPING app? Save the workspace in the app. Only then does the plugin read the new values.</span></li>
		<li><span>Changed values on Stream Deck or the mixer screen? Press a TOPPING app restart key in "Match TOPPING app settings" mode. A Save key does it too while "Restart the TOPPING app to match" is on.</span> <b>The TOPPING app closes and opens again for 2-3 seconds, and changes not saved in the app are lost.</b></li>
		<li><span>Overwrote the wrong values? The restart key's "Undo to the previous version" mode puts back the version from before.</span></li>
	</ol>
	<h4>Way 2: only the plugin's mixer screen (TOPPING app closed)</h4>
	<span>The keys and the mixer screen show the same values in real time, and the last values are remembered without saving.</span>
	<ol>
		<li><span>Close the TOPPING app and press "Open mixer screen" below. If keys show SETUP, load a workspace at the top of the mixer screen.</span></li>
		<li><span>Turn off "Restart the TOPPING app to match" on your Save and Load keys. While it is on, pressing them starts the TOPPING app.</span></li>
		<li><span>To keep the app from starting by itself, turn on "Block the TOPPING app" on the mixer screen.</span> <b>Always press "Allow for now" before a firmware update.</b></li>
	</ol></details>
</div>
<sdpi-item label="Language"><sdpi-select setting="language" global default="auto">
<option value="auto">Same as Stream Deck</option><option value="en">English</option><option value="ko">한국어</option><option value="ja">日本語</option>
</sdpi-select></sdpi-item>
<sdpi-item label="Mixer screen"><sdpi-button id="open-mixer"><span>Open mixer screen</span></sdpi-button></sdpi-item>`
/** Address of the mixer screen; an unusable port means the default, as in portOf (src/web/server.ts). */
const mixerUrl = (port) => `http://127.0.0.1:${/^\d+$/.test(port ?? '') && port >= 1024 && port <= 65535 ? Number(port) : 8756}/`
// Shared by every key and rarely changed, so it goes under the key's own fields.
const METER_DESIGN = `
<details class="meter"><summary>Meter design</summary>
<sdpi-item label="Dials"><sdpi-select setting="meterStyle" global default="plugin">
<option value="plugin">Plugin (default)</option><option value="topping">Topping on Plate</option><option value="obs">On Air</option>
<option value="obs-wide">On Air Wide</option><option value="big">Big number</option><option value="vu">VU Needle Drop</option><option value="peak-vu">VU Needle Peak</option>
<option value="ring">Level Arc</option><option value="ring-clean">Level Arc Clean</option>
</sdpi-select></sdpi-item>
<sdpi-item label="Buttons"><sdpi-select setting="meterStyleKey" global default="same">
<option value="same">Same as dials</option>
<option value="plugin">Plugin (default)</option><option value="topping">Topping on Plate</option><option value="obs">On Air</option>
<option value="obs-wide">On Air Wide</option><option value="big">Big number</option><option value="vu">VU Needle Drop</option><option value="peak-vu">VU Needle Peak</option>
</sdpi-select></sdpi-item>
<sdpi-item class="vu-only" style="display:none" label="VU 0 VU reference"><sdpi-select setting="vuReference" global default="-18">
<option value="-14">-14 dBFS</option><option value="-18">-18 dBFS</option><option value="-20">-20 dBFS</option>
</sdpi-select></sdpi-item>
<sdpi-item class="vu-only" style="display:none" label="VU peak offset (dB)"><sdpi-textfield setting="vuPeakOffset" global default="5" pattern="^[0-9]{1,2}([.][05])?$"></sdpi-textfield></sdpi-item>
<sdpi-item class="vu-only" style="display:none" label=""><span>VU Needle Drop only. The device sends peak levels, so this many dB is taken off. Adjust it to taste.</span></sdpi-item>
</details>`
document.body.insertAdjacentHTML('afterbegin', NOTICE)
document.getElementById('open-mixer').addEventListener('click', async () => {
	const client = SDPIComponents.streamDeckClient
	client.send('openUrl', { url: mixerUrl((await client.getGlobalSettings())?.mixerPort) })
})
document.getElementById('fields').insertAdjacentHTML('afterend', METER_DESIGN)
// The VU calibration fields show only while the VU needle is picked for the dials or the buttons ('same' follows the dials).
const meterChoice = { dial: 'plugin', key: 'same' }
function showVuFields() {
	const on = meterChoice.dial === 'vu' || meterChoice.key === 'vu' || (meterChoice.key === 'same' && meterChoice.dial === 'vu')
	for (const el of document.querySelectorAll('.vu-only')) el.style.display = on ? '' : 'none'
}
for (const [setting, part] of [['meterStyle', 'dial'], ['meterStyleKey', 'key']])
	document.querySelector(`[setting="${setting}"]`)?.addEventListener('valuechange', (e) => {
		meterChoice[part] = e.target.value
		showVuFields()
	})
SDPIComponents.streamDeckClient.getGlobalSettings().then((g) => {
	meterChoice.dial = g?.meterStyle ?? 'plugin'
	meterChoice.key = g?.meterStyleKey ?? 'same'
	showVuFields()
})
for (const s of document.querySelectorAll('sdpi-select')) s.append(...s.querySelectorAll('option'))

// Settings screen language. Pages keep writing English; every label, placeholder, option, summary, bold lead-in,
// list item and span is swapped through this table as it lands on the page. Text missing here stays English
// (device channel names such as "MIX A" or "Out 1/2" are meant to). [Korean, Japanese]
const TEXT = {
	'Heads up:': ['알아 두세요:', 'ご注意:'],
	'values changed from Stream Deck are not shown in the TOPPING app, and the app can overwrite them (it goes back to the values it remembers when you change the Mix view or restart it).': [
		'Stream Deck에서 바꾼 값은 TOPPING 앱 화면에 보이지 않으며, 앱이 그 값을 다시 덮어쓸 수 있습니다. 앱에서 Mix 화면을 바꾸거나 앱을 다시 켜면, 앱이 기억하던 값으로 되돌아갑니다.',
		'Stream Deck で変更した値は TOPPING アプリの画面には表示されず、アプリに上書きされることがあります。アプリで Mix の画面を切り替えたり、アプリを再起動したりすると、アプリが覚えている値に戻ります。',
	],
	'Same as Stream Deck': ['Stream Deck과 같게', 'Stream Deck と同じ'],
	'Meter design': ['미터 디자인', 'メーターデザイン'],
	Dials: ['다이얼', 'ダイヤル'],
	Buttons: ['버튼', 'ボタン'],
	'Same as dials': ['다이얼과 같게', 'ダイヤルと同じ'],
	'Plugin (default)': ['플러그인 기본', 'プラグイン標準'],
	'Topping on Plate': ['Topping on Plate (플레이트)', 'Topping on Plate (プレート)'],
	'On Air': ['On Air (방송)', 'On Air (放送)'],
	'On Air Wide': ['On Air Wide (방송 와이드)', 'On Air Wide (放送ワイド)'],
	'Big number': ['큰 dB 숫자', '大きな dB 表示'],
	'VU Needle Drop': ['VU Needle Drop (VU 바늘)', 'VU Needle Drop (VU 針)'],
	'VU Needle Peak': ['VU Needle Peak (피크 바늘)', 'VU Needle Peak (ピーク針)'],
	'Level Arc': ['Level Arc (원형 게이지, 다이얼 전용)', 'Level Arc (円形ゲージ、ダイヤル専用)'],
	'Level Arc Clean': ['Level Arc Clean (눈금 없는 원형 게이지, 다이얼 전용)', 'Level Arc Clean (目盛りなし円形ゲージ、ダイヤル専用)'],
	'VU 0 VU reference': ['VU 0 VU 기준', 'VU 0 VU 基準'],
	'VU peak offset (dB)': ['VU 피크 보정 (dB)', 'VU ピーク補正 (dB)'],
	'VU Needle Drop only. The device sends peak levels, so this many dB is taken off. Adjust it to taste.': [
		'VU 바늘에만 적용됩니다. 장치가 피크 값을 보내므로 이만큼 뺍니다. 취향에 맞게 조정하세요.',
		'VU 針にのみ適用されます。デバイスはピーク値を送るため、この分を差し引きます。好みに合わせて調整してください。',
	],
	'Follow an output (the Mix it plays now)': ['출력이 듣는 Mix 따라가기', '出力が鳴らしている Mix に追従'],
	'Also move in': ['같이 움직일 Mix', '一緒に動かす Mix'],
	'Output to follow': ['따라갈 출력', '追従する出力'],
	'⚠ The Mix can change: the sound can suddenly get louder': ['⚠ Mix가 바뀌면 소리가 갑자기 커질 수 있습니다', '⚠ Mix が変わると音が急に大きくなることがあります'],
	'when this output switches to another Mix, the key acts on that Mix instead. Each Mix has its own levels, so the sound can suddenly get louder. Turn the volume down before switching, and listen with care. If the output plays something other than a Mix, the key shows NOT A MIX and does nothing.': [
		'이 출력이 다른 Mix로 바뀌면 이 키도 그 Mix를 조절합니다. Mix마다 볼륨이 달라 소리가 갑자기 커질 수 있습니다. 바꾸기 전에 볼륨을 낮추고, 들을 때 주의하세요. 출력이 Mix가 아닌 소리를 내보내고 있으면 키에 NOT A MIX가 뜨고 아무것도 하지 않습니다.',
		'この出力が別の Mix に切り替わると、キーもその Mix を操作します。Mix ごとに音量が違うため、音が急に大きくなることがあります。切り替える前に音量を下げ、聞くときは注意してください。出力が Mix 以外を鳴らしているときは、キーに NOT A MIX と表示され、何もしません。',
	],
	'Recommended workflow': ['권장 사용법', 'おすすめの手順'],
	'(Important) This Stream Deck plugin and the TOPPING Control Center app do not sync with each other in real time.': ['(중요) 스트림덱 플러그인과 토핑 컨트롤 센터 앱은 서로 실시간 연동이 되지 않습니다.', '(重要) Stream Deck プラグインと TOPPING Control Center アプリは、お互いにリアルタイムでは連動しません。'],
	'The TOPPING app closes and opens again for 2-3 seconds, and changes not saved in the app are lost.': [
		'이때 TOPPING 앱이 2~3초 꺼졌다 다시 켜지고, 앱에서 바꾸고 저장하지 않은 값은 사라집니다.',
		'このとき TOPPING アプリが 2〜3 秒止まってから起動し直し、アプリで変えて保存していない値は失われます。',
	],
	'Overwrote the wrong values? The restart key\'s "Undo to the previous version" mode puts back the version from before.': [
		'잘못 덮어썼다면 다시 켜기 키의 "직전으로 되돌리기" 모드로 바로 전 값을 되살립니다.',
		'間違えて上書きしたときは、再起動キーの「直前に戻す」モードで直前の値に戻せます。',
	],
	'Way 1: the official TOPPING app together with the plugin': [
		'방법 1: TOPPING 공식 앱과 플러그인을 함께 쓰기',
		'方法 1: TOPPING 公式アプリとプラグインを一緒に使う',
	],
	'After a change you have to save it yourself.': [
		'값을 바꾼 뒤에는 직접 저장해야 합니다.',
		'値を変えたら、自分で保存する必要があります。',
	],
	'Changed values in the TOPPING app? Save the workspace in the app. Only then does the plugin read the new values.': [
		'TOPPING 앱에서 바꿨다면 앱에서 작업 공간을 저장하세요. 저장해야 플러그인이 새 값을 읽습니다.',
		'TOPPING アプリで変えたときは、アプリでワークスペースを保存してください。保存するとプラグインが新しい値を読みます。',
	],
	'Changed values on Stream Deck or the mixer screen? Press a TOPPING app restart key in "Match TOPPING app settings" mode. A Save key does it too while "Restart the TOPPING app to match" is on.': [
		'스트림덱이나 믹서 화면에서 바꿨다면 "토핑 앱 다시 켜기" 키를 "토핑앱 설정 맞추기" 모드로 누르세요. 저장 키도 "토핑 앱 다시 켜서 맞추기"가 켜져 있으면 같은 일을 합니다.',
		'Stream Deck やミキサー画面で変えたときは、「TOPPING アプリ再起動」キーを「TOPPINGアプリの設定を合わせる」モードで押してください。保存キーも「TOPPINGアプリを再起動して合わせる」がオンなら同じことをします。',
	],
	'Way 2: only the plugin\'s mixer screen (TOPPING app closed)': [
		'방법 2: 플러그인의 믹서 화면만 쓰기 (TOPPING 앱은 끄기)',
		'方法 2: プラグインのミキサー画面だけを使う (TOPPING アプリは閉じる)',
	],
	'The keys and the mixer screen show the same values in real time, and the last values are remembered without saving.': [
		'키와 믹서 화면이 실시간으로 같은 값을 보여 주고, 저장을 누르지 않아도 마지막 값을 기억합니다.',
		'キーとミキサー画面がリアルタイムで同じ値を表示し、保存しなくても最後の値を覚えています。',
	],
	'Close the TOPPING app and press "Open mixer screen" below. If keys show SETUP, load a workspace at the top of the mixer screen.': [
		'TOPPING 앱을 끄고 아래의 "믹서 화면 열기"를 누르세요. 키에 SETUP이 뜨면 믹서 화면 위쪽에서 작업 공간을 불러오세요.',
		'TOPPING アプリを閉じ、下の「ミキサー画面を開く」を押してください。キーに SETUP と出たら、ミキサー画面の上でワークスペースを読み込んでください。',
	],
	'Turn off "Restart the TOPPING app to match" on your Save and Load keys. While it is on, pressing them starts the TOPPING app.': [
		'저장·불러오기 키의 "토핑 앱 다시 켜서 맞추기"를 끄세요. 켜 두면 키를 누를 때 TOPPING 앱이 켜집니다.',
		'保存・読み込みキーの「TOPPINGアプリを再起動して合わせる」をオフにしてください。オンのままだと、キーを押したときに TOPPING アプリが起動します。',
	],
	'To keep the app from starting by itself, turn on "Block the TOPPING app" on the mixer screen.': [
		'앱이 저절로 켜지지 않게 하려면 믹서 화면의 "토핑 앱 막기"를 켜세요.',
		'アプリが自動で起動しないようにするには、ミキサー画面の「TOPPING アプリをブロック」をオンにします。',
	],
	'Always press "Allow for now" before a firmware update.': [
		'펌웨어를 업데이트하기 전에는 반드시 "잠깐 허용"을 누르세요.',
		'ファームウェアを更新する前に、必ず「一時的に許可」を押してください。',
	],
	'48V phantom power:': ['48V 팬텀 전원:', '48V ファンタム電源:'],
	'it can damage ribbon and some dynamic microphones, and it can pop speakers. Turn it on only with a condenser microphone connected, and turn the monitor level down first. The plugin sends it to the device straight away.': [
		'리본 마이크와 일부 다이내믹 마이크가 망가질 수 있고, 스피커에서 큰 "퍽" 소리가 날 수 있습니다. 콘덴서 마이크를 연결했을 때만 켜고, 켜기 전에 모니터 볼륨을 먼저 낮추세요. 플러그인은 이 설정을 장치에 바로 보냅니다.',
		'リボンマイクや一部のダイナミックマイクが壊れることがあり、スピーカーから大きなポップ音が出ることがあります。コンデンサーマイクを接続しているときだけオンにし、先にモニターの音量を下げてください。プラグインはこの設定をすぐにデバイスへ送ります。',
	],
	'Cannot save:': ['저장할 수 없습니다:', '保存できません:'],
	'Note:': ['참고:', 'お知らせ:'],
	'Invalid name: use 1-60 characters without \\ / : * ? " < > | or "..".': [
		'이름이 올바르지 않습니다. 1~60자로 쓰고, \\ / : * ? " < > | 와 ".." 는 쓸 수 없습니다.',
		'名前が正しくありません。1〜60文字で、\\ / : * ? " < > | と ".." は使えません。',
	],
	'The workspace file was saved, but the device is not connected, so the values were not stored on it.': [
		'작업 공간 파일은 저장했지만 장치가 연결되어 있지 않아 장치에는 기록하지 못했습니다.',
		'ワークスペースファイルは保存しましたが、デバイスが接続されていないため、デバイスには記録できませんでした。',
	],
	'The TOPPING app did not close, so it was not restarted.': ['TOPPING 앱이 닫히지 않아 다시 켜지 못했습니다.', 'TOPPING アプリが閉じなかったため、再起動できませんでした。'],
	'The TOPPING app is using this workspace. Pick another name.': ['TOPPING 앱이 이 작업 공간을 사용 중입니다. 다른 이름을 고르세요.', 'TOPPING アプリがこのワークスペースを使用中です。別の名前にしてください。'],
	'A workspace with this name exists. Pressing the key replaces it and keeps the old file as .E2X2_OTG_<name>.TPwork.bak.': [
		'같은 이름의 작업 공간이 이미 있습니다. 키를 누르면 덮어쓰고, 원래 파일은 .E2X2_OTG_<이름>.TPwork.bak 으로 남깁니다.',
		'同じ名前のワークスペースがすでにあります。キーを押すと上書きし、元のファイルは .E2X2_OTG_<名前>.TPwork.bak として残します。',
	],
	'No workspace is loaded yet. Open one in the TOPPING app or press a Workspace load key.': [
		'아직 불러온 작업 공간이 없습니다. TOPPING 앱에서 작업 공간을 열거나 Workspace 불러오기 키를 누르세요.',
		'まだワークスペースが読み込まれていません。TOPPING アプリでワークスペースを開くか、Workspace 読み込みキーを押してください。',
	],
	'No workspace is open in the TOPPING app to use as a template.': [
		'TOPPING 앱에 열려 있는 작업 공간이 없어서, 바탕(템플릿)으로 쓸 수 없습니다.',
		'TOPPING アプリで開いているワークスペースがないため、テンプレートに使えません。',
	],
	'Opens the mixer screen in your browser. It shows the same values as the keys and changes them in real time.': [
		'브라우저로 믹서 화면을 엽니다. 키와 같은 값을 보여 주고, 바꾸면 실시간으로 함께 바뀝니다.',
		'ブラウザーでミキサー画面を開きます。キーと同じ値を表示し、変更はリアルタイムで反映されます。',
	],
	'To keep it in OBS, add this address as a custom browser dock. Change the port only if the key shows PORT IN USE, and then change it in OBS too. The address works on this computer only.': [
		'OBS 안에 두고 쓰려면 이 주소를 사용자 지정 브라우저 독에 넣으세요. 포트 번호는 키에 PORT IN USE가 보일 때만 바꾸고, 바꿨다면 OBS에 넣은 주소도 고치세요. 이 주소는 이 컴퓨터에서만 열립니다.',
		'OBS の中で使うには、このアドレスをカスタムブラウザドックに追加してください。ポート番号はキーに PORT IN USE と表示されたときだけ変更し、OBS のアドレスも直してください。このアドレスはこのパソコンでのみ開けます。',
	],
	'Mixer screen': ['믹서 화면', 'ミキサー画面'],
	'Open mixer screen': ['믹서 화면 열기', 'ミキサー画面を開く'],
	Port: ['포트 번호', 'ポート番号'],
	Address: ['주소', 'アドレス'],
	Language: ['언어', '言語'],
	Name: ['이름', '名前'],
	'Channel name': ['채널 이름', 'チャンネル名'],
	Select: ['선택', '選択'],
	'Select channel': ['채널 선택', 'チャンネルを選択'],
	Target: ['대상', '対象'],
	Channel: ['채널', 'チャンネル'],
	Side: ['좌/우', '左右'],
	'Mix channel': ['Mix 채널', 'Mix チャンネル'],
	Loopback: ['루프백', 'ループバック'],
	Output: ['출력', '出力'],
	Input: ['입력', '入力'],
	'Both (pair)': ['양쪽 (페어)', '両方 (ペア)'],
	'L only': ['L만', 'L のみ'],
	'R only': ['R만', 'R のみ'],
	Mode: ['모드', 'モード'],
	Step: ['단계 조절', 'ステップ調整'],
	Set: ['값으로 설정', '値に設定'],
	Role: ['키 역할', 'キーの役割'],
	'Top key (raises)': ['위 키 (올리기)', '上のキー (上げる)'],
	'Bottom key (lowers)': ['아래 키 (내리기)', '下のキー (下げる)'],
	'Left key (lowers)': ['왼쪽 키 (내리기)', '左のキー (下げる)'],
	'Right key (raises)': ['오른쪽 키 (올리기)', '右のキー (上げる)'],
	'Step (dB)': ['조절 단위 (dB)', '調整幅 (dB)'],
	'Step (dB, negative = down)': ['조절 단위 (dB, 음수 = 내리기)', '調整幅 (dB、負の数 = 下げる)'],
	'Step (%, negative = left)': ['조절 단위 (%, 음수 = 왼쪽)', '調整幅 (%、負の数 = 左)'],
	'Pan (-100 L .. 100 R)': ['팬 (-100 왼쪽 ~ 100 오른쪽)', 'パン (-100 左 ~ 100 右)'],
	'Level (dB, -60 or lower = silence, max +12)': ['볼륨 (dB, -60 이하 = 무음, 최대 +12)', '音量 (dB、-60 以下 = 無音、最大 +12)'],
	'Step per tick (dB)': ['한 칸당 (dB)', '1クリックごと (dB)'],
	'Step per tick (%)': ['한 칸당 (%)', '1クリックごと (%)'],
	'Gain (dB, 0 to +20)': ['게인 (dB, 0 ~ +20)', 'ゲイン (dB、0 〜 +20)'],
	'Cycle MIX A-D': ['MIX A~D 번갈아 선택', 'MIX A〜D を順に切り替え'],
	'Cycle chosen sources': ['고른 소스 안에서 번갈아 선택', '選んだソースを順に切り替え'],
	'Toggle between two': ['두 소스 사이 토글', '2つのソースを切り替え'],
	Sources: ['소스 목록', 'ソース'],
	'Source 1': ['소스 1', 'ソース 1'],
	'Source 2': ['소스 2', 'ソース 2'],
	Operation: ['동작', '動作'],
	Toggle: ['토글', 'トグル'],
	On: ['켜기', 'オン'],
	Off: ['끄기', 'オフ'],
	Option: ['옵션', 'オプション'],
	'Ø (phase invert)': ['Ø (위상 반전)', 'Ø (位相反転)'],
	Button: ['버튼', 'ボタン'],
	Gain: ['게인', 'ゲイン'],
	'Headphone gain': ['헤드폰 게인', 'ヘッドホンゲイン'],
	Press: ['누르기', '押す'],
	'Press + turn left': ['누른 채 왼쪽으로', '押しながら左に回す'],
	'Press + turn right': ['누른 채 오른쪽으로', '押しながら右に回す'],
	'Press actions': ['누르기 동작', '押したときの動作'],
	'Mute toggle': ['음소거 토글', 'ミュート切り替え'],
	'Mute on': ['음소거 켜기', 'ミュート オン'],
	'Mute off': ['음소거 끄기', 'ミュート オフ'],
	'Step level': ['볼륨 조절', '音量を調整'],
	'Recall level': ['지정 볼륨으로 복귀', '指定の音量に戻す'],
	'Recall level (dB)': ['복귀 볼륨 (dB)', '戻す音量 (dB)'],
	'e.g. -20 or 0': ['예: -20 또는 0', '例: -20 または 0'],
	'Touch tap mutes': ['화면 터치로 음소거', 'タッチでミュート'],
	'Also store on the device': ['장치에도 기록', 'デバイスにも記録'],
	'Restart the TOPPING app to match': ['토핑 앱 다시 켜서 맞추기', 'TOPPINGアプリを再起動して合わせる'],
	'Match TOPPING app settings': ['토핑앱 설정 맞추기', 'TOPPINGアプリの設定を合わせる'],
	'Restart TOPPING app': ['토핑앱 재실행', 'TOPPINGアプリを再起動'],
	'Undo to the previous version': ['직전으로 되돌리기', '直前に戻す'],
	'Puts back the version of the open workspace from before the last save, then restarts the TOPPING app with it. Press again to return to the newer version.': [
		'열린 작업 공간을 마지막 저장 바로 전 값으로 되돌린 뒤, 그 값으로 TOPPING 앱을 다시 켭니다. 한 번 더 누르면 새 값으로 돌아갑니다.',
		'開いているワークスペースを最後の保存の直前の値に戻し、その値で TOPPING アプリを再起動します。もう一度押すと新しい値に戻ります。',
	],
	'Overwrites the workspace:': ['작업 공간을 덮어씁니다:', 'ワークスペースを上書きします:'],
	'the values saved in the workspace the app has open are replaced by the Stream Deck values. Only the version just before is kept as a backup, and the "Undo to the previous version" mode can put it back.': [
		'앱이 열고 있는 작업 공간에 저장된 값이 스트림덱 값으로 바뀝니다. 바로 전 값 하나만 백업으로 남고, "직전으로 되돌리기" 모드로 되살릴 수 있습니다.',
		'アプリが開いているワークスペースに保存された値が Stream Deck の値に置き換わります。直前の値ひとつだけがバックアップとして残り、「直前に戻す」モードで元に戻せます。',
	],
	'No earlier version of this workspace is saved.': ['이 작업 공간의 이전 값이 저장되어 있지 않습니다.', 'このワークスペースの以前の値は保存されていません。'],
	'Saves the Stream Deck values into the workspace the TOPPING app has open, then restarts the app with it.': [
		'스트림덱 값을 TOPPING 앱이 열고 있는 작업 공간에 저장한 뒤, 그 작업 공간으로 앱을 다시 켭니다.',
		'Stream Deck の値を TOPPING アプリが開いているワークスペースに保存し、そのワークスペースでアプリを再起動します。',
	],
	'Restarts the TOPPING app without saving. The app sends its saved workspace to the device, and the keys follow it.': [
		'저장하지 않고 TOPPING 앱을 다시 켭니다. 앱이 저장된 작업 공간을 장치에 보내고, 키도 그 값을 따릅니다.',
		'保存せずに TOPPING アプリを再起動します。アプリが保存済みのワークスペースをデバイスに送り、キーもその値に従います。',
	],
	'No workspace is open in the TOPPING app to restart with.': ['다시 켤 때 쓸, TOPPING 앱에서 열린 작업 공간이 없습니다.', '再起動に使う、TOPPING アプリで開いているワークスペースがありません。'],
	Load: ['불러오기', '読み込み'],
	Save: ['저장', '保存'],
	Workspace: ['작업 공간', 'ワークスペース'],
	'New workspace name': ['새 작업 공간 이름', '新しいワークスペース名'],
	'e.g. Streaming': ['예: Streaming', '例: Streaming'],
	'New version available:': ['새 버전이 나왔어요:', '新しいバージョンがあります:'],
	'Open release page': ['릴리즈 페이지 열기', 'リリースページを開く'],
}
let language = 'en'
const tr = (en) => TEXT[en]?.[{ ko: 0, ja: 1 }[language]] ?? en

// The English original is kept in a data- attribute so switching back (or again) always starts from it.
function translate(root) {
	if (!(root instanceof Element)) return
	const all = (sel) => [...(root.matches(sel) ? [root] : []), ...root.querySelectorAll(sel)]
	for (const [attr, key] of [['label', 'enLabel'], ['placeholder', 'enPlaceholder']])
		for (const el of all(`[${attr}]`)) {
			const text = tr((el.dataset[key] ??= el.getAttribute(attr)))
			if (el.getAttribute(attr) === text) continue
			el.setAttribute(attr, text)
			el.requestUpdate?.() // sdpi elements already drawn keep the old text until asked to redraw
		}
	// sdpi-select reads option text only when options are added, so a changed list is re-added.
	const selects = new Set()
	for (const el of all('summary, span, option, b, li')) {
		// a list item holding its own span/b is translated through them: writing its whole text would wipe them out on the next pass
		if (el.childElementCount) continue
		const text = tr((el.dataset.enText ??= el.textContent))
		if (el.textContent === text) continue
		el.textContent = text
		selects.add(el.closest('sdpi-select'))
	}
	for (const s of selects) s?.append(...s.querySelectorAll('option'))
}
/** Text a script sets itself (the plugin's messages): remember the English, show it in the current language. */
function showText(el, en) {
	el.dataset.enText = en
	el.textContent = tr(en)
}
/** The Stream Deck app's own language: the "Same as Stream Deck" choice (and a first start) uses it. */
let appLanguage = 'en'
function setLanguage(value) {
	const pick = (v) => (Object.hasOwn({ en: 0, ko: 0, ja: 0 }, v) ? v : undefined)
	language = pick(value) ?? pick(appLanguage) ?? 'en'
	translate(document.body)
}
new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach(translate))).observe(document.body, { childList: true, subtree: true })
document.querySelector('[setting="language"]')?.addEventListener('valuechange', (e) => setLanguage(e.target.value))
Promise.all([SDPIComponents.streamDeckClient.getConnectionInfo().catch(() => undefined), SDPIComponents.streamDeckClient.getGlobalSettings()]).then(([c, g]) => {
	appLanguage = c?.info?.application?.language ?? 'en'
	setLanguage(g?.language)
})

/** Custom key name field (empty = the default name, shown as the placeholder). */
/** Mix choice with "Follow an output": the key then acts on the Mix that output plays now. `select` is the page's own field builder. */
function followMixHtml(s, select) {
	let html = select('mix', 'Mix', { 0: 'MIX A', 1: 'MIX B', 2: 'MIX C', 3: 'MIX D', follow: "Follow an output (the Mix it plays now)" }, 'default="0"')
	if (s.mix !== 'follow') return html
	return (
		html +
		select('follow', 'Output to follow', { out12: 'Out 1/2', mobile: 'Mobile Out', spdif: 'S/PDIF' }, 'default="out12"') +
		'<div class="notice danger"><details><summary>⚠ The Mix can change: the sound can suddenly get louder</summary><span>when this output switches to another Mix, the key acts on that Mix instead. Each Mix has its own levels, so the sound can suddenly get louder. Turn the volume down before switching, and listen with care. If the output plays something other than a Mix, the key shows NOT A MIX and does nothing.</span></details></div>'
	)
}
const nameField = (placeholder) =>
	`<sdpi-item label="Name"><sdpi-textfield setting="name" maxlength="24" placeholder="${placeholder || 'Channel name'}"></sdpi-textfield></sdpi-item>`

// Fields a page adds from script miss what sdpi picks up while the page loads: sdpi-select only sees options
// added after it is on the page, and saved settings only reach fields that existed at connect. Redo both.
async function initFields(root) {
	for (const s of root.querySelectorAll('sdpi-select, sdpi-checkbox-list')) s.append(...s.querySelectorAll('option'))
	await Promise.all([...root.querySelectorAll('[setting]')].map((e) => e.updateComplete))
	await SDPIComponents.streamDeckClient.getSettings()
}

// New-release notice at the bottom of every settings screen (ui/update-check.js).
UpdateCheck.mountPluginNotice('streamdeck-TOPPING-E2x2-OTG-Controller', { available: 'New version available:', open: 'Open release page' })
