const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, 'src', 'public', 'script-russian.js'), 'utf8');

function setup({
    supported = true,
    voices = [{ voiceURI: 'ru', name: 'Russian', lang: 'ru-RU' }],
    azureEnabled = false
} = {}) {
    const elements = new Map();
    function element() {
        return {
            value: '', textContent: '', disabled: false, children: [], listeners: {},
            classList: { add() {}, remove() {} },
            addEventListener(name, callback) { this.listeners[name] = callback; },
            replaceChildren() { this.children = []; this.value = ''; },
            appendChild(child) {
                this.children.push(child);
                if (!this.value) this.value = child.value;
            }
        };
    }
    const document = {
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, element());
            return elements.get(id);
        },
        createElement: element,
        addEventListener() {},
        querySelector() { return document.getElementById('generateBtn'); }
    };
    const spoken = [];
    const events = {};
    const speech = {
        paused: false,
        getVoices: () => voices,
        addEventListener(name, callback) { events[name] = callback; },
        speak(utterance) { spoken.push(utterance); },
        cancel() {},
        pause() { this.paused = true; },
        resume() { this.paused = false; }
    };
    const window = { addEventListener(name, callback) { events[name] = callback; } };
    if (supported) {
        window.speechSynthesis = speech;
        window.SpeechSynthesisUtterance = function(text) { this.text = text; };
    }
    const errors = [];
    const players = [];
    const revoked = [];
    const requests = [];
    class Audio {
        constructor(src) { this.src = src; this.playCount = 0; players.push(this); }
        play() {
            this.playCount++;
            if (this.playError) {
                const error = this.playError;
                this.playError = null;
                return Promise.reject(error);
            }
            this.paused = false;
            return Promise.resolve();
        }
        pause() { this.paused = true; }
        removeAttribute() { this.src = ''; }
        load() {}
    }
    const context = vm.createContext({
        document, window, console: { error: (...args) => errors.push(args) },
        AbortController, Audio,
        URL: {
            createObjectURL: () => `blob:${players.length}`,
            revokeObjectURL: url => revoked.push(url)
        },
        fetch: async (url, options) => {
            if (url === '/api/speech/config') {
                return {
                    ok: true,
                    json: async () => ({
                        enabled: azureEnabled,
                        voices: azureEnabled ? [{ id: 'ru-RU-SvetlanaNeural', name: 'Светлана' }] : [],
                        maxTextLength: 1500
                    })
                };
            }
            if (url === '/api/speech/synthesize') {
                requests.push(options);
                return {
                    ok: true, headers: new Headers({ 'Content-Type': 'audio/mpeg' }),
                    blob: async () => new Blob(['audio'], { type: 'audio/mpeg' })
                };
            }
            return { ok: true, json: async () => ({ title: 'Зима', story: 'Идёт снег. Холодно!' }) };
        }
    });
    vm.runInContext(`${source}\nglobalThis.generator = storyGenerator;`, context);
    const generator = context.generator;
    function ready() {
        generator.currentTitle = 'Зима';
        generator.currentStory = 'Идёт снег. Холодно!';
        generator.speechStoryReady = true;
        generator.updateSpeechControls();
    }
    const selectMethod = method => {
        generator.speechControls.method.value = method;
        generator.speechControls.method.listeners.change();
    };
    return {
        generator, document, speech, spoken, events, context, errors, ready,
        players, revoked, requests, selectMethod
    };
}

test('unsupported speech and delayed Russian voices disable playback without an English fallback', () => {
    const unsupported = setup({ supported: false });
    unsupported.ready();
    assert.equal(unsupported.generator.speechControls.read.disabled, true);
    assert.match(unsupported.generator.speechControls.status.textContent, /не поддерживает/);

    const voices = [{ voiceURI: 'en', name: 'English', lang: 'en-US' }];
    const app = setup({ voices });
    app.ready();
    assert.equal(app.generator.speechControls.read.disabled, true);
    assert.match(app.generator.speechControls.status.textContent, /Русский голос недоступен/);
    voices.push({ voiceURI: 'ru', name: 'Russian', lang: 'ru-RU' });
    app.events.voiceschanged();
    assert.equal(app.generator.speechControls.read.disabled, false);
    assert.equal(app.generator.speechControls.voice.children.length, 1);
});

