# Rimline TR

Web app for the Rimline short-scale acoustic-electric guitar: TS EQ, tuner, recorder and looper, percussion control and an Auto-EQ with a step-by-step guide. It installs on a phone or PC and works offline.

Open it at https://basixmaster.github.io/Rimline_TR_App/ once GitHub Pages is on (Settings, Pages, "Deploy from a branch", `main`, `/ (root)`).

- **Phone:** Chrome on Android. Use "Add to Home screen" to install it.
- **PC:** Chrome or Edge, with Bluetooth or USB-C.
- **No guitar needed:** Demo mode works without one. Bluetooth and USB have been tested only with simulated devices so far.

Recordings stay in the browser on your device. The app has no server and sends nothing out.

To run it locally: `python -m http.server 8000 --bind 127.0.0.1`, then open http://localhost:8000/.
