class RussianStoryGenerator {
    constructor() {
        this.currentStory = '';
        this.currentTitle = '';
        this.currentQuestions = null;
        this.currentQuestionType = null;
        this.isLoading = false;
        this.initializeEventListeners();
        this.initializeSpeech();
    }

    initializeSpeech() {
        this.speechSupported = 'speechSynthesis' in window &&
            'SpeechSynthesisUtterance' in window;
        this.speechState = 'idle';
        this.speechSession = 0;
        this.speechStoryReady = false;
        this.speechVoices = [];
        this.activeUtterance = null;
        this.speechMethod = 'browser';
        this.selectedSpeechVoices = {};
        this.azureSpeech = { enabled: false, voices: [], maxTextLength: 1500 };
        this.azureConfigStatus = 'loading';
        this.azureAudioCache = new Map();
        this.azureAudio = null;
        this.azureAudioReady = false;
        this.azureAudioUrl = null;
        this.azureAbortController = null;
        this.speechControls = {
            method: document.getElementById('speechMethod'),
            read: document.getElementById('readStoryBtn'),
            pause: document.getElementById('pauseSpeechBtn'),
            stop: document.getElementById('stopSpeechBtn'),
            voice: document.getElementById('speechVoice'),
            rate: document.getElementById('speechRate'),
            status: document.getElementById('speechStatus')
        };
        this.speechControls.read.addEventListener('click', () => this.startReading());
        this.speechControls.pause.addEventListener('click', () => this.toggleSpeechPause());
        this.speechControls.stop.addEventListener('click', () => this.stopReading());
        this.speechControls.method.addEventListener('change', () => this.changeSpeechMethod());
        this.speechControls.voice.addEventListener('change', () => {
            this.selectedSpeechVoices[this.speechMethod] = this.speechControls.voice.value;
        });
        window.addEventListener('pagehide', () => this.stopReading());

        if (this.speechSupported) {
            window.speechSynthesis.addEventListener('voiceschanged', () => this.refreshSpeechVoices());
            this.refreshSpeechVoices();
        } else {
            this.updateSpeechControls();
        }
        this.speechConfigPromise = this.loadAzureSpeechConfig();
    }

    async loadAzureSpeechConfig() {
        try {
            const response = await fetch('/api/speech/config');
            if (!response.ok) throw new Error(`Speech configuration HTTP ${response.status}`);
            const config = await response.json();
            if (typeof config.enabled !== 'boolean' || !Array.isArray(config.voices) ||
                !Number.isInteger(config.maxTextLength) || config.maxTextLength < 100 ||
                config.maxTextLength > 1500 || config.voices.some(voice =>
                    typeof voice.id !== 'string' || typeof voice.name !== 'string')) {
                throw new Error('Invalid speech configuration');
            }
            this.azureSpeech = config;
            this.azureConfigStatus = 'ready';
        } catch (error) {
            console.error('Error loading Azure Speech configuration:', error);
            this.azureSpeech = { enabled: false, voices: [], maxTextLength: 1500 };
            this.azureConfigStatus = 'error';
        }
        if (this.speechMethod === 'azure') this.populateSpeechVoices();
    }

    changeSpeechMethod() {
        this.selectedSpeechVoices[this.speechMethod] = this.speechControls.voice.value;
        this.stopReading();
        this.speechMethod = this.speechControls.method.value;
        this.populateSpeechVoices();
    }

    getSpeechVoices() {
        return this.speechMethod === 'browser' ? this.speechVoices :
            this.azureSpeech.voices.map(voice => ({
                voiceURI: voice.id, name: voice.name, lang: 'ru-RU'
            }));
    }

    refreshSpeechVoices() {
        this.speechVoices = window.speechSynthesis.getVoices()
            .filter(voice => /^ru(?:-|$)/i.test(voice.lang));
        if (this.speechMethod === 'browser') this.populateSpeechVoices();
    }

