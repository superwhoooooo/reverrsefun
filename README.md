# Reverse Speak 🔁

A browser game for saying things backwards.

1. **🎤 Record** a short sentence.
2. **🔁 Play Reversed** to hear it backwards.
3. **🗣️ Record Reverse Speak**: try to *say* the backwards version.
4. **✅ Result**: your attempt gets flipped forwards and compared with the original.
   You get a 0–100% match score. Then play "Your attempt flipped" to hear what you actually said.

No accounts, no servers, no libraries. Audio never leaves your browser.

## Run locally

The microphone only works on `https://` or `http://localhost`, so serve the folder instead of opening the file directly:

```sh
npm run dev
```

Then open <http://localhost:8000>. There's nothing to install: it uses a tiny built-in Node server (`dev-server.js`). To use another port, run `PORT=3000 npm run dev`. Without Node, `python3 -m http.server 8000` works too.

## Publish on GitHub Pages

1. Push this folder to a GitHub repo, with these files at the repo root.
2. In the repo, open **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, then branch `main` and folder `/ (root)`. Save.
4. After a minute the game is live at `https://<your-username>.github.io/<repo-name>/`.

## How the score works

`scoring.js` turns both clips into MFCC features, which are a compact "fingerprint" of the speech sounds in each slice of time. It then lines them up with Dynamic Time Warping, so talking faster or slower doesn't count against you. Silence at the start and end is trimmed and volume is normalized first. The alignment distance is mapped onto a 0–100% curve.

It's a sound-similarity score, not speech recognition, so it's a fun guide rather than a strict judge.

## Files

| File | What it does |
| --- | --- |
| `index.html` | Page layout |
| `style.css` | Styles (light and dark mode, mobile friendly) |
| `game.js` | Recording, playback, reversing and the game flow |
| `scoring.js` | Sound-match scoring (MFCC + DTW), no browser APIs |