test('reads title and sentences with selected voice and speed, then resets controls', () => {
    const app = setup();
    app.ready();
    app.generator.speechControls.rate.value = '0.5';
    app.generator.startReading();
    assert.equal(app.generator.speechControls.voice.disabled, true);
    assert.equal(app.generator.speechControls.rate.disabled, true);
    for (let i = 0; i < 3; i++) {
        assert.equal(app.spoken[i].lang, 'ru-RU');
        assert.equal(app.spoken[i].voice.voiceURI, 'ru');
        assert.equal(app.spoken[i].rate, 0.5);
        app.spoken[i].onend();
    }
    assert.deepEqual(app.spoken.map(item => item.text), ['Зима.', 'Идёт снег.', 'Холодно!']);
    assert.equal(app.generator.speechState, 'idle');
    assert.equal(app.generator.speechControls.read.disabled, false);
    assert.equal(app.generator.speechControls.pause.disabled, true);
});

test('pause prevents advancing even if an end event arrives; resume continues once', () => {
    const app = setup();
    app.ready();
    app.generator.startReading();
    app.generator.toggleSpeechPause();
    assert.equal(app.speech.paused, true);
    app.spoken[0].onend();
    assert.equal(app.spoken.length, 1);
    app.generator.toggleSpeechPause();
    assert.equal(app.speech.paused, false);
    assert.equal(app.spoken.length, 2);
    app.generator.toggleSpeechPause();
    app.generator.toggleSpeechPause();
    assert.equal(app.spoken.length, 2);
});

test('a 1,000-word story is read completely in sequential chunks', () => {
    const app = setup();
    app.ready();
    app.generator.currentStory = Array(200).fill('Сегодня мы гуляли по парку.').join(' ');
    app.generator.startReading();
    for (let i = 0; i < 201; i++) {
        assert.equal(app.spoken.length, i + 1);
        app.spoken[i].onend();
    }
    assert.equal(app.spoken.slice(1).map(item => item.text).join(' '), app.generator.currentStory);
    assert.equal(app.generator.speechState, 'idle');
});

test('stop, restart, and page exit invalidate old callbacks', () => {
    const app = setup();
    app.ready();
    app.generator.startReading();
    const old = app.spoken[0];
    app.generator.toggleSpeechPause();
    app.generator.stopReading();
    assert.equal(app.speech.paused, false);
    app.generator.startReading();
    old.onend();
    old.onerror({ error: 'canceled' });
    assert.equal(app.spoken.length, 2);
    assert.equal(app.generator.speechState, 'reading');
    app.events.pagehide();
    app.spoken[1].onend();
    assert.equal(app.spoken.length, 2);
    assert.equal(app.generator.speechState, 'idle');
});

test('new story cancels narration and enables playback only after success, without autoplay', async () => {
    const app = setup();
    app.ready();
    app.generator.startReading();
    const old = app.spoken[0];
    let resolveResponse;
    app.context.fetch = () => new Promise(resolve => { resolveResponse = resolve; });
    const generation = app.generator.generateStory();
    assert.equal(app.generator.speechControls.read.disabled, true);
    old.onend();
    assert.equal(app.spoken.length, 1);
    resolveResponse({ ok: true, json: async () => ({ title: 'Весна', story: 'Тепло.' }) });
    await generation;
    assert.equal(app.generator.speechControls.read.disabled, false);
    assert.equal(app.spoken.length, 1);

    app.context.fetch = async () => ({ ok: false, status: 500 });
    await app.generator.generateStory();
    assert.equal(app.generator.speechControls.read.disabled, true);
    assert.match(app.document.getElementById('storyContent').innerHTML, /ошибка/);
});

