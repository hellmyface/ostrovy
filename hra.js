'use strict';
// Сторінка гри: завантажує її шматками, показує, скільки лишилось, запускає рушій і розмовляє з грою (ui/web.gd).
// Спершу беремо рушій, спільне й те місце, де стоїть герой; решта острова докачується, поки граєш.
window.Hra = (() => {
	const EN = (navigator.language || '').toLowerCase().startsWith('en');
	const say = EN ? {
		load: 'Loading', of: 'of', mb: 'MB', build: 'Raising the island…', more: 'This part is still loading',
		turn: 'Turn your phone sideways', home: 'Full screen: Share → Add to Home Screen', quiet: 'To hear the game, turn off silent mode',
		old: 'This browser is too old for the game. Update it, or open the link in another one.',
		net: 'The download stopped. Check your connection and try again.', dead: 'The game stopped. Your progress is saved.', again: 'Try again', name: 'Done', full: 'Press F11 for full screen',
	} : {
		load: 'Завантажую', of: 'з', mb: 'МБ', build: 'Острів постає з моря…', more: 'Цей край ще завантажується',
		turn: 'Поверни телефон боком', home: 'На весь екран: «Поділитися», тоді «На початковий екран»', quiet: 'Щоб чути гру, вимкни беззвучний режим',
		old: 'Цей браузер застарий для гри. Онови його або відкрий посилання в іншому.',
		net: 'Завантаження обірвалося. Перевір інтернет і спробуй ще раз.', dead: 'Гра зупинилась. Збереження лишилося.', again: 'Спробувати ще раз', name: 'Готово', full: 'На весь екран: клавіша F11',
	};
	const $ = (id) => document.getElementById(id);
	const pause = (time) => new Promise((good) => setTimeout(good, time));
	const touch = matchMedia('(pointer: coarse)').matches;
	const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
	const alone = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches || navigator.standalone === true;
	const ask = new URLSearchParams(location.search);
	const packs = {};                           // назва -> { size, got, work, here }
	let list = null, kind = '', engine = null, running = false, shown = false, heard = null, wanted = '', typing = null, last = null;

	// ---------------------------------------------------------------- екран

	// Якого розміру малювати гру. Телефон, який тримають прямо, показує її боком: так можна грати, навіть коли поворот екрана вимкнено.
	function box() {
		if (typing && last) return last;
		const turned = touch && innerHeight > innerWidth;
		const wide = turned ? innerHeight : innerWidth, high = turned ? innerWidth : innerHeight;
		const ratio = Math.min(devicePixelRatio || 1, touch ? Math.max(1, 1000 / high) : 2);      // понад тисячу рядків око на телефоні вже не бачить
		last = { wide, high, turned, ratio };
		return last;
	}

	function notch() {
		const edge = getComputedStyle($('edges')), now = box(), of = (side) => parseFloat(edge['padding' + side]) || 0;
		return (now.turned ? Math.max(of('Top'), of('Bottom')) : Math.max(of('Left'), of('Right'))) / now.wide;
	}

	function upright() { document.body.classList.toggle('upright', touch && innerHeight > innerWidth); }

	// андроїд розгортає гру на весь екран від першого дотику, айфон цього не вміє
	function spread() {
		const page = document.documentElement;
		if (!touch || apple || !document.fullscreenEnabled || document.fullscreenElement) return;
		page.requestFullscreen({ navigationUI: 'hide' }).then(() => screen.orientation.lock('landscape')).catch(() => {});
	}

	// поки гра на екрані, телефон не засинає
	let awake = null;
	function stay() {
		if (awake || !running || document.hidden || !navigator.wakeLock) return;
		awake = 'зараз'; navigator.wakeLock.request('screen').then((lock) => { awake = lock; lock.addEventListener('release', () => { awake = null; }); }).catch(() => { awake = null; });
	}

	function fall(text, why) {
		if (why) console.error(why);
		$('fall-text').textContent = text; $('fall').hidden = false; $('load').hidden = true; $('wait').hidden = true;
	}

	// ---------------------------------------------------------------- завантаження

	let shelf = null;
	const cupboard = () => (shelf = shelf || (async () => {     // завантажене лишається на телефоні: вдруге гра відкривається швидко
		try {
			const name = 'ostrovy-' + list.stamp;
			for (const old of await caches.keys()) if (old.startsWith('ostrovy-') && old !== name) await caches.delete(old);
			return await caches.open(name);
		} catch (e) { return null; }
	})());

	async function part(url, size, gain) {
		const store = await cupboard();
		const kept = store && await store.match(url).catch(() => null);
		if (kept) {
			const bytes = new Uint8Array(await kept.arrayBuffer());
			if (bytes.length === size) { gain(size); return bytes; }
		}
		for (let turn = 1; ; turn++) {
			let got = 0;
			try {
				const answer = await fetch(url);
				if (!answer.ok) throw new Error(answer.status + ' ' + url);
				const bytes = new Uint8Array(size), reader = answer.body.getReader();
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					bytes.set(value, got); got += value.length; gain(value.length);
				}
				if (got !== size) throw new Error('обірвалось ' + url);
				if (store) store.put(url, new Response(bytes)).catch(() => {});
				return bytes;
			} catch (e) {
				gain(-got);
				if (turn > 5) throw e;
				await pause(700 * turn);
			}
		}
	}

	async function unpack(bytes, raw) {
		if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
		const all = new Uint8Array(raw), reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
		for (let at = 0; ;) {
			const { done, value } = await reader.read();
			if (done) return all;
			all.set(value, at); at += value.length;
		}
	}

	// один файл гри: усі його шматки водночас, розпаковані й складені докупи
	function bring(name) {
		const pack = packs[name], row = pack.row;
		pack.work = pack.work || (async () => {
			const all = new Uint8Array(row.raw); let at = 0;
			await Promise.all(row.parts.map(async ([url, size, raw]) => {
				const from = at; at += raw;
				all.set(await unpack(await part(url, size, (more) => { pack.got += more; tell(); }), raw), from);
			}));
			return all;
		})();
		pack.work.catch(() => { pack.work = null; });
		return pack.work;
	}

	const mb = (bytes) => Math.round(bytes / 1e6);
	let first = [];
	function tell() {
		const of = shown ? (list.needs[wanted] || []) : first;
		const whole = of.reduce((sum, name) => sum + packs[name].size, 0), got = of.reduce((sum, name) => sum + packs[name].got, 0);
		const done = whole ? Math.min(1, got / whole) : 1, words = `${mb(got)} ${say.of} ${mb(whole)} ${say.mb}`;
		if (shown) { $('wait-bar').style.transform = `scaleX(${done})`; $('wait-text').textContent = `${say.more}: ${words}`; return; }
		$('bar').style.transform = `scaleX(${done})`;
		$('text').textContent = done < 1 ? `${say.load}: ${words}` : say.build;
		$('load').classList.toggle('built', done >= 1);
	}

	// готовий шматок стає файлом у пам'яті гри, і вона його відкриває
	function lay(name, bytes) {
		engine.copyToFS('/packs/' + name + '.pck', bytes.buffer);
		packs[name].laid = true; packs[name].work = null;
		if (heard) { heard('/packs/' + name + '.pck'); packs[name].here = true; }
	}

	async function rest() {                     // решта острова, по одному шматку, у порядку історії
		for (const name of list.order) {
			for (let turn = 0; !packs[name].laid && turn < 50; turn++) {
				try { const bytes = await bring(name); if (!packs[name].laid) lay(name, bytes); } catch (e) { await pause(5000); }
			}
		}
	}

	// ---------------------------------------------------------------- запуск

	function skin() {                           // якими картинками вміє малювати ця відеокарта
		const gl = document.createElement('canvas').getContext('webgl2');
		if (!gl) return '';
		const phone = gl.getExtension('WEBGL_compressed_texture_astc'), pc = gl.getExtension('WEBGL_compressed_texture_s3tc');
		const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
		const wish = ask.get('pack');
		if (wish && list.packs[wish]) return wish;
		return phone && list.packs.phone ? 'phone' : pc && list.packs.pc ? 'pc' : '';
	}

	async function start(what) {
		list = what; upright(); addEventListener('resize', upright);
		$('hint').textContent = !touch ? say.full : apple && !alone ? say.home : say.quiet;
		$('turn').textContent = say.turn; $('again').textContent = say.again; $('write-done').textContent = say.name; $('text').textContent = say.load + '…';
		$('again').onclick = () => location.reload();
		for (const name of ['gesturestart', 'dblclick', 'contextmenu']) document.addEventListener(name, (event) => event.preventDefault());
		document.addEventListener('touchend', () => { spread(); stay(); }, true);
		document.addEventListener('visibilitychange', stay);
		if (typeof WebAssembly !== 'object' || typeof DecompressionStream !== 'function') return fall(say.old);
		kind = skin();
		if (!kind) return fall(list.only || say.old);
		for (const [name, row] of Object.entries({ ...list.packs[kind], engine: list.engine })) {
			packs[name] = { row, size: row.parts.reduce((sum, one) => sum + one[1], 0), got: 0, work: null, laid: false, here: false };
		}
		let at = '';
		try { at = localStorage.getItem('ostrovy-place') || ''; } catch (e) { /* без нього почнемо з берега */ }
		const place = list.needs[at] ? at : 'ravnvik';
		first = ['engine', 'core', ...list.needs[place]];
		Zvuk.open(list.sounds, list.sound_folder, async (url) => {
			for (let turn = 1; ; turn++) {
				try { const answer = await fetch(url); if (!answer.ok) throw new Error(url); return await answer.arrayBuffer(); } catch (e) { if (turn > 3) throw e; await pause(1500 * turn); }
			}
		});
		tell();
		let ready;
		try { ready = await Promise.all(first.map(bring)); } catch (e) { return fall(say.net, e); }
		await pause(60);                          // хай смужка домалюється
		const canvas = $('canvas'), real = window.fetch;
		window.fetch = (url, more) => (String(url).endsWith('hra-engine.wasm') ? Promise.resolve(new Response(ready[0], { headers: { 'Content-Type': 'application/wasm' } })) : real(url, more));
		canvas.addEventListener('webglcontextlost', () => fall(say.dead, 'відеокарта забрала пам\'ять'));
		engine = new Engine({
			canvas, executable: 'hra-engine', args: ['--main-pack', '/packs/core.pck', '--audio-driver', 'Dummy'], canvasResizePolicy: 2, focusCanvas: true,
			experimentalVK: false, gdextensionLibs: [], fileSizes: {}, unloadAfterInit: true, persistentPaths: ['/userfs'],
			onExit: () => fall(say.dead), onPrintError: (...words) => console.warn(...words),
		});
		try {
			await engine.init('hra-engine');
			window.fetch = real; ready[0] = null; packs.engine.work = null; packs.engine.laid = true;
			first.slice(1).forEach((name, index) => { lay(name, ready[index + 1]); ready[index + 1] = null; });
			await engine.start();
			running = true;
		} catch (e) { return fall(say.dead, e); }
		Zvuk.warm();
		if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});      // просимо не викидати збереження
		rest();
	}

	addEventListener('error', (event) => { if (running && /RuntimeError|out of memory|unreachable/i.test(String(event.message))) fall(say.dead, event.message); });

	return {
		start, box, notch, touch: () => touch,
		// те, про що питає гра
		opened: () => JSON.stringify(Object.keys(packs).filter((name) => packs[name].laid && name !== 'core' && name !== 'engine').map((name) => { packs[name].here = true; return '/packs/' + name + '.pck'; })),
		listen: (answer) => { heard = answer; },
		has: (what) => !list.needs[what] || list.needs[what].every((name) => packs[name].here),
		at: (place) => { try { localStorage.setItem('ostrovy-place', place); } catch (e) { /* не страшно */ } },
		hurry: (what) => {
			wanted = what; $('wait').hidden = false; tell();
			for (const name of list.needs[what]) if (!packs[name].laid) bring(name).then((bytes) => { if (!packs[name].laid) lay(name, bytes); }).catch(() => {});
		},
		enough: () => { wanted = ''; $('wait').hidden = true; },
		ready: () => {
			if (shown) return;
			shown = true; const page = $('load'); page.classList.add('gone'); setTimeout(() => { page.hidden = true; }, 700);
		},
		write: (question, text, most, answer) => {
			if (typing) return;
			typing = answer; const field = $('write-field');
			$('write-text').textContent = question; field.value = text; field.maxLength = most; $('write').hidden = false;
			const here = () => { if (typing === answer && document.activeElement !== field) { field.focus(); field.select(); } };
			document.addEventListener('touchend', here, { once: true, capture: true }); setTimeout(here, 350);      // айфон відкриває клавіатуру лише просто з-під пальця
			const done = (event) => {
				event.preventDefault(); field.blur(); $('write').hidden = true; $('write').onsubmit = null;
				setTimeout(() => { typing = null; scrollTo(0, 0); answer(field.value.trim() || text); $('canvas').focus(); }, 60);
			};
			$('write').onsubmit = done;
		},
		state: () => ({ kind, packs: Object.fromEntries(Object.entries(packs).map(([name, pack]) => [name, [pack.got, pack.size, pack.laid, pack.here]])), box: box(), sound: Zvuk.state() }),
	};
})();
