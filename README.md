# tomGRIM // VFX

Music-reactive WebGL fluid/smoke for [vfx.thomasgrim.com](https://vfx.thomasgrim.com).

Built on **[WebGL-Fluid-Simulation](https://github.com/PavelDoGreat/WebGL-Fluid-Simulation)** by Pavel Dobryakov
(MIT License, see `LICENSE`). Modified: promo/analytics removed, restyled options panel, audio-reactive layer, media player.

- `script.js`: the fluid sim (original, lightly patched; Pointer Events for mouse/touch/multi-touch)
- `reactive.js`: Web Audio AnalyserNode -> kicks fire splats, mids/highs drive hue and splat count, energy drives vorticity and bloom
- `player.js`: player, track list, fullscreen, options toggle, keyboard shortcuts
- Tracks and audio are read from thomasgrim.com (`tracks.json`, `assets/audio/*`, CORS `*`); `tracks.fallback.json` is a backup copy.

Keys: Space play/pause, N/B next/previous, F full screen, H hide player, O options, P pause sim, R random splats.
Deep link: `?t=passing-high`.
