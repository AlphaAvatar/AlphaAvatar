# ===============================
# AlphaAvatar Release Automation
# ===============================
#
# Usage:
#   make prepare-release-config
#   make prepare-release    # docs/releases/vX.Y.Z.md for VERSION's release
#   make release            # on main: tag vX.Y.Z, which release.yml checks, builds and publishes
#
# Notes:
#   - This Makefile uses ".RECIPEPREFIX := >" to avoid Tab-related Makefile errors.
#   - The file VERSION is the release version; change it, and every package's copy, with
#     `python scripts/maintenance/version.py set X.Y.Z` (CONTRIBUTING.md, "Versions").
#   - A release needs docs/releases/vX.Y.Z.md committed.
#   - The tag starts GitHub Release only (.github/workflows/release.yml).

.RECIPEPREFIX := >

VERSION := $(shell cat VERSION)

TAG := v$(VERSION)
RELEASE_NOTES := docs/releases/$(TAG).md
RELEASE_CONFIG := .github/release.yml
# -------------------------------
# Environment setup
# -------------------------------
.PHONY: setup
setup:
> @echo "🚀 Setting up development environment..."
> uv venv .venv
> . .venv/bin/activate && uv sync --all-packages

# -------------------------------
# Prepare GitHub release note config
# -------------------------------
.PHONY: prepare-release-config
prepare-release-config:
> @echo "📝 Preparing GitHub release notes config: $(RELEASE_CONFIG)"
> @mkdir -p .github
> @if [ -f "$(RELEASE_CONFIG)" ]; then \
>   echo "ℹ️ $(RELEASE_CONFIG) already exists. Skipping."; \
> else \
>   printf '%s\n' \
>     'changelog:' \
>     '  exclude:' \
>     '    labels:' \
>     '      - ignore-for-release' \
>     '    authors:' \
>     '      - dependabot[bot]' \
>     '' \
>     '  categories:' \
>     '    - title: 🚀 Features' \
>     '      labels:' \
>     '        - feature' \
>     '        - enhancement' \
>     '' \
>     '    - title: 🧠 Persona / Memory' \
>     '      labels:' \
>     '        - persona' \
>     '        - memory' \
>     '' \
>     '    - title: 🐛 Bug Fixes' \
>     '      labels:' \
>     '        - bug' \
>     '        - fix' \
>     '' \
>     '    - title: 📚 Documentation' \
>     '      labels:' \
>     '        - docs' \
>     '        - documentation' \
>     '' \
>     '    - title: 🧹 Maintenance' \
>     '      labels:' \
>     '        - chore' \
>     '        - dependencies' \
>     '        - refactor' \
>     '' \
>     '    - title: Other Changes' \
>     '      labels:' \
>     '        - "*"' \
>     > "$(RELEASE_CONFIG)"; \
>   echo "✅ Created $(RELEASE_CONFIG)"; \
> fi

# -------------------------------
# Prepare manual release notes
# -------------------------------
.PHONY: prepare-release
prepare-release:
> @echo "📝 Preparing release notes: $(RELEASE_NOTES)"
> @mkdir -p docs/releases
> @if [ -f "$(RELEASE_NOTES)" ]; then \
>   echo "ℹ️ $(RELEASE_NOTES) already exists. Skipping."; \
> else \
>   printf '%s\n' \
>     '## AlphaAvatar $(TAG)' \
>     '' \
>     'This release improves AlphaAvatar’s realtime multimodal assistant runtime.' \
>     '' \
>     '### Highlights' \
>     '' \
>     '- Add release highlights here.' \
>     '- Add bug fixes here.' \
>     '- Add documentation updates here.' \
>     '' \
>     '### Notes' \
>     '' \
>     'Add additional release notes here.' \
>     > "$(RELEASE_NOTES)"; \
>   echo "✅ Created $(RELEASE_NOTES)"; \
> fi
> @echo ""
> @echo "Next steps:"
> @echo "  1. Edit $(RELEASE_NOTES)"
> @echo "  2. Update README.md Latest News"
> @echo "  3. Commit docs"
> @echo "  4. On main, run: make release"

# -------------------------------
# Check release preconditions
# -------------------------------
.PHONY: check-release
check-release:
> @echo "🔎 Checking release preconditions for $(TAG)..."
> @uv run --no-sync python scripts/maintenance/version.py check --tag "$(TAG)"
> @if [ "$$(git branch --show-current)" != "main" ]; then \
>   echo "Release tags must be created from main."; \
>   exit 1; \
> fi
> @if [ ! -f "$(RELEASE_NOTES)" ]; then \
>   echo "❌ Missing release notes: $(RELEASE_NOTES)"; \
>   echo "Run: make prepare-release"; \
>   exit 1; \
> fi
> @if [ ! -f "$(RELEASE_CONFIG)" ]; then \
>   echo "❌ Missing GitHub release config: $(RELEASE_CONFIG)"; \
>   echo "Run: make prepare-release-config"; \
>   exit 1; \
> fi
> @if [ -n "$$(git status --porcelain)" ]; then \
>   echo "❌ Working tree is not clean. Please commit or stash changes first."; \
>   git status --short; \
>   exit 1; \
> fi
> @if git rev-parse "$(TAG)" >/dev/null 2>&1; then \
>   echo "❌ Local tag $(TAG) already exists."; \
>   exit 1; \
> fi
> @if git ls-remote --tags origin "$(TAG)" | grep -q "$(TAG)"; then \
>   echo "❌ Remote tag $(TAG) already exists."; \
>   exit 1; \
> fi
> @echo "✅ Release preconditions passed."

# -------------------------------
# Push current branch
# -------------------------------
.PHONY: push-branch
push-branch:
> @CURRENT_BRANCH="$$(git branch --show-current)"; \
> if [ -z "$$CURRENT_BRANCH" ]; then \
>   echo "❌ Cannot detect current branch."; \
>   exit 1; \
> fi; \
> echo "⬆️ Pushing branch $$CURRENT_BRANCH..."; \
> git push origin "$$CURRENT_BRANCH"

# -------------------------------
# GitHub Release tag
# -------------------------------
.PHONY: release
release: check-release push-branch
> @echo "Pushing release tag $(TAG): release.yml checks, builds and publishes the GitHub Release"
> git tag "$(TAG)"
> git push origin "$(TAG)"
