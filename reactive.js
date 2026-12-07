'use strict';
/*
  tomGRIM // VFX audio-reactive layer.
  Web Audio AnalyserNode -> bands, drawn from the centre outward:
    bass   (35-150 Hz)     onset + energy -> big vertical bursts (the +)
    mids   (300-3 kHz)     vocals/mids    -> medium diagonal bursts to the corners (the X)
    highs  (3.5-12 kHz)    energy         -> small horizontal bursts (the +)
    centroid + highs       -> color hue (COLOR_RAND adds per-splat hue/sat jitter)
    overall energy         -> vorticity (CURL) and bloom intensity (softened; SPEED scales motion)
  A beat clock (PLL on the track BPM, phase-corrected from kicks) fires a vertical
  bass burst on every beat. Highs are horizontal; mids go to the corners (the X).
  MIC mode feeds the same analyser from getUserMedia (player paused); INTERNAL uses
  getDisplayMedia audio (video track stopped). With no track BPM, the beat clock
  follows a detected tempo or kick-driven bursts.
  Default source is MIC, but the permission prompt waits for a user tap.
  With no music playing there is a gentle ambient drift.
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
        nBass: 0, nMid: 0, nHigh: 0, peakBass: 0.08, peakMid: 0.08, peakHigh: 0.08,
        hue: 0.52, t: 0, onsets: 0, snares: 0, splats: 0, lastKick: -9, lastSnare: -9, flatT: 0,
        avgBass: 0, prevBass: 0, avgSnare: 0, prevSnare: 0,
        acc: { hi: 0, mid: 0, lo: 0, amb: 0 }, lastBeat: 0, beatPulse: 0,
        splatOrigin: null, lastSplatSlot: -1, suppressSplatSlot: true,
        bandSplats: { bass: 0, mid: 0, high: 0, auto: 0 },
        axis: { bass: { x: 0, y: 0, n: 0 }, mid: { x: 0, y: 0, n: 0 }, high: { x: 0, y: 0, n: 0 } },
        clock: {
            origin: 0, lastSlot: -1, suppress: true, lastBeatAud: -9, pending: 0,
            flipHits: 0, goodHits: 0,
            stats: { beats: 0, visuals: 0, kicks: 0, strongKicks: 0, merged: 0, errors: [] }
        },
        source: 'player', micOn: false, micStream: null, micSrc: null, micGainNode: null, mediaSrc: null,
        micLevel: 0, micPeak: 0, micMsg: '', micCalT: 0, rollRms: 0.02,
        detectedBpm: 0, kickTimes: [], kickBurst: 0
    };
    window.VFX = S;

    S.init = function (audio) {
        if (S.ctx) return S.ctx.resume();
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return Promise.resolve();
        S.audio = audio || S.audio || document.getElementById('aud');
        S.ctx = new AC();
        S.mediaSrc = S.ctx.createMediaElementSource(S.audio);
        S.an = S.ctx.createAnalyser();
        S.an.fftSize = 2048;
        S.an.smoothingTimeConstant = 0.35;
        S.micGainNode = S.ctx.createGain();
        S.micGainNode.gain.value = 1;
        S.mediaSrc.connect(S.an);
        S.an.connect(S.ctx.destination);
        S.freq = new Uint8Array(S.an.frequencyBinCount);
        S.time = new Uint8Array(S.an.fftSize);
        return S.ctx.resume();
    };

    function disconnectSafe (node) { if (node) { try { node.disconnect(); } catch (e) {} } }

    S.syncMicUI = function () {
        document.body.classList.toggle('mic', !!S.micOn);
        const tab = document.getElementById('mic-tab');
        if (tab) {
            tab.setAttribute('aria-pressed', S.micOn ? 'true' : 'false');
            tab.title = S.micOn ? 'Switch back to the player' : 'Microphone input';
        }
        const msg = document.getElementById('mic-msg');
        if (msg) {
            msg.textContent = S.micMsg || '';
            msg.classList.toggle('show', !!S.micMsg);
            msg.classList.toggle('action', !!S.pendingInput);
        }
        if (window.VFXSyncMicUI) window.VFXSyncMicUI();
        if (window.placeEdgeChrome) {}
        try { window.dispatchEvent(new Event('resize')); } catch (e) {}
    };

    function supportsInternalAudio () {
        if (window.vfxSupportsInternalAudio) return window.vfxSupportsInternalAudio();
        if (!window.isSecureContext) return false;
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') return false;
        const ua = navigator.userAgent || '';
        if (/Mobi|Android|iPhone|iPad|iPod/i.test(ua)) return false;
        if (/Firefox/i.test(ua)) return false;
        if (/Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR/i.test(ua)) return false;
        return true;
    }
    S.supportsInternalAudio = supportsInternalAudio;

    S.pendingInput = null;

    S.armPending = function (mode) {
        S.pendingInput = mode;
        S.micOn = false;
        S.source = mode;
        base.SOURCE = mode;
        S.micMsg = mode === 'internal' ? 'tap to share audio' : 'tap to enable mic';
        S.syncMicUI();
    };

    S.noteGesture = function () {
        if (!S.pendingInput) return Promise.resolve();
        const m = S.pendingInput;
        S.pendingInput = null;
        if (m === 'internal') return S.startInternal();
        return S.startMic();
    };

    S.setSource = function (mode, opts) {
        const want = (mode === 'mic' || mode === 'internal') ? mode : 'player';
        if (want === 'internal' && !supportsInternalAudio()) {
            S.micMsg = "internal audio isn't available in this browser";
            S.pendingInput = null;
            S.stopCapture();
            S.micMsg = "internal audio isn't available in this browser";
            S.syncMicUI();
            return Promise.resolve();
        }
        if (want === 'player') {
            S.pendingInput = null;
            S.stopCapture();
            return Promise.resolve();
        }
        if (opts && opts.defer) {
            S.stopCapture({ keepSource: true });
            S.armPending(want);
            return Promise.resolve();
        }
        if (want === 'internal') return S.startInternal();
        return S.startMic();
    };

    function fallbackToPlayer (msg) {
        S.pendingInput = null;
        S.micOn = false;
        S.source = 'player';
        base.SOURCE = 'player';
        S.micMsg = msg || '';
        S.syncMicUI();
    }

    function connectCaptureStream (stream, kind) {
        if (S.audio && !S.audio.paused) S.audio.pause();
        disconnectSafe(S.mediaSrc);
        disconnectSafe(S.an);
        disconnectSafe(S.micSrc);
        if (S.micStream) S.micStream.getTracks().forEach(function (tr) { tr.stop(); });
        S.micStream = stream;
        S.micSrc = S.ctx.createMediaStreamSource(stream);
        if (!S.micGainNode) { S.micGainNode = S.ctx.createGain(); }
        S.micGainNode.gain.value = base.MIC_AUTO ? 1 : (base.MIC_GAIN || 1);
        S.micSrc.connect(S.micGainNode);
        S.micGainNode.connect(S.an);
        // do not route capture to speakers (feedback / double audio)
        S.source = kind;
        S.micOn = true;
        S.pendingInput = null;
        S.micMsg = '';
        S.micCalT = 0;
        S.rollRms = 0.02;
        S.micLevel = 0;
        S.micPeak = 0;
        S.detectedBpm = 0;
        S.kickTimes = [];
        S.kickBurst = 0;
        S.fallback = false;
        S.flatT = 0;
        S.resetBarGrid(false);
        S.syncMicUI();
    }

    S.startMic = function () {
        if (S.micOn && S.source === 'mic' && S.micStream) return Promise.resolve();
        const aud = S.audio || document.getElementById('aud');
        return Promise.resolve(S.init(aud)).then(function () {
            if (!window.isSecureContext) {
                fallbackToPlayer('mic needs https');
                return;
            }
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                fallbackToPlayer('no mic');
                return;
            }
            return navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
            }).then(function (stream) {
                return Promise.resolve(S.ctx && S.ctx.resume()).then(function () { return stream; });
            }).then(function (stream) {
                connectCaptureStream(stream, 'mic');
            }).catch(function (e) {
                const name = (e && e.name) || '';
                if (name === 'NotAllowedError' || name === 'PermissionDeniedError') fallbackToPlayer('mic permission denied');
                else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') fallbackToPlayer('no mic found');
                else fallbackToPlayer('mic unavailable');
            });
        });
    };

    S.startInternal = function () {
        if (!supportsInternalAudio()) {
            fallbackToPlayer("internal audio isn't available in this browser");
            return Promise.resolve();
        }
        if (S.micOn && S.source === 'internal' && S.micStream) return Promise.resolve();
        const aud = S.audio || document.getElementById('aud');
        return Promise.resolve(S.init(aud)).then(function () {
            if (!window.isSecureContext) {
                fallbackToPlayer('internal audio needs https');
                return;
            }
            return navigator.mediaDevices.getDisplayMedia({ audio: true, video: true }).then(function (stream) {
                return Promise.resolve(S.ctx && S.ctx.resume()).then(function () { return stream; });
            }).then(function (stream) {
                stream.getVideoTracks().forEach(function (tr) { tr.stop(); stream.removeTrack(tr); });
                if (!stream.getAudioTracks().length) {
                    stream.getTracks().forEach(function (tr) { tr.stop(); });
                    fallbackToPlayer('no audio in that share');
                    return;
                }
                stream.getAudioTracks().forEach(function (tr) {
                    tr.addEventListener('ended', function () {
                        if (S.source === 'internal') S.stopCapture();
                    });
                });
                connectCaptureStream(stream, 'internal');
            }).catch(function (e) {
                const name = (e && e.name) || '';
                if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'AbortError') fallbackToPlayer('share cancelled');
                else fallbackToPlayer('internal audio unavailable');
            });
        });
    };

    S.stopCapture = function (opts) {
        const keep = opts && opts.keepSource;
        S.micOn = false;
        if (!keep) {
            S.source = 'player';
            base.SOURCE = 'player';
            S.pendingInput = null;
            S.micMsg = '';
        }
        disconnectSafe(S.micSrc); S.micSrc = null;
        disconnectSafe(S.micGainNode);
        if (S.micStream) { S.micStream.getTracks().forEach(function (tr) { tr.stop(); }); S.micStream = null; }
        if (S.mediaSrc && S.an && S.ctx) {
            disconnectSafe(S.mediaSrc);
            disconnectSafe(S.an);
            S.mediaSrc.connect(S.an);
            S.an.connect(S.ctx.destination);
        }
        S.micLevel = 0;
        S.micPeak = 0;
        S.syncMicUI();
    };
    S.stopMic = S.stopCapture;

    S.resetBarGrid = function (keepOrigin) {
        if (!keepOrigin) {
            S.splatOrigin = null;
            S.clock.origin = 0;
            S.clock.goodHits = 0;
            S.clock.flipHits = 0;
        }
        S.lastSplatSlot = -1;
        S.suppressSplatSlot = true;
        S.clock.lastSlot = -1;
        S.clock.suppress = true;
        S.clock.pending = 0;
    };
    S.resetClockStats = function () {
        S.clock.stats = { beats: 0, visuals: 0, kicks: 0, strongKicks: 0, merged: 0, errors: [] };
    };

    function band(lo, hi) {
        const hz = S.ctx.sampleRate / S.an.fftSize;
        const a = Math.max(1, Math.floor(lo / hz)), b = Math.min(S.freq.length - 1, Math.ceil(hi / hz));
        let s = 0;
        for (let i = a; i <= b; i++) s += S.freq[i];
        return s / ((b - a + 1) * 255);
    }

    function normPeak(raw, key, dt) {
        if (raw > S[key]) S[key] = raw;
        else S[key] = Math.max(0.04, S[key] * Math.exp(-dt * 0.35));
        return clamp(raw / S[key], 0, 1);
    }

    function emit(x, y, dx, dy, hue, val, radius, kind) {
        const r = clamp(base.COLOR_RAND, 0, 1);
        const h = ((hue + (Math.random() - 0.5) * 2 * r) % 1 + 1) % 1;
        const sat = 1 - r * Math.random() * 0.55;
        const c = F.HSVtoRGB(h, sat, 1);
        const spd = clamp(base.SPEED == null ? 1 : base.SPEED, 0, 2);
        F.splat(x, y, dx * spd, dy * spd, { r: c.r * val, g: c.g * val, b: c.b * val }, radius);
        S.splats++;
        if (kind && S.bandSplats[kind] != null) {
            S.bandSplats[kind]++;
            const ax = S.axis[kind];
            if (ax) { ax.x += Math.abs(dx * spd); ax.y += Math.abs(dy * spd); ax.n++; }
        }
        if (S.hueStats) { const jh = ((h - hue) % 1 + 1.5) % 1 - 0.5; S.hueStats.n++; S.hueStats.sum += jh; S.hueStats.sum2 += jh * jh; }
    }

    // angle in UV space, plus a small organic jitter in radians
    function jitter(ang, spread) {
        return ang + (Math.random() - 0.5) * 2 * spread;
    }

    function analyse(dt) {
        S.an.getByteFrequencyData(S.freq);
        S.an.getByteTimeDomainData(S.time);
        let sq = 0;
        for (let i = 0; i < S.time.length; i++) { const v = (S.time[i] - 128) / 128; sq += v * v; }
        const rms = Math.sqrt(sq / S.time.length);
        const bass = band(35, 150), snare = band(1500, 4000);
        S.mid = band(300, 3000); S.high = band(3500, 12000);
        S.energy += (rms - S.energy) * (rms > S.energy ? 0.5 : 0.08);
        S.peak = Math.max(S.energy, S.peak * 0.9993);
        S.eNorm = clamp(S.energy / Math.max(S.peak, 0.12), 0, 1);
        const hz = S.ctx.sampleRate / S.an.fftSize;
        let num = 0, den = 0;
        for (let i = Math.floor(100 / hz); i < Math.min(S.freq.length, Math.floor(10000 / hz)); i++) { num += i * S.freq[i]; den += S.freq[i]; }
        if (den > 0) S.centroid += (clamp(Math.log2(Math.max(num / den * hz, 100) / 200) / Math.log2(40), 0, 1) - S.centroid) * 0.1;
        S.bass = bass; S.snare = snare;
        S.nBass = normPeak(bass, 'peakBass', dt);
        S.nMid = normPeak(S.mid, 'peakMid', dt);
        S.nHigh = normPeak(S.high, 'peakHigh', dt);
        S.flatT = (bass + S.mid + S.high) < 0.002 ? S.flatT + dt : 0;

        const sense = base.SENSE;
        let kick = 0, sn = 0;
        // 0% beat sense ignores kicks; higher lowers the onset threshold
        if (sense > 0) {
            const dB = S.nBass - S.avgBass;
            if (dB > 0.032 / sense && S.nBass > 0.38 && S.nBass - S.prevBass > 0.02 && S.t - S.lastKick > 0.12)
                kick = clamp(dB / 0.22, 0.3, 1);
            const dS = snare - S.avgSnare;
            if (dS > 0.05 / sense && snare > 0.16 && snare - S.prevSnare > 0.01 && S.t - S.lastSnare > 0.16)
                sn = clamp(dS / 0.28, 0.25, 1);
        }
        S.avgBass += (S.nBass - S.avgBass) * Math.min(1, dt * 3.2); S.prevBass = S.nBass;
        S.avgSnare += (snare - S.avgSnare) * Math.min(1, dt * 3.2); S.prevSnare = snare;
        return { kick, sn };
    }

    function syntheticOnsets(dt) {
        const per = 60 / S.bpm;
        S.eNorm = 0.55 + 0.25 * Math.sin(S.t * 1.3);
        S.nMid = S.mid = 0.45 + 0.2 * Math.sin(S.t * 2.1);
        S.nHigh = S.high = 0.35 + 0.15 * Math.sin(S.t * 3.7);
        S.nBass = 0.5 + 0.3 * Math.sin(S.t * (Math.PI * 2 / Math.max(per, 0.25)));
        let kick = 0;
        if (S.t - S.lastBeat >= per) { S.lastBeat = S.t; kick = 0.8; }
        return { kick, sn: 0 };
    }

    function noteKickTempo() {
        S.kickTimes.push(S.t);
        if (S.kickTimes.length > 12) S.kickTimes.shift();
        if (S.kickTimes.length < 4) return;
        const ints = [];
        for (let i = 1; i < S.kickTimes.length; i++) {
            const d = S.kickTimes[i] - S.kickTimes[i - 1];
            if (d >= 0.25 && d <= 1.5) ints.push(d);
        }
        if (ints.length < 3) return;
        ints.sort((a, b) => a - b);
        const bpm = clamp(60 / ints[Math.floor(ints.length / 2)], 40, 240);
        S.detectedBpm = S.detectedBpm ? S.detectedBpm * 0.65 + bpm * 0.35 : bpm;
    }

    function audioTime() {
        if (S.micOn && S.source === 'mic') return S.t;
        if (S.audio && isFinite(S.audio.currentTime)) return S.audio.currentTime;
        return S.t;
    }

    function clockPeriod() {
        const mic = S.micOn && S.source === 'mic';
        const bpm = mic ? (S.detectedBpm || S.bpm || 0) : (S.bpm || 120);
        return bpm > 0 ? 60 / bpm : 0;
    }


    function correctClockFromKick(t, period, strength) {
        if (!period) return;
        const off = (t - S.clock.origin) / period;
        const nearest = Math.round(off);
        const frac = off - nearest;
        const err = frac * period;
        const abs = Math.abs(err);
        // half/double-time: a kick halfway between beats may be 180 out or an off-beat
        if (Math.abs(Math.abs(frac) - 0.5) < 0.08) {
            S.clock.flipHits++;
            if (S.clock.flipHits >= 4) {
                S.clock.origin += period * 0.5;
                S.clock.flipHits = 0;
            }
            return;
        }
        // outlier rejection: far from any beat (and not a simple half/double landing)
        const errHalf = ((t - S.clock.origin) / (period * 0.5) - Math.round((t - S.clock.origin) / (period * 0.5))) * period * 0.5;
        const errDbl = ((t - S.clock.origin) / (period * 2) - Math.round((t - S.clock.origin) / (period * 2))) * period * 2;
        const closest = Math.min(abs, Math.abs(errHalf), Math.abs(errDbl));
        if (closest > 0.12 && Math.abs(frac) > 0.25) return;
        // gentle pull toward the 1x grid when the kick is near a beat
        if (abs <= 0.12 || Math.abs(frac) <= 0.25) {
            S.clock.origin += err * 0.22;
            S.clock.flipHits = 0;
            S.clock.goodHits++;
        }
    }

    function fireBassBurst(st, budget) {
        const react = base.REACT, bassR = base.BASS;
        if (bassR <= 0) return budget;
        const n = Math.min(3, 2 + Math.round(st * (0.4 + 0.5 * bassR)));
        S.hue += 0.03;
        for (let i = 0; i < n && budget > 0; i++, budget--) {
            const dir = (i % 2 === 0) ? 1 : -1;
            const ang = jitter(dir > 0 ? Math.PI / 2 : -Math.PI / 2, 0.18);
            const x = 0.5 + (Math.random() - 0.5) * 0.05;
            const y = 0.5 + dir * (0.02 + Math.random() * 0.06);
            const f = (2880 + 7440 * st) * (0.65 + 0.4 * react) * bassR;
            emit(x, y, Math.cos(ang) * f, Math.sin(ang) * f, S.hue, 0.32 + st * 0.6, (F.config ? F.config.SPLAT_RADIUS : cfg.SPLAT_RADIUS) * (1.35 + st * 1.25) * (0.75 + 0.25 * bassR), 'bass');
        }
        return budget;
    }

    // Process kick onsets for tempo/PLL, then tick the beat clock (vertical bass bursts).
    // Returns remaining splat budget and any off-grid kick that should still burst.
    function runBeatClock(on, budget) {
        const period = clockPeriod();
        const t = audioTime();
        on.clockKick = 0;
        if (!period || !isFinite(t)) {
            if (on.kick > 0) {
                noteKickTempo();
                on.clockKick = on.kick;
            }
            return budget;
        }
        if (on.kick > 0) {
            noteKickTempo();
            S.lastKick = S.t;
            S.onsets++;
            S.clock.stats.kicks++;
            if (S.clock.goodHits === 0 && S.clock.origin === 0 && t > 0.02) {
                S.clock.origin = t - Math.round(t / period) * period;
            }
            const off = (t - S.clock.origin) / period;
            const err = (off - Math.round(off)) * period;
            if (on.kick >= 0.45) {
                S.clock.stats.strongKicks++;
                S.clock.stats.errors.push(err * 1000);
            }
            correctClockFromKick(t, period, on.kick);
            const lastB = S.clock.lastBeatAud;
            const nextB = S.clock.origin + Math.ceil((t - S.clock.origin) / period - 1e-6) * period;
            const near = Math.abs(t - lastB) <= 0.06 || Math.abs(t - nextB) <= 0.06;
            if (near) {
                S.clock.pending = Math.max(S.clock.pending, on.kick);
                S.clock.stats.merged++;
            } else {
                on.clockKick = on.kick;
            }
        }
        const slot = Math.floor((t - S.clock.origin) / period + 1e-4);
        if (S.clock.suppress) {
            S.clock.lastSlot = slot;
            S.clock.suppress = false;
            return budget;
        }
        if (slot !== S.clock.lastSlot && slot >= 0) {
            S.clock.lastSlot = slot;
            S.clock.lastBeatAud = S.clock.origin + slot * period;
            S.clock.stats.beats++;
            const st = Math.max(0.42, S.clock.pending);
            S.clock.pending = 0;
            S.beatPulse = st;
            S.lastKick = S.t;
            budget = fireBassBurst(st, budget);
            S.clock.stats.visuals++;
        }
        return budget;
    }

    function updateMicGain(dt) {
        if (!S.micOn || !S.time) return;
        let sq = 0, pk = 0;
        for (let i = 0; i < S.time.length; i++) {
            const v = (S.time[i] - 128) / 128;
            sq += v * v;
            const a = Math.abs(v);
            if (a > pk) pk = a;
        }
        const rms = Math.sqrt(sq / S.time.length);
        S.micLevel += (rms - S.micLevel) * Math.min(1, dt * 14);
        if (pk > S.micPeak) S.micPeak = pk;
        else S.micPeak *= Math.exp(-dt * 2.2);
        const fill = document.getElementById('vu-fill');
        const pip = document.getElementById('vu-peak');
        // post-gain level; scale so a calibrated room sits around mid-meter
        if (fill) fill.style.height = (clamp(S.micLevel * 4.2, 0, 1) * 100) + '%';
        if (pip) pip.style.bottom = (clamp(S.micPeak * 1.6, 0, 1) * 100) + '%';
        if (!S.micGainNode || !S.ctx) return;
        if (base.MIC_AUTO) {
            S.micCalT += dt;
            const fast = S.micCalT < 3;
            const atk = fast ? 10 : 3;
            const rel = fast ? 2.5 : 0.45;
            const x = Math.max(rms, pk * 0.55);
            if (x > S.rollRms) S.rollRms += (x - S.rollRms) * Math.min(1, dt * atk);
            else S.rollRms += (x - S.rollRms) * Math.min(1, dt * rel);
            const g = clamp(0.14 / Math.max(S.rollRms, 0.003), 0.3, 8);
            S.micGainNode.gain.setTargetAtTime(g, S.ctx.currentTime, fast ? 0.05 : 0.18);
            base.MIC_GAIN = Math.round(g * 100) / 100;
            if (window.VFXSyncPctFromReal) window.VFXSyncPctFromReal('MIC_GAIN', base.MIC_GAIN);
        } else {
            S.micGainNode.gain.setTargetAtTime(clamp(base.MIC_GAIN, 0, 8), S.ctx.currentTime, 0.05);
        }
    }

    window.vfxFrame = function (dt) {
        S.t += dt;
        const react = base.REACT;
        let on = { kick: 0, sn: 0 };
        const micLive = S.micOn && (S.source === 'mic' || S.source === 'internal') && S.an;
        const live = !!(S.ctx && S.an && (micLive || (S.playing && S.audio && !S.audio.paused)));
        if (live) {
            on = analyse(dt);
            if (micLive) updateMicGain(dt);
            if (S.flatT > 1.2) { if (!S.fallback) console.warn('VFX: analyser is silent, using BPM fallback'); S.fallback = true; }
            if (S.fallback) on = syntheticOnsets(dt);
        } else {
            S.eNorm += (0.12 - S.eNorm) * Math.min(1, dt * 2);
            S.mid *= 0.9; S.high *= 0.9; S.bass *= 0.9;
            S.nMid *= 0.9; S.nHigh *= 0.9; S.nBass *= 0.9;
        }
        const amb = live ? 0.08 : 1;

        const e = live ? S.eNorm : 0.3;
        // Modulate around the user's base. react=0 keeps curl/bloom exactly on the slider.
        const curlT = base.CURL * (1 + (e - 0.3) * 0.75 * react);
        const bloomT = base.BLOOM_INTENSITY * (1 + (e - 0.3) * 0.65 * react);
        cfg.CURL += (clamp(curlT, 0, 80) - cfg.CURL) * Math.min(1, dt * 6);
        cfg.BLOOM_INTENSITY += (clamp(bloomT, 0, 4) - cfg.BLOOM_INTENSITY) * Math.min(1, dt * 8);

        const hueT = 0.52 + S.centroid * 0.95 + S.nHigh * 0.2 + S.t * 0.01;
        let dh = ((hueT - S.hue) % 1 + 1.5) % 1 - 0.5;
        S.hue += dh * Math.min(1, dt * 1.6);

        let budget = 22;
        const bassR = base.BASS, midR = base.MID, highR = base.HIGH;
        const nB = S.nBass, nM = S.nMid, nH = S.nHigh;

        // Beat clock: guaranteed vertical + burst on every beat; merge kicks within 60ms
        if (live) budget = runBeatClock(on, budget);
        if (on.clockKick > 0) {
            S.lastKick = S.t; S.onsets++; S.beatPulse = on.clockKick;
            budget = fireBassBurst(on.clockKick, budget);
        }
        if (live && bassR > 0) {
            S.acc.lo += Math.pow(nB, 1.35) * dt * 5 * react * bassR;
            while (S.acc.lo >= 1 && budget > 0) {
                S.acc.lo -= 1; budget--;
                const dir = Math.random() < 0.5 ? 1 : -1;
                const ang = jitter(dir > 0 ? Math.PI / 2 : -Math.PI / 2, 0.2);
                const f = (1320 + 2880 * nB) * bassR;
                emit(0.5 + (Math.random() - 0.5) * 0.04, 0.5 + dir * 0.03, Math.cos(ang) * f, Math.sin(ang) * f, S.hue, 0.2 + nB * 0.3, cfg.SPLAT_RADIUS * (0.9 + nB * 0.5), 'bass');
            }
            S.acc.lo = Math.min(S.acc.lo, 2);
        }

        if (on.sn > 0) S.lastSnare = S.t, S.snares++;

        if (live) {
            // MIDS / VOCALS: diagonal outward to the four corners — the X, medium
            S.acc.mid += Math.pow(nM, 1.15) * dt * 14 * react * midR;
            while (S.acc.mid >= 1 && budget > 0) {
                S.acc.mid -= 1; budget--;
                const corners = [Math.PI / 4, 3 * Math.PI / 4, -Math.PI / 4, -3 * Math.PI / 4];
                const ang = jitter(corners[(S.bandSplats.mid) % 4], 0.2);
                const x = 0.5 + Math.cos(ang) * 0.05, y = 0.5 + Math.sin(ang) * 0.05;
                const f = (960 + 2160 * nM) * midR * (0.75 + 0.25 * react);
                emit(x, y, Math.cos(ang) * f, Math.sin(ang) * f, S.hue + 0.16, 0.18 + nM * 0.35, cfg.SPLAT_RADIUS * 0.62, 'mid');
            }
            S.acc.mid = Math.min(S.acc.mid, 3);

            // HIGHS: small horizontal outward bursts (left / right) — the +
            S.acc.hi += Math.pow(nH, 1.05) * dt * 22 * react * highR;
            while (S.acc.hi >= 1 && budget > 0) {
                S.acc.hi -= 1; budget--;
                const dir = Math.random() < 0.5 ? 1 : -1;
                const ang = jitter(dir > 0 ? 0 : Math.PI, 0.2);
                const x = 0.5 + dir * (0.02 + Math.random() * 0.07);
                const y = 0.5 + (Math.random() - 0.5) * 0.05;
                const f = (336 + 840 * nH) * highR;
                emit(x, y, Math.cos(ang) * f, Math.sin(ang) * f, S.hue + 0.3 + Math.random() * 0.08, 0.12 + nH * 0.3, cfg.SPLAT_RADIUS * 0.14, 'high');
            }
            S.acc.hi = Math.min(S.acc.hi, 5);
        }

        // ambient drift (strong with no music, a whisper during music so the +/X stays clear)
        if (!S.holdAmbient) S.acc.amb += dt * 0.85 * amb;
        if (!S.holdAmbient && S.acc.amb >= 1 && budget > 0) {
            S.acc.amb -= 1;
            const ph = S.t * 0.2;
            emit(0.5 + 0.38 * Math.cos(ph), 0.5 + 0.3 * Math.sin(ph * 1.7), -Math.sin(ph) * 450, Math.cos(ph * 1.7) * 450, S.hue + Math.random() * 0.15, 0.12 + Math.random() * 0.12, cfg.SPLAT_RADIUS * 0.9);
        }
        S.beatPulse *= 0.9;
    };

    // Test hook: fire a few bursts of one band and return accumulated |dx|/|dy|.
    S.testBandBurst = function (kind) {
        if (kind === 'bass') fireBassBurst(1, 4);
        else if (kind === 'high') {
            for (let i = 0; i < 4; i++) {
                const dir = i % 2 === 0 ? 1 : -1;
                const ang = jitter(dir > 0 ? 0 : Math.PI, 0.05);
                const x = 0.5 + dir * 0.03, y = 0.5;
                emit(x, y, Math.cos(ang) * 1000, Math.sin(ang) * 1000, S.hue, 0.5, 0.1, 'high');
            }
        } else if (kind === 'mid') {
            const corners = [Math.PI / 4, 3 * Math.PI / 4, -Math.PI / 4, -3 * Math.PI / 4];
            for (let i = 0; i < 4; i++) {
                const ang = corners[i];
                emit(0.5, 0.5, Math.cos(ang) * 1000, Math.sin(ang) * 1000, S.hue, 0.5, 0.1, 'mid');
            }
        }
        return S.axis[kind];
    };

    // Default MIC/INTERNAL must not prompt until a tap (canvas, start button, or MIC tab).
    if (base.SOURCE === 'mic' || base.SOURCE === 'internal') {
        S.setSource(base.SOURCE, { defer: true });
    }
})();