test('synthesis errors are reported without replacing story content', () => {
    const app = setup();
    app.ready();
    const content = app.document.getElementById('storyContent');
    content.textContent = app.generator.currentStory;
    app.generator.startReading();
    app.spoken[0].onerror({ error: 'synthesis-failed' });
    assert.equal(app.errors.length, 1);
    assert.match(app.generator.speechControls.status.textContent, /Не удалось/);
    assert.equal(content.textContent, 'Идёт снег. Холодно!');
    assert.equal(app.generator.speechControls.read.disabled, false);
    app.speech.speak = () => { throw new Error('Unavailable'); };
    app.generator.startReading();
    assert.equal(app.errors.length, 2);
    assert.equal(app.generator.speechState, 'idle');
});

const flush = () => new Promise(resolve => setImmediate(resolve));

test('Azure is opt-in and works without browser speech or installed Russian voices', async () => {
    const app = setup({ supported: false, azureEnabled: true });
    await app.generator.speechConfigPromise;
    app.ready();
    assert.equal(app.generator.speechMethod, 'browser');
    assert.equal(app.generator.speechControls.read.disabled, true);
    app.selectMethod('azure');
    assert.equal(app.generator.speechControls.read.disabled, false);
    app.generator.speechControls.rate.value = '0.5';
    app.generator.startReading();
    assert.equal(app.generator.speechState, 'loading');
    await flush();
    assert.equal(app.players.length, 1);
    assert.equal(app.players[0].playbackRate, 0.5);
    assert.equal(app.spoken.length, 0);
    app.generator.toggleSpeechPause();
    assert.equal(app.players[0].paused, true);
    app.generator.toggleSpeechPause();
    await flush();
    assert.equal(app.players[0].playCount, 2);
    app.players[0].onended();
    assert.equal(app.generator.speechState, 'idle');
    assert.equal(app.revoked.length, 1);
});

test('Azure preloads bounded chunks and replays cached audio without new synthesis', async () => {
    const app = setup({ azureEnabled: true });
    await app.generator.speechConfigPromise;
    app.ready();
    app.generator.currentStory = Array(200).fill('Сегодня мы гуляли по парку.').join(' ');
    app.selectMethod('azure');
    app.generator.startReading();
    await flush();
    assert.equal(app.requests.length, 2);
    const chunks = Array.from(app.generator.speechChunks);
    assert.ok(chunks.length > 2);
    assert.ok(chunks.every(chunk => chunk.length > 0 && chunk.length <= 1500));
    assert.equal(chunks.join(' ').replace(/\s+/g, ' '),
        `Зима. ${app.generator.currentStory}`);
    for (let i = 0; i < chunks.length; i++) {
        app.players.at(-1).onended();
        await flush();
    }
    assert.equal(app.generator.speechState, 'idle');
    const requests = app.requests.length;
    app.generator.speechControls.rate.value = '0.75';
    app.generator.startReading();
    await flush();
    assert.equal(app.requests.length, requests);
    assert.equal(app.players.at(-1).playbackRate, 0.75);
    app.generator.stopReading();
});

test('oversized sentences and emoji split without losing words or exceeding the API limit', async () => {
    const app = setup({ azureEnabled: true });
    await app.generator.speechConfigPromise;
    const sentence = `${'😀'.repeat(1600)} ${'слово '.repeat(400)}`;
    const chunks = app.generator.createAzureChunks([sentence]);
    assert.ok(chunks.every(chunk => chunk.length <= 1500 && !/\p{Surrogate}/u.test(chunk)));
    assert.equal(chunks.join('').replace(/\s+/g, ''), sentence.replace(/\s+/g, ''));
});