    populateSpeechVoices() {
        const selectedVoice = this.selectedSpeechVoices[this.speechMethod] ||
            this.speechControls.voice.value;
        const voices = this.getSpeechVoices();
        this.speechControls.voice.replaceChildren();
        voices.forEach(voice => {
            const option = document.createElement('option');
            option.value = voice.voiceURI;
            option.textContent = `${voice.name} (${voice.lang})`;
            this.speechControls.voice.appendChild(option);
        });
        const preferredVoice = voices.find(voice => voice.voiceURI === selectedVoice) ||
            voices.find(voice => voice.default) || voices[0];
        if (preferredVoice) {
            this.speechControls.voice.value = preferredVoice.voiceURI;
        }
        this.updateSpeechControls();
    }

    updateSpeechControls(message) {
        const active = this.speechState !== 'idle';
        const azure = this.speechMethod === 'azure';
        const available = azure ? this.azureSpeech.enabled && this.azureSpeech.voices.length > 0 :
            this.speechSupported && this.speechVoices.length > 0;
        const awaitingPlay = this.speechState === 'awaiting-play';
        this.speechControls.read.disabled = !available || !this.speechStoryReady || (active && !awaitingPlay);
        this.speechControls.read.textContent = awaitingPlay ? 'Воспроизвести' : 'Читать вслух';
        this.speechControls.pause.disabled = !active || this.speechState === 'loading' || awaitingPlay;
        this.speechControls.stop.disabled = !active;
        this.speechControls.voice.disabled = !available || active;
        this.speechControls.rate.disabled = !available || active;
        this.speechControls.pause.textContent = this.speechState === 'paused' ? 'Продолжить' : 'Пауза';

        if (message) {
            this.speechControls.status.textContent = message;
        } else if (azure && this.azureConfigStatus === 'loading') {
            this.speechControls.status.textContent = 'Проверяем доступность Azure Speech...';
        } else if (azure && this.azureConfigStatus === 'error') {
            this.speechControls.status.textContent =
                'Не удалось проверить Azure Speech. Обновите страницу или выберите «Браузер».';
        } else if (azure && !available) {
            this.speechControls.status.textContent =
                'Azure Speech не настроена на сервере. Выберите «Браузер» или обратитесь к администратору.';
        } else if (!azure && !this.speechSupported) {
            this.speechControls.status.textContent = 'Этот браузер не поддерживает чтение вслух.';
        } else if (active) {
            const messages = {
                loading: 'Подготавливаем аудио...',
                'awaiting-play': 'Аудио готово. Нажмите «Воспроизвести».',
                paused: 'Чтение приостановлено.',
                reading: 'Читаем рассказ...'
            };
            this.speechControls.status.textContent = messages[this.speechState];
        } else if (!available) {
            this.speechControls.status.textContent =
                'Русский голос недоступен. Проверьте голосовые настройки устройства или попробуйте другой браузер.';
        } else {
            this.speechControls.status.textContent = this.speechStoryReady ?
                'Рассказ готов к чтению.' : 'Сначала создайте рассказ.';
        }
    }

    startReading() {
        if (this.speechMethod === 'azure' && this.speechState === 'awaiting-play') {
            this.playAzureAudio(this.speechSession);
            return;
        }
        if (!this.speechStoryReady || this.speechState !== 'idle') return;
        if (this.speechMethod === 'browser' && !this.speechSupported) return;
        if (this.speechMethod === 'azure' && !this.azureSpeech.enabled) return;
        const voice = this.getSpeechVoices().find(item => item.voiceURI === this.speechControls.voice.value);
        if (!voice) {
            this.populateSpeechVoices();
            return;
        }

        this.stopReading();
        this.readingVoice = voice;
        this.readingRate = Number(this.speechControls.rate.value);
        const text = `${this.currentTitle}.\n${this.currentStory}`;
        this.speechChunks = text.match(/[^.!?…]+[.!?…]*|[.!?…]+/gu)
            .map(chunk => chunk.trim()).filter(Boolean);
        if (this.speechMethod === 'azure') {
            this.speechChunks = this.createAzureChunks(this.speechChunks);
            this.azureAbortController = new AbortController();
            this.azureRequests = new Map();
        }
        this.speechChunkIndex = 0;
        this.speechState = 'reading';
        this.updateSpeechControls();
        this.speakNextChunk();
    }

