# Vivek-AI-Assistant
This is a personal AI Interview Assistant

# AI Desktop Overlay
 
A cross-platform (macOS & Windows) floating, transparent AI assistant overlay built with **Electron + React + Vite**. It sits on top of your screen, listens to your meetings, reads your screen, and answers using the AI provider of your choice.
 
---
 
## Table of Contents
 
- [Features](#features)
- [Prerequisites & Quick Start](#prerequisites--quick-start)
- [First-Time API Key Setup](#first-time-api-key-setup)
- [Required OS Permissions](#required-os-permissions)
- [Global Keyboard Shortcuts](#global-keyboard-shortcuts)
- [Security & Privacy](#security--privacy)
- [Troubleshooting](#troubleshooting)
- [Responsible Use](#responsible-use)
---
 
## Features
 
| Feature | Description |
|---|---|
| **Multi-Provider AI** | Supports Google Gemini, OpenAI (ChatGPT) and Anthropic (Claude), with automatic model discovery and latency probing. |
| **Live Meeting Ear (English)** | Dual-track capture (call audio + microphone), silence/VAD detection, smart question filtering and real-time captions. |
| **Screen Capture & Stacked Multi-Screen Solve** | Snap once, or stack multiple scrolled screenshots before solving. |
| **Camera-Gaze Teleprompter** | Top-center cue card aligned under your webcam, with auto-scroll. |
| **Resume & JD Personalization** | Local text extraction for `.pdf`, `.docx`, `.rtf`, `.txt` and `.md`. |
| **Session History** | Sessions are auto-saved, can be loaded again, exported as Markdown, and wiped with **Delete All**. |
 
---
 
## Prerequisites & Quick Start
 
**Requirements:** Node.js **v20+** and npm.
 
```bash
npm install
npm run electron:dev   # Builds the Vite bundle and launches Electron
npm run check          # Runs ESLint, unit tests and a production build
```
 
### Platform notes
 
- **macOS** – Uses precompiled native Swift binaries in `electron/native/` (`extract-pdf.swift` and `system-audio.swift`), with an automatic `unpdf` JS fallback.
- **Windows** – Works out of the box using pure-JS `unpdf` and Electron's WASAPI loopback (`getDisplayMedia`). No Xcode/Swift or virtual audio drivers required.
---
 
## First-Time API Key Setup
 
1. Open **Settings** (⚙).
2. Choose a provider: **Gemini**, **ChatGPT** or **Claude**.
3. Paste your API key.
4. Click **Scan Models**.
5. Save.
> **⚠️ Important for Claude users**
> Claude does not accept raw audio clips natively. If you select Claude and want to use **Live Meeting Ear**, also add a **Gemini or OpenAI key** in its tab. Meeting Ear automatically uses that key for English speech-to-text, then streams the answer through Claude.
 
---
 
## Required OS Permissions
 
Missing permissions are the most common cause of issues, so set these up first.
 
### macOS
 
Go to **System Settings → Privacy & Security** and grant the following to **Electron** (or to **Terminal / VS Code** if you launch with `npm run electron:dev`):
 
- Screen & System Audio Recording
- Microphone
Restart the app after granting permissions.
 
### Windows
 
Make sure microphone access is enabled in **Settings → Privacy & security → Microphone**.
 
---
 
## Global Keyboard Shortcuts
 
Global hotkeys are registered in `main.cjs`. Use `Cmd` on macOS and `Ctrl` on Windows.
 
| Shortcut | Action |
|---|---|
| `Cmd/Ctrl + Shift + Enter` | **Smart Trigger**: solve queued snaps / answer active speech / snap & solve |
| `Cmd/Ctrl + Shift + E` | Toggle Live Meeting Ear |
| `Cmd/Ctrl + Shift + S` | Capture full screen (press again to stack parts) |
| `Cmd/Ctrl + Shift + L` | Toggle Camera-Gaze Teleprompter |
| `Cmd/Ctrl + Shift + M` | Minimize to floating logo / restore |
| `Cmd/Ctrl + Shift + T` | Toggle click-through mode |
| `Cmd/Ctrl + Shift + G` | Show / hide overlay |
| `Cmd/Ctrl + Shift + Q` | Quit app |
| `Ctrl + Shift + ↑ / ↓` | Scroll the answer without losing window focus |
| `Ctrl + Shift + ← / →` | Previous / next Q&A turn in Teleprompter |
| `Ctrl + Shift + 1 / 2 / 3` | Quick follow-up: **Shorter** / **Deeper** / **Code Example** |
 
---
 
## Security & Privacy
 
- **Encrypted key storage** – API keys are encrypted with the OS keystore via Electron `safeStorage` (macOS Keychain / Windows DPAPI) in the main process (`main.cjs`).
- **Keys never reach the renderer** – The React UI never sees your API keys.
- **Single AI gateway** – All AI calls go through `aiProxy.cjs`, and the renderer runs under a locked Content Security Policy (`connect-src 'self'`).
- **Content protection** – `setContentProtection(true)` hides the overlay from most screen shares and screenshots. Behavior varies by OS and meeting client, so **always test with your specific setup** before relying on it.
- **Local resume parsing** – Resume and JD files are extracted locally on your machine.
---
 
## Troubleshooting
 
| Problem | Fix |
|---|---|
| **Meeting Ear hears nothing** | Check OS audio and microphone permissions. If you're using Claude, make sure a Gemini or OpenAI key is also saved. |
| **Global shortcut doesn't fire** | Another app or OS shortcut has already claimed that key combination. A warning is logged in the terminal. |
 
---
 
## Responsible Use
 
This tool is meant as a personal productivity and accessibility aid. You are responsible for following the rules of your employer, school, interviewer or exam provider, and for complying with local laws on recording audio. Always get consent where it is required.
 
---
 
## License
 
Add your license here (e.g. MIT).
 
