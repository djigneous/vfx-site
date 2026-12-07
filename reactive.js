'use strict';
/*
  tomGRIM // VFX audio-reactive layer.
  Web Audio AnalyserNode -> bands (defaults match "lows big/hard, mids medium, highs small-but-many"):
    bass   (35-150 Hz)   onset detector -> few large, high-force radial bursts
    snare  (1.5-4 kHz)   onset detector -> side splats
    mids   (300-2 kHz)   orbiting emitters, medium radius and force
    highs  (4-12 kHz)    sparkle swarm: many tiny low-force splats, count follows high energy
    centroid + highs     -> color hue (COLOR_RAND adds per-splat hue/sat jitter)
    overall energy       -> vorticity (CURL) and bloom intensity
  With no music playing there is a gentle ambient drift. Band sliders and reactivity scale the effect.
*/
(function () {
    const F = window.FLUID;
    const cfg = F.config, base = F.base;
    const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
    const TAU = Math.PI * 2;

    const S = {
        ctx: null, an: null, freq: null, time: null, audio: null,
        playing: false, bpm: 120, fallback: false,
        bass: 0, mid: 0, high: 0, snare: 0, energy: 0, eNorm: 0.3, peak: 0.2, centroid: 0.5,
        hue: 0.52, t: 0, onsets: 0, snares: 0, splats: 0, lastKick: -9, lastSnare: -9, flatT: 0,
        avgBass: 0, prevBass: 0, avgSnare: 0, prevSnare: 0, acc: { hi: 0, mid: 0, amb: 0 }, lastBeat: 0, beatPulse: 0
    };
    window.VFX = S;

    S.init = function (audio) {
        if (S.ctx) return S.ctx.resume();
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return Promise.resolve();
        S.audio = audio;
        S.ctx = new AC();
        const src = S.ctx.createMediaElementSource(audio);
        S.an = S.ctx.createAnalyser();
        S.an.fftSize = 2048;
        S.an.smoothingTimeConstant = 0.35;
        src.connect(S.an);
        S.an.connect(S.ctx.destination);
        S.freq = new Uint8Array(S.an.frequencyBinCount);
        S.time = new Uint8Array(S.an.fftSize);
        return S.ctx.resume();
    };

    function band(lo, hi) {
        const hz = S.ctx.sampleRate / S.an.fftSize;
        const a = Math.max(1, Math.floor(lo / hz)), b = Math.min(S.freq.length - 1, Math.ceil(hi / hz));
        let s = 0;
        for (let i = a; i <= b; i++) s += S.freq[i];
        return s / ((b - a + 1) * 255);
    }

    function emit(x, y, dx, dy, hue, val, radius) {
        const r = clamp(base.COLOR_RAND, 0, 1);
        const h = ((hue + (Math.random() - 0.5) * 2 * r) % 1 + 1) % 1;
        const sat = 1 - r * Math.random() * 0.55;
        const c = F.HSVtoRGB(h, sat, 1);
        F.splat(x, y, dx, dy, { r: c.r * val, g: c.g * val, b: c.b * val }, radius);
        S.splats++;
    }

    function analyse(dt) {
        S.an.getByteFrequencyData(S.freq);
        S.an.getByteTimeDomainData(S.time);
        // overall energy from the waveform RMS
        let sq = 0;
        for (let i = 0; i < S.time.length; i++) { const v = (S.time[i] - 128) / 128; sq += v * v; }
        const rms = Math.sqrt(sq / S.time.length);
        const bass = band(35, 150), snare = band(1500, 4000);
        S.mid = band(300, 2000); S.high = band(4000, 12000);
        S.energy += (rms - S.energy) * (rms > S.energy ? 0.5 : 0.08);
        S.peak = Math.max(S.energy, S.peak * 0.9993);
        S.eNorm = clamp(S.energy / Math.max(S.peak, 0.12), 0, 1);
        // spectral centroid on a log scale, 100 Hz .. 10 kHz
        const hz = S.ctx.sampleRate / S.an.fftSize;
        let num = 0, den = 0;
        for (let i = Math.floor(100 / hz); i < Math.min(S.freq.length, Math.floor(10000 / hz)); i++) { num += i * S.freq[i]; den += S.freq[i]; }
        if (den > 0) S.centroid += (clamp(Math.log2(Math.max(num / den * hz, 100) / 200) / Math.log2(40), 0, 1) - S.centroid) * 0.1;
        S.bass = bass; S.snare = snare;
        S.flatT = (bass + S.mid + S.high) < 0.002 ? S.flatT + dt : 0;
        // adaptive onset detection (value above its running average and rising)
        const sense = base.SENSE;
        let kick = 0, sn = 0;
        const dB = bass - S.avgBass;
        if (dB > 0.055 / sense && bass > 0.28 && bass - S.prevBass > 0.008 && S.t - S.lastKick > 0.13) kick = clamp(dB / 0.28, 0.25, 1);
        const dS = snare - S.avgSnare;
        if (dS > 0.065 / sense && snare > 0.22 && snare - S.prevSnare > 0.012 && S.t - S.lastSnare > 0.18) sn = clamp(dS / 0.3, 0.25, 1);
        S.avgBass += (bass - S.avgBass) * Math.min(1, dt * 3.2); S.prevBass = bass;
        S.avgSnare += (snare - S.avgSnare) * Math.min(1, dt * 3.2); S.prevSnare = snare;
        return { kick, sn };
    }

    function syntheticOnsets(dt) {
        // safety net if the analyser returns nothing (e.g. blocked audio): follow the track's BPM
        const per = 60 / S.bpm;
        S.eNorm = 0.55 + 0.25 * Math.sin(S.t * 1.3);
        S.mid = 0.35 + 0.15 * Math.sin(S.t * 2.1); S.high = 0.25 + 0.1 * Math.sin(S.t * 3.7);
        let kick = 0;
        if (S.t - S.lastBeat >= per) { S.lastBeat = S.t; kick = 0.75; }
        return { kick, sn: 0 };
    }

    window.vfxFrame = function (dt) {
        S.t += dt;
        const react = base.REACT;
        let on = { kick: 0, sn: 0 };
        const live = S.ctx && S.playing && S.audio && !S.audio.paused;
        if (live) {
            on = analyse(dt);
            if (S.flatT > 1.2) { if (!S.fallback) console.warn('VFX: analyser is silent, using BPM fallback'); S.fallback = true; }
            if (S.fallback) on = syntheticOnsets(dt);
        } else {
            // decay toward calm
            S.eNorm += (0.12 - S.eNorm) * Math.min(1, dt * 2); S.mid *= 0.9; S.high *= 0.9; S.bass *= 0.9;
        }
        const amb = live ? 0.12 : 1;

        // overall energy -> vorticity and bloom (smoothed around the user's base values)
        const e = live ? S.eNorm : 0.15;
        const curlT = base.CURL * (0.55 + (e - 0.3) * 1.5 * react + 0.45 * react * e);
        const bloomT = base.BLOOM_INTENSITY * (0.75 + e * 0.65 * react);
        cfg.CURL += (curlT - cfg.CURL) * Math.min(1, dt * 6);
        cfg.BLOOM_INTENSITY += (bloomT - cfg.BLOOM_INTENSITY) * Math.min(1, dt * 8);

        // hue: centroid (mids/highs) + slow drift
        const hueT = 0.52 + S.centroid * 0.95 + S.high * 0.2 + S.t * 0.01;
        let dh = ((hueT - S.hue) % 1 + 1.5) % 1 - 0.5;
        S.hue += dh * Math.min(1, dt * 1.6);

        let budget = 18;
        const asp = F.canvas.width / F.canvas.height;
        const bassR = base.BASS, midR = base.MID, highR = base.HIGH;

        // bass kick: few large, forceful radial bursts from around the centre
        if (on.kick > 0) {
            S.lastKick = S.t; S.onsets++; S.beatPulse = on.kick;
            const st = on.kick;
            const n = Math.min(5, 1 + Math.round(st * 2 * (0.65 + 0.35 * bassR)));
            const a0 = Math.random() * TAU;
            S.hue += 0.035;
            for (let i = 0; i < n && budget > 0; i++, budget--) {
                const a = a0 + i * TAU / n + (Math.random() - 0.5) * 0.35;
                const r = 0.03 + Math.random() * 0.14;
                const x = 0.5 + Math.cos(a) * r * (asp > 1 ? 1 / asp : 1), y = 0.5 + Math.sin(a) * r * (asp > 1 ? 1 : asp);
                const f = (2800 + 7800 * st) * (0.65 + 0.45 * react) * bassR;
                emit(x, y, Math.cos(a) * f, Math.sin(a) * f, S.hue + i * 0.07, 0.26 + st * 0.55, cfg.SPLAT_RADIUS * (1.2 + st * 1.15) * (0.7 + 0.3 * bassR));
            }
        }
        // snare / clap: two inward side splats (scaled with mid response)
        if (on.sn > 0) {
            S.lastSnare = S.t; S.snares++;
            for (const side of [0.08, 0.92]) {
                if (budget-- <= 0) break;
                emit(side, 0.3 + Math.random() * 0.4, (side < 0.5 ? 1 : -1) * (1200 + 2600 * on.sn) * midR, (Math.random() - 0.5) * 900, S.hue + 0.3, 0.18 + on.sn * 0.3, cfg.SPLAT_RADIUS * (0.5 + on.sn * 0.4));
            }
        }
        if (live) {
            // highs: sparkle swarm — many tiny low-force splats, count follows high-band energy
            S.acc.hi += Math.pow(S.high * 2.8, 1.3) * dt * 52 * react * highR;
            while (S.acc.hi >= 1 && budget > 0) {
                S.acc.hi -= 1; budget--;
                const f = 320 + S.high * 180;
                emit(Math.random(), Math.random(), (Math.random() - 0.5) * f, (Math.random() - 0.5) * f, S.hue + 0.25 + Math.random() * 0.2, 0.1 + S.high * 0.28, cfg.SPLAT_RADIUS * 0.13);
            }
            S.acc.hi = Math.min(S.acc.hi, 4);
            // mids: two orbiting emitters, medium radius and force
            S.acc.mid += S.mid * S.mid * 4 * dt * 18 * react * midR;
            while (S.acc.mid >= 1 && budget > 0) {
                S.acc.mid -= 1; budget--;
                const k = Math.random() < 0.5 ? 0 : 1, ph = S.t * (0.55 + k * 0.23) + k * 3.1;
                const x = 0.5 + 0.34 * Math.cos(ph) / Math.max(asp, 1) * Math.min(asp, 1.8), y = 0.5 + 0.3 * Math.sin(ph * 1.3);
                const f = (700 + S.mid * 2000) * midR;
                emit(x, y, -Math.sin(ph) * f, Math.cos(ph * 1.3) * f, S.hue + k * 0.4, 0.14 + S.mid * 0.3, cfg.SPLAT_RADIUS * 0.55);
            }
            S.acc.mid = Math.min(S.acc.mid, 2);
        }
        // ambient drift (strong when no music, a whisper during music)
        S.acc.amb += dt * 0.9 * amb;
        if (S.acc.amb >= 1 && budget > 0) {
            S.acc.amb -= 1;
            const ph = S.t * 0.2;
            const x = 0.5 + 0.38 * Math.cos(ph) , y = 0.5 + 0.3 * Math.sin(ph * 1.7);
            emit(x, y, -Math.sin(ph) * 450, Math.cos(ph * 1.7) * 450, S.hue + Math.random() * 0.15, 0.12 + Math.random() * 0.12, cfg.SPLAT_RADIUS * 0.9);
        }
        S.beatPulse *= 0.9;
    };
})();
