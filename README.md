# Vivek-AI-Assistant
This is a personal AI Interview Assistant


1.
Overview & Feature Highlights
◦
What the app is: a cross-platform (macOS & Windows) floating transparent AI desktop overlay built with Electron + React + Vite.
◦
Core capabilities:
▪
Multi-Provider AI: Supports Google Gemini, OpenAI (ChatGPT), and Anthropic (Claude) with automatic model discovery & latency probing.
▪
Live Meeting Ear (English): Dual-track call + mic audio capture, silence/VAD detection, smart question filtering, and real-time captions.
▪
Screen Capture & Stacked Multi-Screen Solve: Snap once or stack multiple scrolled screenshots before solving.
▪
Camera-Gaze Teleprompter: Top-center cue card aligned under the webcam with auto-scroll.
▪
Resume & JD Personalization: Local extraction for .pdf, .docx, .rtf, .txt, and .md.
▪
Session History: Auto-saved sessions with load, markdown export, and Delete All support.
2.
Prerequisites & Quick Start (Mac & Windows)
◦
Requirements: Node.js v20+ and npm.
◦
Run commands (from package.json):
npm install
npm run electron:dev   # Builds Vite bundle and launches Electron
npm run check          # Runs ESLint, unit tests, and production build
◦
Platform note:
▪
macOS: Uses precompiled native Swift binaries in electron/native/ (extract-pdf.swift and system-audio.swift), with automatic unpdf JS fallback.
▪
Windows: Runs out of the box using pure-JS unpdf + Electron WASAPI loopback (getDisplayMedia)—no Xcode/Swift or virtual audio drivers required.
3.
First-Time API Key Setup (Including Claude + Meeting Ear Caveat)
◦
How to open Settings (⚙), choose Gemini / ChatGPT / Claude, paste an API key, click Scan Models, and save.
◦
Important note for Claude users: Claude does not accept raw audio clips natively. Document clearly that if someone selects Claude and wants Live Meeting Ear, they should also add a Gemini or OpenAI key in its tab (Meeting Ear automatically uses it for English speech-to-text, then streams the answer via Claude).
4.
Required OS Permissions (Prevents the #1 User Issue)
◦
macOS: In System Settings → Privacy & Security, grant Screen & System Audio Recording and Microphone permissions to Electron (or Terminal / VS Code if launching via npm run electron:dev).
◦
Windows: Ensure Microphone access is enabled in Windows Settings → Privacy & security → Microphone.
5.
Global Keyboard Shortcuts Reference
◦
Because global hotkeys were removed from the in-app UI, README.md is the primary place users will find them (registered in main.cjs):
▪
Cmd/Ctrl + Shift + Enter — Smart Trigger (solve queued snaps / answer active speech / snap & solve)
▪
Cmd/Ctrl + Shift + E — Toggle Live Meeting Ear
▪
Cmd/Ctrl + Shift + S — Capture Full Screen (press again to stack parts)
▪
Cmd/Ctrl + Shift + L — Toggle Camera-Gaze Teleprompter
▪
Cmd/Ctrl + Shift + M — Minimize to floating logo / restore
▪
Cmd/Ctrl + Shift + T — Toggle click-through mode
▪
Cmd/Ctrl + Shift + G — Show / hide overlay
▪
Cmd/Ctrl + Shift + Q — Quit app
▪
Ctrl + Shift + ↑ / ↓ — Scroll answer without losing window focus
▪
Ctrl + Shift + ← / → — Previous / next Q&A turn in Teleprompter
▪
Ctrl + Shift + 1 / 2 / 3 — Quick follow-up (Shorter / Deeper / Code Example)
6.
Security & Privacy Architecture
◦
Explain that API keys are encrypted via OS storage (safeStorage: macOS Keychain / Windows DPAPI) in the Electron main process (main.cjs), never exposed to the React renderer, and all AI calls go through aiProxy.cjs with a locked CSP (connect-src 'self').
◦
Mention that setContentProtection(true) hides the overlay from most screen shares/screenshots (while noting users should test with their specific meeting client/OS).
7.
Troubleshooting Quick Tips
◦
Meeting Ear hears nothing → check OS audio/mic permissions (or ensure a Gemini/OpenAI key is present when using Claude).
◦
Global shortcut doesn't fire → another app or OS shortcut already claimed that key combo (logged as a warning in the terminal).
