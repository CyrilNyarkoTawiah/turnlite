# TurnLite PWA

Turnitin-style originality checking that runs entirely in your browser:
8-word k-gram + winnowing fingerprinting, exact match extension, and the
standard parameters (exclude quotes / bibliography / small matches).
Hosted on GitHub Pages; installable on your phone.

## What it checks against

- Your saved papers (stored per-device in the browser's IndexedDB)
- Academic web sources: OpenAlex and Semantic Scholar (keyless)
- Optional: a Serper.dev API key (stored in your browser) for Google-style search

Documents never leave your device except short search phrases.

## Install on your phone

1. Open the live URL in Chrome.
2. Menu -> Add to Home screen (or tap Install when offered).

## Notes

- The AI-polish percentage is an indicative heuristic, not a verified detector.
- Data is per-device: papers and history saved on the phone are separate from
  the desktop version (C:\Users\Cyril\dev\turnlite), which has full-page web
  fetching and folder ingestion.

## Dev

```
node --test tests/     # engine tests
python -m http.server  # local serve
```