    speakNextChunk() {
        if (this.speechState !== 'reading') return;
        if (this.speechChunkIndex >= this.speechChunks.length) {
            if (this.speechMethod === 'azure') this.releaseAzureAudio();
            this.speechState = 'idle';
            this.updateSpeechControls('Чтение завершено.');
            return;
        }
        if (this.speechMethod === 'azure') {
            this.speakAzureChunk(this.speechSession);
            return;
        }

        const session = this.speechSession;
        const utterance = new window.SpeechSynthesisUtterance(this.speechChunks[this.speechChunkIndex]);
        utterance.lang = 'ru-RU';
        utterance.voice = this.readingVoice;
        utterance.rate = this.readingRate;
        this.activeUtterance = utterance;
        utterance.onend = () => {
            if (session !== this.speechSession) return;
            this.activeUtterance = null;
            this.speechChunkIndex++;
            this.speakNextChunk();
        };
        utterance.onerror = event => {
            if (session !== this.speechSession) return;
            console.error('Error reading story:', event.error);
            this.stopReading('Не удалось прочитать рассказ. Попробуйте ещё раз или выберите другой голос.');
        };
        try {
            window.speechSynthesis.speak(utterance);
        } catch (error) {
            console.error('Error starting speech:', error);
            this.stopReading('Не удалось начать чтение. Попробуйте ещё раз.');
        }
    }

    toggleSpeechPause() {
        if (this.speechMethod === 'azure') {
            if (this.speechState === 'reading' && this.azureAudio) {
                this.speechState = 'paused';
                this.azureAudio.pause();
                this.updateSpeechControls();
            } else if (this.speechState === 'paused') {
                if (this.azureAudioReady) this.playAzureAudio(this.speechSession);
                else {
                    this.speechState = 'reading';
                    this.speakNextChunk();
                }
            }
            return;
        }
        if (this.speechState === 'idle') return;
        if (this.speechState === 'reading') {
            this.speechState = 'paused';
            window.speechSynthesis.pause();
        } else {
            this.speechState = 'reading';
            window.speechSynthesis.resume();
            if (!this.activeUtterance) this.speakNextChunk();
        }
        this.updateSpeechControls();
    }

    stopReading(message) {
        this.speechSession++;
        this.speechState = 'idle';
        this.activeUtterance = null;
        if (this.azureAbortController) this.azureAbortController.abort();
        this.azureAbortController = null;
        this.azureRequests = new Map();
        this.releaseAzureAudio();
        if (this.speechSupported) {
            window.speechSynthesis.cancel();
            if (window.speechSynthesis.paused) window.speechSynthesis.resume();
        }
        this.updateSpeechControls(message);
    }

    createAzureChunks(sentences) {
        const chunks = [];
        let chunk = '';
        const append = part => {
            if (chunk.length + part.length > this.azureSpeech.maxTextLength) {
                chunks.push(chunk.trim());
                chunk = '';
            }
            chunk += part;
        };
        sentences.forEach(sentence => {
            if (sentence.length + 1 <= this.azureSpeech.maxTextLength) {
                append(`${sentence} `);
            } else {
                for (const word of sentence.match(/\S+\s*/gu)) {
                    if (word.length <= this.azureSpeech.maxTextLength) append(word);
                    else for (const character of word) append(character);
                }
                append(' ');
            }
        });
        if (chunk.trim()) chunks.push(chunk.trim());
        return chunks.filter(Boolean);
    }

