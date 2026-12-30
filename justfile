version := env("VERSION", `git describe --tags --always --dirty 2>/dev/null || echo dev`)

# Directories with Go code, so that gofmt stays out of web/node_modules.
go_sources := "cmd internal web/embed.go"

# Build bin/pastai with the web app embedded.
build: web
    CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version={{ version }}" -o bin/pastai ./cmd/pastai

# Install web dependencies and build the web app.
web: generate
    cd web && pnpm install --frozen-lockfile && pnpm build

# Where Android Studio puts the SDK, unless told otherwise.
android_home := env("ANDROID_HOME", home_directory() / if os() == "macos" { "Library/Android/sdk" } else { "Android/Sdk" })

# Generate the TypeScript types of internal/protocol.
generate:
    go tool tygo generate

# Format Go and web code.
format:
    gofmt -w {{ go_sources }}
    cd web && pnpm format

# Check formatting, types and lint rules.
check:
    @files=$(gofmt -l {{ go_sources }}) && test -z "$files" || { echo "not gofmt-formatted, run just format: $files"; exit 1; }
    go vet ./...
    go tool staticcheck ./...
    cd web && pnpm check

# Run all Go and web tests.
test:
    go test ./...
    cd web && pnpm test

# Run the web app with hot reload on a daemon with a scripted fake model; its pages pair by themselves.
dev $PASTAI_PAIR_TOKEN=("dev-" + uuid()):
    go build -o bin/pastai-devhost ./cmd/devhost
    bin/pastai-devhost --listen 127.0.0.1:7718 & trap "kill $!" EXIT; cd web && PASTAI_DAEMON=127.0.0.1:7718 VITE_CACHE_DIR=node_modules/.vite-dev pnpm dev --port 5174 --strictPort

# Run the web app with hot reload on a real daemon: your omp config, models and sessions.
run:
    go build -o bin/pastai-dev ./cmd/pastai
    bin/pastai-dev --listen 127.0.0.1:7717 & trap "kill $!" EXIT; cd web && PASTAI_DAEMON=127.0.0.1:7717 pnpm dev --port 5173 --strictPort

# Rebuild the daemon of just run and restart it; running sessions go on.
restart:
    go build -o bin/pastai-dev ./cmd/pastai
    bin/pastai-dev daemon restart

# Build the Android app, bin/pastai.apk. Needs a JDK (21 or newer) and the Android SDK.
android: generate
    cd web && pnpm install --frozen-lockfile && pnpm build:android
    cd web/android && ANDROID_HOME={{ quote(android_home) }} ./gradlew assembleDebug -PappVersion={{ version }}
    mkdir -p bin && cp web/android/app/build/outputs/apk/debug/app-debug.apk bin/pastai.apk

# Build the Android app and install it on the connected phone.
android-install: android
    {{ quote(android_home / "platform-tools/adb") }} install -r bin/pastai.apk