test('switching providers cancels requests and ignores responses from the previous session', async () => {
    const app = setup({ azureEnabled: true });
    await app.generator.speechConfigPromise;
    app.ready();
    app.selectMethod('azure');
    let resolveResponse;
    let signal;
    app.context.fetch = (url, options) => {
        signal = options.signal;
        return new Promise(resolve => { resolveResponse = resolve; });
    };
    app.generator.startReading();
    app.selectMethod('browser');
    assert.equal(signal.aborted, true);
    resolveResponse({
        ok: true, headers: new Headers({ 'Content-Type': 'audio/mpeg' }),
        blob: async () => new Blob(['audio'])
    });
    await flush();
    assert.equal(app.players.length, 0);
    assert.equal(app.generator.azureAudioCache.size, 0);
    app.generator.speechControls.rate.value = '1';
    app.generator.startReading();
    assert.equal(app.spoken.length, 1);
});

test('blocked audio playback offers a user-initiated retry instead of failing or synthesizing again', async () => {
    const app = setup({ azureEnabled: true });
    await app.generator.speechConfigPromise;
    app.ready();
    app.selectMethod('azure');
    const play = app.context.Audio.prototype.play;
    app.context.Audio.prototype.play = function() {
        app.context.Audio.prototype.play = play;
        return Promise.reject(Object.assign(new Error('Tap required'), { name: 'NotAllowedError' }));
    };
    app.generator.startReading();
    await flush();
    assert.equal(app.generator.speechState, 'awaiting-play');
    assert.equal(app.generator.speechControls.read.disabled, false);
    assert.match(app.generator.speechControls.status.textContent, /Воспроизвести/);
    app.generator.startReading();
    await flush();
    assert.equal(app.generator.speechState, 'reading');
    assert.equal(app.requests.length, 1);
    app.generator.stopReading();
});

test('disabled Azure, configuration failure, and synthesis failure are explicit and never fall back silently', async () => {
    const disabled = setup();
    await disabled.generator.speechConfigPromise;
    disabled.ready();
    disabled.selectMethod('azure');
    assert.equal(disabled.generator.speechControls.read.disabled, true);
    assert.match(disabled.generator.speechControls.status.textContent, /не настроена/);

    const app = setup({ azureEnabled: true });
    await app.generator.speechConfigPromise;
    app.ready();
    app.selectMethod('azure');
    app.context.fetch = async () => ({ ok: false, status: 429 });
    app.generator.startReading();
    await flush();
    assert.equal(app.generator.speechState, 'idle');
    assert.match(app.generator.speechControls.status.textContent, /Не удалось/);
    assert.equal(app.spoken.length, 0);
    assert.equal(app.generator.currentStory, 'Идёт снег. Холодно!');

    await app.generator.loadAzureSpeechConfig();
    assert.match(app.generator.speechControls.status.textContent, /Не удалось проверить/);
    assert.equal(app.generator.speechControls.read.disabled, true);
});

test('a new story aborts Azure audio requests and clears the old story cache', async () => {
    const app = setup({ azureEnabled: true });
    await app.generator.speechConfigPromise;
    app.ready();
    app.selectMethod('azure');
    app.generator.startReading();
    await flush();
    const signal = app.requests[0].signal;
    assert.equal(app.generator.azureAudioCache.size, 1);
    await app.generator.generateStory();
    assert.equal(signal.aborted, true);
    assert.equal(app.generator.azureAudioCache.size, 0);
    assert.equal(app.generator.azureAudio, null);
    assert.equal(app.generator.speechState, 'idle');
    assert.equal(app.players.length, 1);
});

test('Azure prefetch failures are reported when needed, without skipping a segment or changing provider', async () => {
    const app = setup({ azureEnabled: true });
    await app.generator.speechConfigPromise;
    app.ready();
    app.generator.currentStory = 'Привет. '.repeat(400);
    app.selectMethod('azure');
    const originalFetch = app.context.fetch;
    let count = 0;
    app.context.fetch = (...args) => {
        count++;
        if (count === 2) return Promise.resolve({ ok: false, status: 502 });
        return originalFetch(...args);
    };
    app.generator.startReading();
    await flush();
    app.players[0].onended();
    await flush();
    assert.equal(app.generator.speechState, 'idle');
    assert.equal(app.generator.speechMethod, 'azure');
    assert.match(app.generator.speechControls.status.textContent, /Не удалось/);
    assert.equal(app.spoken.length, 0);
});
