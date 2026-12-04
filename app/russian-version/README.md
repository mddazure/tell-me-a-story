# 🇷🇺 Скажи мне рассказ (Tell Me a Story)

## Russian Language Learning Through AI Stories

A specialized Russian-only version of the Foreign Language Stories application that generates engaging Russian stories with comprehension and grammar questions using Azure OpenAI.

### 🌟 Features

- **Russian-Only Interface**: Fully localized in Russian language
- **Russian Flag Header**: Beautiful banner with "Скажи мне рассказ" 
- **Proficiency Levels**: A1 to C2 (CEFR standard)
- **Themed Stories**: 10 different themes (Food, Travel, Work, Family, etc.)
- **Proper Cyrillic Typography**: Uses only printed Cyrillic characters (печатные буквы)
- **Interactive Questions**: Comprehension and grammar exercises in Russian
- **Word Count Options**: 200 to 1000 words
- **Responsive Design**: Works on all devices

### 🚀 Quick Start

> **Authentication**: This application uses **Azure System Assigned Managed Identity** for secure, keyless authentication. When deploying to Azure, enable managed identity and grant the "Cognitive Services OpenAI User" role.

#### Using Docker
```bash
# Build the image
docker build -t russian-story-generator .

# Run with environment variables (no API key needed)
docker run -d \
  --name skazhi-mne-rasskaz \
  -p 3002:3000 \
  -e AZURE_OPENAI_ENDPOINT="https://your-openai.openai.azure.com/" \
  -e AZURE_OPENAI_DEPLOYMENT_NAME="gpt-4o" \
  russian-story-generator
```

If direct access to the public npm registry is blocked, use the CFS proxy at
build time (run from this directory):

```bash
docker build --build-arg NPM_REGISTRY=https://packagefeedproxy.microsoft.io/npm/ -t madedroo/russian-story-generator:browser-voice .
```

`NPM_REGISTRY` defaults to the public npm registry and affects dependency
installation during the build only. It is not a runtime environment variable.
For local development on the same restricted machine, use
`npm install --registry=https://packagefeedproxy.microsoft.io/npm/`.

#### Using Docker Compose
```bash
# Set your environment variables in docker-compose.yml or .env file
docker-compose up -d
```

#### Local Development
```bash
# Install dependencies
npm install

# Copy environment template
cp .env.example .env

# Edit .env with your Azure OpenAI credentials
# Then start the server
npm start
```

### 🔧 Configuration

#### Required Environment Variables
| Variable | Description |
|----------|-------------|
| `AZURE_OPENAI_ENDPOINT` | Azure OpenAI service endpoint |
| `AZURE_OPENAI_DEPLOYMENT_NAME` | Model deployment name (e.g., gpt-4o) |

#### Authentication
This application uses **Azure System Assigned Managed Identity** for secure authentication:
- No API keys required
- Enable System Assigned Identity on your Azure resource (App Service, Container Instance, etc.)
- Grant "Cognitive Services OpenAI User" role to the managed identity on your Azure OpenAI resource

#### Optional Variables
| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Application port |
| `NODE_ENV` | `production` | Environment mode |

### 🎯 Usage

1. **Open**: http://localhost:3002 (if using Docker) or http://localhost:3000 (local)
2. **Select Settings**:
   - **Уровень**: Choose your proficiency level (A1-C2)
   - **Тема**: Select story theme
   - **Слова**: Choose word count
3. **Generate**: Click "Создать рассказ" to generate a Russian story
4. **Practice**: Use the question buttons for comprehension and grammar exercises
5. **Listen**: Click "Читать вслух" to hear the title and story in Russian. Use
   "Пауза" / "Продолжить" to pause or resume and "Остановить" to stop.
   Choose a Russian voice and speed (0.5x, 0.75x, 1x, or 1.25x) before starting.

### Reading stories aloud

Use **Озвучивание** to choose **Браузер** or **Azure AI Speech**. Browser speech is
the default on each page load and requires no Speech resource. Switching methods
stops playback and cancels pending audio requests; it never silently switches
providers after an error. Reading starts only after a button click and stops when
a new story is requested or the page is left. Voice and speed controls are locked
during playback.

Available Russian voices and their quality depend on the browser and device.
If speech synthesis or a Russian voice is unavailable, the app explains why and
disables browser playback. Azure playback does not require installed device
voices. Some browser voices require an internet connection.

#### Enabling Azure AI Speech

1. Create or reuse an Azure Speech resource with a custom resource subdomain.
2. Grant the application's system-assigned managed identity the
   **Cognitive Services Speech User** role on that resource.
3. Configure the Russian app with
   `AZURE_SPEECH_ENDPOINT=https://<speech-resource>.cognitiveservices.azure.com/`.
   Leave it unset to keep Azure synthesis disabled without affecting browser speech.
4. Restart the app and select **Azure AI Speech** in the client. The server offers
   **Светлана** (`ru-RU-SvetlanaNeural`) and **Дмитрий** (`ru-RU-DmitryNeural`);
   verify their availability for the selected Speech resource.

