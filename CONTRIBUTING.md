# Contributing to KinetiRx

Thanks for helping. Small, tested changes get merged fastest.

## Pick something
- Issues labelled [`good first issue`](https://github.com/Raktim94/KinetiRx/labels/good%20first%20issue) are scoped for a first pull request.
- Issues labelled [`help wanted`](https://github.com/Raktim94/KinetiRx/labels/help%20wanted) are open to anyone. Comment first so work is not duplicated.
- Translations, country tax profiles, documentation and accessibility fixes are all welcome.

## Set up
Follow [Development setup](README.md#development-setup) in the README.

```bash
cd backend && go test ./...        # integration tests need TEST_DATABASE_URL
cd frontend && npm ci && npm test && npx tsc --noEmit
```

## Pull requests
- One change per pull request, with a test where behaviour changes.
- Run the commands above before pushing; CI runs them plus the browser tests in `e2e/`.
- Describe what changed and how you checked it. Do not include patient or real pharmacy data in tests or screenshots.
- Report security problems privately through the repository's security advisory page, not as a public issue.

By contributing you agree your work is released under the project licence (AGPL-3.0).