    requestAzureChunk(index, session) {
        const text = this.speechChunks[index];
        const voice = this.readingVoice.voiceURI;
        const key = `${voice}\n${text}`;
        if (this.azureAudioCache.has(key)) {
            return Promise.resolve({ blob: this.azureAudioCache.get(key) });
        }
        if (!this.azureRequests.has(index)) {
            const request = fetch('/api/speech/synthesize', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text, voice }),
                signal: this.azureAbortController.signal
            }).then(async response => {
                if (!response.ok) throw new Error(`Speech synthesis HTTP ${response.status}`);
                if (!response.headers.get('content-type')?.startsWith('audio/mpeg')) {
                    throw new Error('Invalid speech audio response');
                }
                const blob = await response.blob();
                if (!blob.size || blob.size > 2 * 1024 * 1024) throw new Error('Invalid speech audio size');
                if (session === this.speechSession) {
                    if (this.azureAudioCache.size >= 32) {
                        this.azureAudioCache.delete(this.azureAudioCache.keys().next().value);
                    }
                    this.azureAudioCache.set(key, blob);
                }
                return { blob };
            // Keep prefetch failures until that segment is needed, without an unhandled rejection.
            }).catch(error => ({ error }));
            this.azureRequests.set(index, request);
        }
        return this.azureRequests.get(index);
    }

    async speakAzureChunk(session) {
        this.speechState = 'loading';
        this.updateSpeechControls();
        try {
            const result = await this.requestAzureChunk(this.speechChunkIndex, session);
            if (session !== this.speechSession) return;
            if (result.error) throw result.error;
            this.releaseAzureAudio(false);
            this.azureAudioUrl = URL.createObjectURL(result.blob);
            const audio = this.azureAudio || new Audio();
            this.azureAudio = audio;
            this.azureAudioReady = true;
            audio.src = this.azureAudioUrl;
            audio.playbackRate = this.readingRate;
            audio.onended = () => {
                if (session !== this.speechSession) return;
                this.releaseAzureAudio(false);
                this.speechChunkIndex++;
                this.speakNextChunk();
            };
            audio.onerror = () => {
                if (session !== this.speechSession) return;
                console.error('Error playing Azure Speech audio:', audio.error?.code);
                this.stopReading('Не удалось воспроизвести аудио. Попробуйте ещё раз.');
            };
            await this.playAzureAudio(session);
            if (session === this.speechSession && this.speechState !== 'idle' &&
                this.speechChunkIndex + 1 < this.speechChunks.length) {
                this.requestAzureChunk(this.speechChunkIndex + 1, session);
            }
        } catch (error) {
            if (session !== this.speechSession) return;
            console.error('Error synthesizing story:', error);
            this.stopReading('Не удалось получить аудио Azure Speech. Попробуйте ещё раз или выберите «Браузер».');
        }
    }

    async playAzureAudio(session) {
        if (session !== this.speechSession || !this.azureAudioReady) return;
        const index = this.speechChunkIndex;
        this.speechState = 'reading';
        this.updateSpeechControls();
        try {
            await this.azureAudio.play();
        } catch (error) {
            if (session !== this.speechSession || index !== this.speechChunkIndex) return;
            if (this.speechState === 'paused' && error.name === 'AbortError') return;
            if (error.name === 'NotAllowedError') {
                this.speechState = 'awaiting-play';
                this.updateSpeechControls();
            } else {
                console.error('Error starting audio playback:', error);
                this.stopReading('Не удалось воспроизвести аудио. Попробуйте ещё раз.');
            }
        }
    }

    releaseAzureAudio(dispose = true) {
        this.azureAudioReady = false;
        if (this.azureAudio) {
            this.azureAudio.onended = null;
            this.azureAudio.onerror = null;
            this.azureAudio.pause();
            this.azureAudio.removeAttribute('src');
            this.azureAudio.load();
            if (dispose) this.azureAudio = null;
        }
        if (this.azureAudioUrl) {
            URL.revokeObjectURL(this.azureAudioUrl);
            this.azureAudioUrl = null;
        }
    }

    initializeEventListeners() {
        // Check answers button
        document.getElementById('checkAnswersBtn').addEventListener('click', () => {
            this.checkAnswers();
        });

        // New quiz button
        document.getElementById('newQuizBtn').addEventListener('click', () => {
            this.showNewQuizOptions();
        });
    }

    async generateStory() {
        if (this.isLoading) return;

        const proficiency = document.getElementById('proficiency').value;
        const theme = document.getElementById('theme').value;
        const wordCount = document.getElementById('wordCount').value;

        const button = document.querySelector('.generate-btn');
        const storySection = document.getElementById('storySection');
        const storyTitle = document.getElementById('storyTitle');
        const storyContent = document.getElementById('storyContent');
        const questionsDisplay = document.getElementById('questionsDisplay');

        try {
            this.isLoading = true;
            this.speechStoryReady = false;
            this.stopReading();
            this.azureAudioCache.clear();
            button.disabled = true;
            button.textContent = 'Создаём рассказ...';
            
            // Hide previous content
            storySection.classList.remove('show');
            questionsDisplay.classList.remove('show');

            const response = await fetch('/api/generate-story', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    proficiency,
                    theme,
                    wordCount: parseInt(wordCount)
                })
            });

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const data = await response.json();
            
            this.currentStory = data.story;
            this.currentTitle = data.title || 'Рассказ';
            this.speechStoryReady = Boolean(this.currentStory.trim());
            this.updateSpeechControls();
            
            storyTitle.textContent = this.currentTitle;
            storyContent.textContent = this.currentStory;
            storySection.classList.add('show');

        } catch (error) {
            console.error('Error generating story:', error);
            this.showError('Произошла ошибка при создании рассказа. Пожалуйста, попробуйте ещё раз.');
        } finally {
            this.isLoading = false;
            button.disabled = false;
            button.textContent = 'Создать рассказ';
        }
    }

    async generateQuestions(type) {
        if (!this.currentStory || this.isLoading) return;

        const questionsDisplay = document.getElementById('questionsDisplay');
        const button = event.target;
        const originalText = button.textContent;

        try {
            this.isLoading = true;
            button.disabled = true;
            button.textContent = 'Загружаем...';
            
            questionsDisplay.innerHTML = '<div class="loading">Создаём вопросы...</div>';
            questionsDisplay.classList.add('show');

            const response = await fetch('/api/generate-questions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    story: this.currentStory,
                    type
                })
            });

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const data = await response.json();
            this.currentQuestions = data.questions;
            this.currentQuestionType = type;
            this.displayQuestions(data.questions, type);

        } catch (error) {
            console.error('Error generating questions:', error);
            questionsDisplay.innerHTML = '<div class="error">Произошла ошибка при создании вопросов. Пожалуйста, попробуйте ещё раз.</div>';
        } finally {
            this.isLoading = false;
            button.disabled = false;
            button.textContent = originalText;
        }
    }

    displayQuestions(questions, type) {
        const questionsDisplay = document.getElementById('questionsDisplay');
        const typeTitle = type === 'comprehension' ? 'Вопросы на понимание' : 'Грамматические вопросы';
        
        let html = `<h4 style="color: #495057; margin-bottom: 15px;">${typeTitle}</h4>`;
        
        questions.forEach((questionObj, index) => {
            if (questionObj.options && typeof questionObj.options === 'object') {
                // New JSON format with options object
                html += `
                    <div class="question">
                        <h3>${index + 1}. ${questionObj.question}</h3>
                        <div class="options">
                `;
                
                Object.entries(questionObj.options).forEach(([key, value]) => {
                    html += `
                        <label class="option">
                            <input type="radio" name="question${index}" value="${key}">
                            <span><strong>${key}:</strong> ${value}</span>
                        </label>
                    `;
                });
                
                html += `
                        </div>
                    </div>
                `;
            } else if (typeof questionObj === 'string') {
                // Old format - simple question
                html += `
                    <div class="question-item">
                        <div class="question-number">Вопрос ${index + 1}:</div>
                        <div>${questionObj}</div>
                    </div>
                `;
            } else if (questionObj.type === 'multiple-choice' && Array.isArray(questionObj.options)) {
                // Old text format with array options
                html += `
                    <div class="question-item multiple-choice">
                        <div class="question-number">Вопрос ${index + 1}:</div>
                        <div class="question-text">${questionObj.question}</div>
                        <div class="options">
                `;
                
                questionObj.options.forEach(option => {
                    html += `<div class="option">${option}</div>`;
                });
                
                html += `
                        </div>
                    </div>
                `;
            } else {
                // Fallback for other formats
                html += `
                    <div class="question-item">
                        <div class="question-number">Вопрос ${index + 1}:</div>
                        <div>${questionObj.question || questionObj}</div>
                    </div>
                `;
            }
        });
        
        questionsDisplay.innerHTML = html;
        
        // Show/hide control buttons
        document.getElementById('checkAnswersBtn').style.display = 'inline-block';
        document.getElementById('newQuizBtn').style.display = 'none';
        document.getElementById('resultsDisplay').style.display = 'none';
    }

    checkAnswers() {
        if (!this.currentQuestions) return;
        
        let correctCount = 0;
        const questions = document.querySelectorAll('.question');
        
        questions.forEach((questionDiv, index) => {
            const selectedOption = questionDiv.querySelector('input[type="radio"]:checked');
            const correctAnswer = this.currentQuestions[index].correct;
            const options = questionDiv.querySelectorAll('.option');
            
            // Reset option styles
            options.forEach(option => {
                option.classList.remove('correct', 'incorrect', 'correct-answer');
            });
            
            if (selectedOption) {
                const selectedValue = selectedOption.value;
                const selectedOptionElement = selectedOption.closest('.option');
                
                if (selectedValue === correctAnswer) {
                    selectedOptionElement.classList.add('correct');
                    correctCount++;
                } else {
                    selectedOptionElement.classList.add('incorrect');
                    // Highlight the correct answer
                    options.forEach(option => {
                        const input = option.querySelector('input[type="radio"]');
                        if (input && input.value === correctAnswer) {
                            option.classList.add('correct-answer');
                        }
                    });
                }
            } else {
                // No answer selected, just highlight the correct answer
                options.forEach(option => {
                    const input = option.querySelector('input[type="radio"]');
                    if (input && input.value === correctAnswer) {
                        option.classList.add('correct-answer');
                    }
                });
            }
        });
        
        this.displayResults(correctCount, this.currentQuestions.length);
    }

    displayResults(correctCount, totalCount) {
        const resultsDisplay = document.getElementById('resultsDisplay');
        const percentage = Math.round((correctCount / totalCount) * 100);
        
        let scoreClass = 'poor';
        let message = 'Продолжайте изучение!';
        
        if (percentage >= 90) {
            scoreClass = 'excellent';
            message = 'Отличная работа! 🎉';
        } else if (percentage >= 70) {
            scoreClass = 'good';
            message = 'Хорошо сделано! 👏';
        } else if (percentage >= 50) {
            scoreClass = 'fair';
            message = 'Неплохая попытка! 👍';
        }
        
        resultsDisplay.innerHTML = `
            <div class="score ${scoreClass}">
                ${correctCount}/${totalCount} (${percentage}%)
            </div>
            <p>${message}</p>
        `;
        
        resultsDisplay.style.display = 'block';
        document.getElementById('checkAnswersBtn').style.display = 'none';
        document.getElementById('newQuizBtn').style.display = 'inline-block';
    }

    showNewQuizOptions() {
        // Reset questions display
        document.getElementById('questionsDisplay').innerHTML = '';
        document.getElementById('resultsDisplay').style.display = 'none';
        document.getElementById('checkAnswersBtn').style.display = 'none';
        document.getElementById('newQuizBtn').style.display = 'none';
        
        // Reset current questions
        this.currentQuestions = null;
        this.currentQuestionType = null;
    }

    showError(message) {
        const storySection = document.getElementById('storySection');
        const storyContent = document.getElementById('storyContent');
        
        storyContent.innerHTML = `<div class="error">${message}</div>`;
        storySection.classList.add('show');
    }
}

