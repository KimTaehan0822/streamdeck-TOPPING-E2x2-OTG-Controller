import assert from 'node:assert/strict'
import test from 'node:test'
import { meterInput, meterView, volSpec } from '../dist/actions/fader-spec.js'
import { renderButtonFader, renderSourceKey, renderToggleKey, renderValueKey, renderValueStrip, renderVuStrip } from '../dist/render/keys.js'
import { SHARED_DESIGNS, DIAL_ONLY } from '../dist/render/meters/index.js'
import { textWidth } from '../dist/render/svg.js'
import { emptyState } from '../dist/state/mixer-state.js'
import { setLabels } from '../dist/state/labels.js'

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
/** Every text of a drawing with the box it fills. */
function texts(svg) {
	return [...svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)" font-family="([^"]+)" font-size="([\d.]+)"[^>]*text-anchor="(\w+)"[^>]*>([^<]*)</g)].map(([, x, y, font, size, anchor, raw]) => {
		const text = unescape(raw)
		const w = textWidth(text, font === 'Malgun Gothic' ? size / 0.82 : Number(size))
		const left = x - (anchor === 'end' ? w : anchor === 'middle' ? w / 2 : 0)
		return { text, left, right: left + w, y: Number(y), size: Number(size) }
	})
}

test('long Mix and channel names stay on the key and never run into each other', (t) => {
	t.after(() => setLabels())
	const s = emptyState()
	const none = new Map()
	const wrong = []
	for (const mix of ['아주 긴 방송용 믹스 이름입니다', 'WWWWWWWWWWWWWWWWWWWW', '방송 <1> & "2"']) {
		setLabels({ names: { 'mix.0': mix, 'sound.pb12': '송출 컴퓨터 소리 전체입니다' }, hidden: [] })
		const v = volSpec({ mix: 0, channel: 'pb12' })
		const [view, input] = [meterView(v, s, none, false), meterInput(v, s, none, false)]
		const svgs = {
			vuStrip: renderVuStrip(view),
			top: renderButtonFader(view, 'top'),
			left: renderButtonFader(view, 'left'),
			value: renderValueKey({ mix: 0, name: v.name, value: '0.0 dB', overlay: 'none' }),
			valueStrip: renderValueStrip({ mix: 0, name: v.name, value: 'C', bar: 0.5, overlay: 'none' }),
			toggle: renderToggleKey({ title: 'MUTE', mix: 0, label: v.name, on: true, color: 'red', overlay: 'none' }),
			source: renderSourceKey({ target: '헤드폰/스피커', source: mix, sourceMix: 0, overlay: 'none' }),
		}
		for (const [name, d] of Object.entries(SHARED_DESIGNS)) Object.assign(svgs, { [`${name} strip`]: d.strip(input), [`${name} top`]: d.pair(input, 'top'), [`${name} left`]: d.pair(input, 'left'), [`${name} key`]: d.key({ title: v.name, badge: input.badge, value: '0.0 dB', meter: input, overlay: 'none' }) })
		for (const [name, d] of Object.entries(DIAL_ONLY)) svgs[`${name} strip`] = d.strip(input)
		for (const [name, svg] of Object.entries(svgs)) {
			const width = Number(/width="(\d+)"/.exec(svg)[1])
			const all = texts(svg).filter((x) => /\p{L}/u.test(x.text)) // two keys share one drawing, so a scale number may lie on the other key
			assert.ok(all.length, name)
			for (const a of all) {
				if (a.left < -0.5 || a.right > width + 0.5) wrong.push(`${name}: "${a.text}" ${a.left.toFixed(1)}..${a.right.toFixed(1)} of ${width}`)
				for (const b of all) if (a !== b && Math.abs(a.y - b.y) < Math.min(a.size, b.size) * 0.7) if (a.right > b.left + 1.5 && b.right > a.left + 1.5) wrong.push(`${name}: "${a.text}" meets "${b.text}"`)
			}
		}
	}
	assert.deepEqual(wrong, [])
})