The Speech SDK uses managed identity in production (`NODE_ENV=production`) and
`DefaultAzureCredential` locally. For local Node.js development, sign in with
`az login` and use `NODE_ENV=development`. A local Docker container does not
automatically inherit the host's Azure CLI login. No Speech API keys, tokens, or
resource IDs are exposed to the client or required as application settings.
The existing OpenAI configuration remains unchanged.

The browser fetches non-secret voice metadata from `GET /api/speech/config` and
requests MP3 segments from `POST /api/speech/synthesize`. Synthesis uses the
server-side Speech SDK, with text limited to 1,500 characters per request and
escaped before insertion into SSML. Audio is generated at normal speed and
played at 0.5x, 0.75x, 1x, or 1.25x without additional synthesis for speed changes.
The player preloads one segment ahead and reuses the same audio element. Up to
32 audio segments (at most 2 MiB each) are cached in page memory for the current
story, including replay. Generating a new story clears that cache. There is no
server-side audio storage.

Errors, disabled Azure configuration, and usage limits are displayed without
replacing the story. On iPhone, a **Воспроизвести** button is shown if Safari or
Edge requires a further tap after audio preparation. Physical-device testing is
still necessary; background and lock-screen playback are not guaranteed.

#### Cost and access controls

- Synthesis happens only after the learner requests Azure narration. Prefetching
  can synthesize one additional segment even if the learner subsequently stops.
  Cancellation is best-effort and does not guarantee avoidance of Azure charges.
- Each server process permits two concurrent synthesis jobs, 60 requests per
  minute, and 60,000 submitted characters per hour; rejected requests return
  HTTP 429 with `Retry-After`. Jobs have a 30-second timeout.
- These limits are in-memory, reset on restart, and apply independently to each
  replica. They are **not a subscription-wide spending cap**. Configure Azure
  usage/budget alerts before enabling the service.
- **Before exposing Azure synthesis publicly, require user authentication at the
  hosting layer** (for example, App Service Authentication). This app does not add
  user accounts or authorization; managed identity authenticates the server to
  Azure, not the caller to this app. Rate limits alone do not prevent abuse.
- Speech logs record counts, voice, elapsed time, and status, not story content
  or credentials.

See [Speech authentication](https://learn.microsoft.com/azure/ai-services/speech-service/how-to-configure-azure-ad-auth),
[supported voices](https://learn.microsoft.com/azure/ai-services/speech-service/language-support?tabs=tts),
and [Speech pricing](https://azure.microsoft.com/pricing/details/cognitive-services/speech-services/).
Install the SDK through the CFS registry when building on a restricted machine,
using the Docker build argument documented above.

Run `npm test` from this directory for browser/Azure playback and API tests.
Tests stub Azure synthesis and do not require live credentials. After configuration,
verify actual narration with both voices and a 1,000-word story on desktop and
iPhone Safari/Edge before release.

### 📚 Available Themes (Темы)

- **Еда** (Food) - Default selection
- **Путешествия** (Travel)
- **Работа** (Work)
- **Семья** (Family)
- **Хобби** (Hobbies)
- **Природа** (Nature)
- **Город** (City)
- **Спорт** (Sports)
- **Культура** (Culture)
- **Технологии** (Technology)

### 🏗️ Architecture

- **Frontend**: HTML5, CSS3, Vanilla JavaScript
- **Backend**: Node.js + Express
- **AI**: Azure OpenAI GPT-4
- **Container**: Docker with Alpine Linux
- **Security**: Helmet.js, CORS, CSP headers

### 🔒 Security Features

- Non-root user execution
- Content Security Policy
- Input validation
- Rate limiting ready
- Secure environment variable handling

### 🌐 Differences from Main App

This Russian version differs from the main multilingual app:

1. **No Language Selection**: Russian is hardcoded
2. **Russian Interface**: All text in Russian
3. **Russian Flag**: Prominent display with app name
4. **Cyrillic Focus**: Enhanced Russian character handling
5. **Cultural Themes**: Russia-focused content themes
6. **Simpler UI**: Streamlined for single-language use

### 📦 Docker Hub

The image is available on Docker Hub:
```bash
docker pull madedroo/russian-story-generator:latest
```

### 🔗 Related Projects

- **Main App**: Multi-language version at `/tell-me-a-story`
- **Docker Hub**: [madedroo/foreign-language-stories](https://hub.docker.com/r/madedroo/foreign-language-stories)

### 🤝 Contributing

Contributions are welcome! Please focus on:
- Russian language accuracy
- Cultural appropriateness
- Educational value
- UI/UX improvements

### 📄 License

MIT License - Feel free to use for educational purposes.

### 🎓 Educational Use

Perfect for:
- Russian language students (A1-C2 levels)
- Teachers creating lesson materials
- Self-study and practice
- Immersive learning experiences

---

**Изучайте русский язык через увлекательные истории!** 🇷🇺📚