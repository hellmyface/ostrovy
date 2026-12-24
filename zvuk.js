'use strict';
// Звук гри в браузері. Грає сама сторінка, а не рушій: розпаковує записи браузер, тож гра не запинається.
// Короткі звуки лежать одним файлом (sfx.bin), музика, шуми місць і голос - окремими; довге береться з мережі, коли знадобилось.
// Кличе це ui/sound_web.gd. Список записів (sounds.json) робить tools/sounds.py: назва -> [секунди, звідки, скільки] або [секунди, файл].
window.Zvuk = (() => {
	const LEAD = 1105 / 44100;                  // стільки тиші дописує на початку запису стискання mp3
	const KEEP = 260;                           // скільки секунд розпакованого звуку тримаємо в пам'яті
	const list = {}, buses = {}, layers = {}, ready = new Map();
	let ctx = null, bundle = null, root = '', load = null, silent = false, master = null;

	function open(words, folder, loader) {
		Object.assign(list, words); root = folder; load = loader;
		const Kind = window.AudioContext || window.webkitAudioContext;
		if (!Kind) return;
		ctx = new Kind();
		const limit = ctx.createDynamicsCompressor();      // кілька ударів разом не хриплять
		limit.threshold.value = -4; limit.knee.value = 0; limit.ratio.value = 20; limit.attack.value = 0.002; limit.release.value = 0.12;
		master = ctx.createGain(); master.gain.value = 0.9;
		master.connect(limit); limit.connect(ctx.destination);
		for (const name of ['Music', 'World', 'Effects']) {
			const gain = ctx.createGain(); let last = gain;
			if (name !== 'Effects') {                         // крізь цей фільтр світ глухне, коли герой ледь живий
				last = ctx.createBiquadFilter(); last.type = 'lowpass'; last.frequency.value = 20500; gain.connect(last);
			}
			last.connect(master); buses[name] = { gain, filter: last === gain ? null : last };
		}
		for (const what of ['touchend', 'mousedown', 'keydown']) document.addEventListener(what, wake, { capture: true, passive: true });
		document.addEventListener('visibilitychange', () => { document.hidden ? ctx.suspend() : ctx.resume(); });
	}

	// браузер дозволяє звук лише після дотику; після дзвінка чи блокування екрана його теж треба будити
	function wake() { if (ctx && ctx.state !== 'running' && !document.hidden) ctx.resume(); }

	function fade(param, to, seconds) {
		const now = ctx.currentTime, from = param.value;
		param.cancelScheduledValues(now); param.setValueAtTime(from, now); param.linearRampToValueAtTime(to, now + Math.max(0.01, seconds));
	}

	function take(name) {
		if (ready.has(name)) { const old = ready.get(name); ready.delete(name); ready.set(name, old); return old; }
		const [, from, size] = list[name];
		if (size && !bundle) bundle = load(root + 'sfx.bin');
		const bytes = size ? bundle.then((all) => all.slice(from, from + size)) : load(root + from);
		const made = bytes.then((some) => new Promise((good, bad) => ctx.decodeAudioData(some, good, bad)));
		made.catch(() => { ready.delete(name); if (size) bundle = null; });
		ready.set(name, made);
		let sum = 0; for (const key of ready.keys()) sum += list[key][0];
		for (const key of [...ready.keys()]) {
			if (sum <= KEEP) break;
			if (key !== name && !Object.values(layers).some((layer) => layer.now && layer.now.name === key)) { sum -= list[key][0]; ready.delete(key); }
		}
		return made;
	}

	// одні браузери самі відкидають дописану тишу, інші ні: видно з довжини
	const lead = (name, sound) => (sound.duration - list[name][0] < 0.012 ? 0 : LEAD);

	function one(name, gain, rate, wait, pan, bus) {
		if (!ctx || ctx.state !== 'running' || silent || !list[name]) return;
		const when = ctx.currentTime + wait;
		take(name).then((sound) => {
			const source = ctx.createBufferSource(), loud = ctx.createGain(); let last = loud;
			source.buffer = sound; source.playbackRate.value = rate; loud.gain.value = gain; source.connect(loud);
			if (pan && ctx.createStereoPanner) { last = ctx.createStereoPanner(); last.pan.value = pan; loud.connect(last); }
			last.connect(buses[bus].gain);
			source.start(Math.max(when, ctx.currentTime), lead(name, sound), list[name][0]);
		}).catch(() => {});
	}

	const place = (now) => ((ctx.currentTime - now.began + now.from) % list[now.name][0]);

	// зациклений шар: старий запис стихає, новий наростає. same - продовжити з того самого такту
	function layer(key, name, gain, out, into, same, bus, again) {
		if (!ctx) return;
		const here = layers[key] || (layers[key] = { now: null, wish: 0 }), wish = ++here.wish;
		const hush = () => {
			const old = here.now; here.now = null;
			if (old) { fade(old.loud.gain, 0, out); try { old.source.stop(ctx.currentTime + out + 0.05); } catch (e) { /* вже стих */ } }
		};
		if (!name || !list[name]) { hush(); return; }
		take(name).then((sound) => {
			if (here.wish !== wish) return;
			const from = same && here.now ? place(here.now) : 0, first = lead(name, sound), long = list[name][0];
			hush();
			const source = ctx.createBufferSource(), loud = ctx.createGain();
			source.buffer = sound; source.loop = again; source.loopStart = first; source.loopEnd = Math.min(sound.duration, first + long);
			loud.gain.value = 0; source.connect(loud); loud.connect(buses[bus].gain);
			source.start(0, first + from % long); fade(loud.gain, gain, into);
			here.now = { name, source, loud, from: from % long, began: ctx.currentTime };
		}).catch(() => { if (here.wish === wish) hush(); });
	}

	return {
		open, one, layer, wake,
		warm: () => { if (ctx && !bundle) { bundle = load(root + 'sfx.bin'); bundle.catch(() => { bundle = null; }); } },
		names: () => JSON.stringify(Object.fromEntries(Object.entries(list).map(([name, row]) => [name, row[0]]))),
		volume: (key, gain, seconds) => { const here = layers[key]; if (here && here.now) fade(here.now.loud.gain, gain, seconds); },
		bus: (name, level, seconds) => { if (buses[name]) fade(buses[name].gain.gain, level, seconds); },
		dull: (hertz, seconds) => { for (const name of ['Music', 'World']) if (buses[name]) fade(buses[name].filter.frequency, hertz, seconds); },
		mute: (on) => { silent = on; if (master) fade(master.gain, on ? 0 : 0.9, 0.08); },
		state: () => (ctx ? `${ctx.state} ${ctx.sampleRate} ` : 'немає ') + Object.entries(layers).map(([key, here]) => key + '=' + (here.now ? here.now.name : '-')).join(' ') + ' розпаковано ' + ready.size,
	};
})();