// Initialize the story generator
const storyGenerator = new RussianStoryGenerator();

// Global function for the button onclick
function generateStory() {
    storyGenerator.generateStory();
}

function generateQuestions(type) {
    storyGenerator.generateQuestions(type);
}

// Add keyboard shortcuts
document.addEventListener('keydown', function(event) {
    if (event.ctrlKey && event.key === 'Enter') {
        generateStory();
    }
});

// Add form validation feedback and event listeners
document.addEventListener('DOMContentLoaded', function() {
    // Add event listeners for buttons
    const generateBtn = document.getElementById('generateBtn');
    const comprehensionBtn = document.getElementById('comprehensionBtn');
    const grammarBtn = document.getElementById('grammarBtn');
    
    if (generateBtn) {
        generateBtn.addEventListener('click', generateStory);
    }
    
    if (comprehensionBtn) {
        comprehensionBtn.addEventListener('click', () => generateQuestions('comprehension'));
    }
    
    if (grammarBtn) {
        grammarBtn.addEventListener('click', () => generateQuestions('grammar'));
    }
    
    // Form validation feedback
    const selects = document.querySelectorAll('select');
    selects.forEach(select => {
        select.addEventListener('change', function() {
            this.style.borderColor = '#28a745';
            setTimeout(() => {
                this.style.borderColor = '#e9ecef';
            }, 1000);
        });
    });
});