const express = require('express');
const sdk = require('microsoft-cognitiveservices-speech-sdk');
const { DefaultAzureCredential, ManagedIdentityCredential } = require('@azure/identity');

const MAX_TEXT_LENGTH = 1500;
const VOICES = [
    { id: 'ru-RU-SvetlanaNeural', name: 'Светлана' },
    { id: 'ru-RU-DmitryNeural', name: 'Дмитрий' }
];

function speechError(status, message) {
    return Object.assign(new Error(message), { status });
}

function createAzureSynthesizer(endpoint, credential, speechSdk = sdk) {
    return (text, voice, signal) => new Promise((resolve, reject) => {
        const config = speechSdk.SpeechConfig.fromEndpoint(new URL(endpoint), credential);
        config.speechSynthesisOutputFormat = speechSdk.SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3;
        const synthesizer = new speechSdk.SpeechSynthesizer(config, null);
        let settled = false;
        const finish = (error, audio) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
            synthesizer.close();
            config.close();
            if (error) reject(error);
            else resolve(audio);
        };
        const abort = () => finish(speechError(499, 'Speech request cancelled'));
        const timer = setTimeout(() => finish(speechError(504, 'Speech synthesis timed out')), 30000);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) {
            abort();
            return;
        }
        const escaped = text.replace(/[<>&"']/g, character => ({
            '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;'
        })[character]);
        const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ru-RU"><voice name="${voice}">${escaped}</voice></speak>`;
        try {
            synthesizer.speakSsmlAsync(ssml, result => {
                if (settled) return;
                if (result.reason !== speechSdk.ResultReason.SynthesizingAudioCompleted || !result.audioData?.byteLength) {
                    finish(speechError(502, 'Azure Speech did not return audio'));
                    return;
                }
                finish(null, Buffer.from(result.audioData));
            }, () => finish(speechError(502, 'Azure Speech synthesis failed')));
        } catch {
            finish(speechError(502, 'Azure Speech synthesis failed'));
        }
    });
}

function createSpeechRouter({
    endpoint = process.env.AZURE_SPEECH_ENDPOINT,
    credential,
    synthesize,
    now = Date.now,
    logger = console
} = {}) {
    if (endpoint) {
        const url = new URL(endpoint);
        if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.cognitiveservices\.azure\.com$/i.test(url.hostname) ||
            url.port || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
            throw new Error('AZURE_SPEECH_ENDPOINT must be the HTTPS custom resource endpoint');
        }
        if (!synthesize) {
            const identity = credential || (process.env.NODE_ENV === 'production' ?
                new ManagedIdentityCredential() : new DefaultAzureCredential());
            synthesize = createAzureSynthesizer(endpoint, identity);
        }
    }

    const router = express.Router();
    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });
    router.get('/config', (req, res) => {
        res.json({
            enabled: Boolean(endpoint),
            voices: endpoint ? VOICES : [],
            maxTextLength: MAX_TEXT_LENGTH
        });
    });

    let active = 0;
    let minute = { start: now(), requests: 0 };
    let hour = { start: now(), characters: 0 };
    router.post('/synthesize', express.json({ limit: '12kb' }), async (req, res) => {
        const refuse = (status, error) => {
            logger.warn('Speech request rejected', { status });
            res.status(status).json({ error });
        };
        if (!endpoint) {
            refuse(503, 'Azure Speech is not configured');
            return;
        }
        const { text, voice } = req.body || {};
        if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT_LENGTH ||
            /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Surrogate}/u.test(text) ||
            !VOICES.some(item => item.id === voice)) {
            refuse(400, 'Provide valid text (1-1500 characters) and an approved Russian voice');
            return;
        }
        const time = now();
        if (time - minute.start >= 60000) minute = { start: time, requests: 0 };
        if (time - hour.start >= 3600000) hour = { start: time, characters: 0 };
        if (active >= 2 || minute.requests >= 60 || hour.characters + text.length > 60000) {
            const retrySeconds = hour.characters + text.length > 60000 ?
                Math.ceil((hour.start + 3600000 - time) / 1000) :
                minute.requests >= 60 ? Math.ceil((minute.start + 60000 - time) / 1000) : 1;
            res.set('Retry-After', String(retrySeconds));
            refuse(429, 'Speech capacity or usage limit reached; try again later');
            return;
        }
        minute.requests++;
        hour.characters += text.length;
        active++;
        const controller = new AbortController();
        const cancel = () => {
            if (!res.writableEnded) controller.abort();
        };
        res.on('close', cancel);
        try {
            const audio = await synthesize(text, voice, controller.signal);
            if (!Buffer.isBuffer(audio) || audio.length === 0) {
                throw speechError(502, 'Azure Speech did not return audio');
            }
            if (!controller.signal.aborted) res.type('audio/mpeg').send(audio);
            logger.info('Speech synthesis completed', {
                characters: text.length, voice, durationMs: now() - time
            });
        } catch (error) {
            logger.error('Speech synthesis failed', {
                status: error.status || 502, durationMs: now() - time
            });
            if (!controller.signal.aborted) {
                const status = error.status === 504 ? 504 : 502;
                res.status(status).json({ error: status === 504 ?
                    'Speech synthesis timed out' : 'Speech synthesis failed; please try again' });
            }
        } finally {
            res.off('close', cancel);
            active--;
        }
    });
    router.use((error, req, res, next) => {
        logger.warn('Invalid speech request', { status: error.status || 500 });
        res.status(error.status === 413 ? 413 : 400).json({ error: 'Invalid speech request body' });
    });
    return router;
}

module.exports = { createSpeechRouter, createAzureSynthesizer };
