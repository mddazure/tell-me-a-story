const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { test } = require('node:test');
const { createSpeechRouter, createAzureSynthesizer } = require('./src/speech');

const endpoint = 'https://test-speech.cognitiveservices.azure.com/';
const voice = 'ru-RU-SvetlanaNeural';
const logs = [];
const logger = {
    warn: (...args) => logs.push(args),
    error: (...args) => logs.push(args),
    info: (...args) => logs.push(args)
};

async function waitFor(predicate) {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Timed out waiting for synthesis state');
}

async function setup(t, options = {}) {
    const app = express();
    app.use('/api/speech', createSpeechRouter({
        endpoint, synthesize: async () => Buffer.from('audio'), logger, ...options
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    }));
    const base = `http://127.0.0.1:${server.address().port}/api/speech`;
    const request = (body, extra = {}) => fetch(`${base}/synthesize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), ...extra
    });
    return { base, request };
}

test('config exposes only approved voices and limits; unconfigured synthesis is unavailable', async t => {
    const app = await setup(t);
    const response = await fetch(`${app.base}/config`);
    const config = await response.json();
    assert.deepEqual(Object.keys(config).sort(), ['enabled', 'maxTextLength', 'voices']);
    assert.equal(config.enabled, true);
    assert.ok(config.voices.some(item => item.id === voice));
    assert.equal(response.headers.get('cache-control'), 'no-store');

    const disabled = await setup(t, { endpoint: '' });
    const disabledConfig = await (await fetch(`${disabled.base}/config`)).json();
    assert.equal(disabledConfig.enabled, false);
    assert.deepEqual(disabledConfig.voices, []);
    assert.equal((await disabled.request({ text: 'Привет', voice })).status, 503);
});

test('invalid input and oversized JSON never reach Azure', async t => {
    let calls = 0;
    const app = await setup(t, { synthesize: async () => { calls++; return Buffer.from('audio'); } });
    for (const body of [
        {}, { text: '', voice }, { text: ' ', voice }, { text: 42, voice },
        { text: 'a'.repeat(1501), voice }, { text: 'Текст\u0000', voice },
        { text: 'Текст\uD800', voice }, { text: 'Привет', voice: 'en-US-test' }
    ]) {
        assert.equal((await app.request(body)).status, 400);
    }
    assert.equal((await app.request({}, { body: '{invalid' })).status, 400);
    assert.equal((await app.request({ text: 'a'.repeat(14000), voice })).status, 413);
    assert.equal(calls, 0);
    const accepted = await app.request({ text: 'Привет 😀', voice });
    assert.equal(accepted.status, 200);
    assert.match(accepted.headers.get('content-type'), /^audio\/mpeg/);
    assert.equal(await accepted.text(), 'audio');
});

test('synthesis failures and timeouts return explicit sanitized errors', async t => {
    for (const [failure, status] of [
        [new Error('secret service details'), 502],
        [Object.assign(new Error('timeout'), { status: 504 }), 504]
    ]) {
        const app = await setup(t, { synthesize: async () => { throw failure; } });
        const response = await app.request({ text: 'Привет', voice });
        assert.equal(response.status, status);
        assert.doesNotMatch(await response.text(), /secret service details/);
    }
});

test('concurrency and request rate limits reject work before synthesis', async t => {
    const pending = [];
    const app = await setup(t, {
        synthesize: () => new Promise(resolve => pending.push(resolve))
    });
    const first = app.request({ text: 'Раз', voice });
    const second = app.request({ text: 'Два', voice });
    await waitFor(() => pending.length === 2);
    assert.equal((await app.request({ text: 'Три', voice })).status, 429);
    pending.forEach(resolve => resolve(Buffer.from('audio')));
    await Promise.all([first, second]);

    let now = 0;
    const limited = await setup(t, { now: () => now });
    for (let i = 0; i < 60; i++) {
        assert.equal((await limited.request({ text: 'Раз', voice })).status, 200);
    }
    const rejected = await limited.request({ text: 'Раз', voice });
    assert.equal(rejected.status, 429);
    assert.equal(rejected.headers.get('retry-after'), '60');
    now = 60000;
    assert.equal((await limited.request({ text: 'Раз', voice })).status, 200);
});

test('hourly character limit resets and does not become an unlimited cost endpoint', async t => {
    let now = 0;
    const app = await setup(t, { now: () => now });
    for (let i = 0; i < 40; i++) {
        assert.equal((await app.request({ text: 'a'.repeat(1500), voice })).status, 200);
    }
    assert.equal((await app.request({ text: 'Ещё', voice })).status, 429);
    now = 3600000;
    assert.equal((await app.request({ text: 'Ещё', voice })).status, 200);
});

test('disconnecting the client aborts synthesis and frees capacity', async t => {
    const signals = [];
    const app = await setup(t, {
        synthesize: (text, selectedVoice, signal) => new Promise((resolve, reject) => {
            signals.push(signal);
            signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        })
    });
    const controller = new AbortController();
    const result = app.request({ text: 'Привет', voice }, { signal: controller.signal });
    await waitFor(() => signals.length > 0);
    controller.abort();
    await assert.rejects(result, { name: 'AbortError' });
    await waitFor(() => signals[0].aborted);
    assert.equal(signals[0].aborted, true);
});

test('SDK adapter escapes text, uses identity credentials, and disposes resources on cancellation', async () => {
    const calls = [];
    const credential = { getToken() {} };
    const sdk = {
        SpeechConfig: {
            fromEndpoint(url, identity) {
                assert.equal(url.href, endpoint);
                assert.equal(identity, credential);
                return { close() { calls.push('config closed'); } };
            }
        },
        SpeechSynthesisOutputFormat: { Audio24Khz48KBitRateMonoMp3: 1 },
        ResultReason: { SynthesizingAudioCompleted: 1 },
        SpeechSynthesizer: class {
            speakSsmlAsync(ssml, success) { calls.push({ ssml, success }); }
            close() { calls.push('synthesizer closed'); }
        }
    };
    const synthesize = createAzureSynthesizer(endpoint, credential, sdk);
    const result = synthesize('<voice> & "текст"', voice, new AbortController().signal);
    assert.match(calls[0].ssml, /&lt;voice&gt; &amp; &quot;текст&quot;/);
    assert.match(calls[0].ssml, /xmlns="http:\/\/www.w3.org\/2001\/10\/synthesis"/);
    calls[0].success({ reason: 1, audioData: Uint8Array.from([1, 2, 3]).buffer });
    assert.deepEqual(await result, Buffer.from([1, 2, 3]));
    assert.ok(calls.includes('synthesizer closed'));
    assert.ok(calls.includes('config closed'));

    const controller = new AbortController();
    const cancelled = synthesize('Привет', voice, controller.signal);
    controller.abort();
    await assert.rejects(cancelled, { status: 499 });
});

test('invalid configured endpoints fail explicitly instead of silently disabling Azure', () => {
    assert.throws(() => createSpeechRouter({ endpoint: 'http://example.com', logger }));
});

test('SDK work is cancelled at the 30-second deadline', async t => {
    let deadline;
    let duration;
    let closed = false;
    t.mock.method(global, 'setTimeout', (callback, milliseconds) => {
        deadline = callback;
        duration = milliseconds;
        return 1;
    });
    t.mock.method(global, 'clearTimeout', () => {});
    const sdk = {
        SpeechConfig: { fromEndpoint: () => ({ close() {} }) },
        SpeechSynthesisOutputFormat: { Audio24Khz48KBitRateMonoMp3: 1 },
        SpeechSynthesizer: class {
            speakSsmlAsync() {}
            close() { closed = true; }
        }
    };
    const synthesize = createAzureSynthesizer(endpoint, {}, sdk);
    const result = synthesize('Привет', voice, new AbortController().signal);
    assert.equal(duration, 30000);
    deadline();
    await assert.rejects(result, { status: 504 });
    assert.equal(closed, true);
});
