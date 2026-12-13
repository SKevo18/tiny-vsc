set windows-shell := ["pwsh.exe", "-NoLogo", "-Command"]

# List the recipes
default:
    @just --list --unsorted

# Install frontend dependencies and download Go modules
setup: _deps
    go mod download

_deps:
    bun install --frozen-lockfile

# Go's embed directive needs a nonempty dist even when Wails proxies Vite.
_assets: _deps
    @bun -e 'if (!(await Bun.file("dist/index.html").exists())) await Bun.$`bun run build:vite`'

# Run Wails with Vite hot reload. Pass a folder to open it: just dev ~/code/project
dev folder="": _assets
    bun scripts/dev.ts desktop {{quote(folder)}}

# Run Vite and the Go browser bridge, which prints the authenticated URL
web: _deps
    bun scripts/dev.ts web

_frontend: _deps
    bun run build:vite

# Build a signed local .app on macOS, or native Linux/Windows packages in bin/release
build: _frontend
    bun scripts/build.ts

# Build the universal .app, .app.tar.gz and .dmg for Apple Silicon and Intel
[macos]
build-mac-universal: _frontend
    bun scripts/build.ts --universal

# Compile Go packages and type-check the frontend
check: _assets
    go build ./...
    bun run typecheck

# Vet Go packages and check formatting
lint: _assets
    go vet ./...
    @bun -e 'const files = await Bun.$`gofmt -l *.go cmd internal`.text(); if (files) { console.error(files); process.exitCode = 1; }'

# Format Go code
fmt:
    go fmt ./...

# Run the Go and TypeScript tests
test: _assets
    go test ./...
    bun run test

# Regenerate desktop icons from assets/logo.svg (requires librsvg)
icons:
    rsvg-convert -w 512 -h 512 -o build/icons/icon.png assets/logo.svg
    rsvg-convert -w 256 -h 256 -o build/icons/128x128@2x.png assets/logo.svg
    rsvg-convert -w 128 -h 128 -o build/icons/128x128.png assets/logo.svg
    rsvg-convert -w 64 -h 64 -o build/icons/64x64.png assets/logo.svg
    rsvg-convert -w 32 -h 32 -o build/icons/32x32.png assets/logo.svg
    go run github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0 generate icons -input build/icons/icon.png -macfilename build/icons/icon.icns -windowsfilename build/icons/icon.ico

# Regenerate CHANGELOG.md from conventional commits (needs git-cliff)
changelog:
    git cliff --output CHANGELOG.md

# Bump package.json, update the changelog, commit and tag an experimental prerelease
release version:
    #!/usr/bin/env bash
    set -euo pipefail
    version={{quote(version)}}
    version="${version#wails-}"
    version="${version#v}"
    tag="wails-v$version"
    if [ -n "$(git status --porcelain)" ]; then echo "working tree is not clean" >&2; exit 1; fi
    if git show-ref --verify --quiet "refs/tags/$tag"; then echo "$tag already exists" >&2; exit 1; fi
    bun scripts/bump-version.ts "$version"
    if command -v git-cliff >/dev/null; then
        git cliff --unreleased --tag "$tag" --prepend CHANGELOG.md
    else
        echo "git-cliff not installed, CHANGELOG.md unchanged"
    fi
    git add package.json CHANGELOG.md
    git commit --message "chore(release): $tag"
    git tag --annotate "$tag" --message "$tag"
    echo "Tagged $tag. Publish with: git push origin HEAD refs/tags/$tag"

# Remove generated files without clearing shared Go caches or touching installed apps
clean:
    bun -e 'await Bun.$`rm -rf bin dist node_modules/.vite`'
