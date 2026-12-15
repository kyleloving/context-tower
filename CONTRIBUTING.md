# Contributing to Context Tower

Use Node 22.19 or newer. Run `npm test` from the checkout. The tests use Node's built-in test runner and require no package installation. Use `npm run demo` for the standalone renderer.

## Checking the native panel

Use Pi 1.10.0 in a disposable project. Run `npm start` from this checkout or install the checkout with `pi install .` and launch `pi` separately. Avoid loading the extension twice. Use a local test provider or only prompts you are comfortable sharing with your provider.

- Select an older turn with F4 and the arrow keys. Verify forget, restore, protect, edit, and undo.
- Check the next request and the original transcript separately. A tool call and its results must stay together.
- Check the latest turn and busy locks, then resume the session and switch branches.
- Resize below 90 columns and confirm Esc restores prompt focus.

## Code boundaries

Keep Pi layout compatibility checks in `extensions/agent.ts`. Pi supplies the host UI modules. Test projection changes in `tests/core.test.mjs` or `tests/tower.test.mjs` and persistence changes in `tests/session.test.mjs`. Include legacy session and branch replay cases for format changes.

Before submitting, run `npm pack --dry-run` and `git diff --check`. Use synthetic fixtures. Keep local session logs, provider credentials and personal paths out of changes and screenshots.
