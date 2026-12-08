'use strict';
// tomGRIM // VFX: small media player. Tracklist + audio are read from thomasgrim.com (same hosting as the main
// site, CORS: * so the AnalyserNode works). Falls back to a bundled copy of tracks.json if the fetch fails.
(function () {
    const SITE = (new URLSearchParams(location.search).get('base') || 'https://thomasgrim.com/').replace(/\/?$/, '/');
    const $ = id => document.getElementById(id);
    const aud = $('aud'), listEl = $('list');
    const body = document.body;
    let tracks = [], albums = [], cur = -1, started = false, seeking = false;

    const fmt = s => { if (!isFinite(s)) return '0:00'; s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
    const slug = t => t.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

    async function load() {
        let data;
        try {
            const r = await fetch(SITE + 'tracks.json', { cache: 'no-cache' });
            if (!r.ok) throw 0;
            data = await r.json();
        } catch (e) {
            data = await (await fetch('tracks.fallback.json')).json();
        }
        data.albums.forEach(a => a.tracks.forEach(t => {
            tracks.push({ title: t.title, url: SITE + t.file, bpm: t.bpm, album: a.title, cover: SITE + a.cover, aliases: t.aliases || [], slug: slug(t), gid: a.id });
        }));
        albums = data.albums.map(a => ({ id: a.id, title: a.title, type: a.type, n: a.tracks.length }));
        build();
        // deep link: ?t=passing-high (also matches old names like ninety-six-something)
        const q = new URLSearchParams(location.search).get('t');
        let i = q ? tracks.findIndex(t => t.slug === q || t.aliases.includes(q)) : -1;
        select(i >= 0 ? i : 0, false);
    }

    function build() {
        listEl.innerHTML = '';
        let idx = 0;
        const frag = document.createDocumentFragment();
        albums.forEach(a => {
            const g = document.createElement('div');
            g.className = 'grp' + (a.type === 'loops' ? ' shut' : '');
            g.dataset.gid = a.id;
            const h = document.createElement('div');
            h.className = 'ah';
            h.innerHTML = '';
            h.append(document.createTextNode('== ' + a.title + ' '), Object.assign(document.createElement('small'), { textContent: '(' + a.n + ')' }));
            h.addEventListener('click', () => g.classList.toggle('shut'));
            g.appendChild(h);
            for (let k = 0; k < a.n; k++, idx++) {
                const t = tracks[idx], i = idx;
                const r = document.createElement('div');
                r.className = 'tr'; r.tabIndex = 0; r.setAttribute('role', 'listitem'); r.dataset.i = i;
                r.innerHTML = '<span class="n"></span><span class="t"></span><span class="b"></span>';
                r.children[0].textContent = String(k + 1).padStart(2, '0');
                r.children[1].textContent = t.title;
                r.children[2].textContent = t.bpm ? t.bpm + ' bpm' : '';
                r.addEventListener('click', () => { select(i, true); });
                r.addEventListener('keydown', e => { if (e.key === 'Enter') select(i, true); });
                g.appendChild(r);
            }
            frag.appendChild(g);
        });
        listEl.appendChild(frag);
        $('cnt').textContent = tracks.length + ' tracks';
    }

    function select(i, play) {
        if (!tracks.length) return;
        cur = (i + tracks.length) % tracks.length;
        const t = tracks[cur];
        aud.src = t.url;
        $('ttl').textContent = t.title;
        $('alb').textContent = t.album + (t.bpm ? '  ' + t.bpm + ' bpm' : '');
        $('cover').src = t.cover;
        $('seek').value = 0; $('tcur').textContent = '0:00'; $('tdur').textContent = '0:00';
        VFX.bpm = t.bpm || 120; VFX.fallback = false; VFX.flatT = 0;
        if (VFX.resetBarGrid) VFX.resetBarGrid(false);
        listEl.querySelectorAll('.tr.on').forEach(e => e.classList.remove('on'));
        const row = listEl.querySelector('.tr[data-i="' + cur + '"]');
        if (row) {
            row.classList.add('on');
            row.parentElement.classList.remove('shut');
            const lr = listEl.getBoundingClientRect(), rr = row.getBoundingClientRect();
            if (rr.top < lr.top + 28 || rr.bottom > lr.bottom) listEl.scrollTop += rr.top - lr.top - lr.height / 3;
        }
        if ('mediaSession' in navigator) {
            navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: 'tomGRIM', album: t.album, artwork: [{ src: t.cover }] });
        }
        if (play) start().then(() => aud.play().catch(err => console.warn('play blocked', err)));
        if (started && !play) toast(t.title);
    }

    function start() {
        started = true;
        return VFX.init(aud);
    }

    function toggle() {
        if (window.VFX && VFX.micOn) {
            VFX.setSource('player').then(() => start().then(() => aud.play().catch(() => {})));
            return;
        }
        if (!started || aud.paused) { start().then(() => aud.play().catch(() => {})); } else aud.pause();
    }

    let toastT;
    function toast(msg) {
        const el = $('toast'); el.textContent = '> ' + msg; el.classList.add('show');
        clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 7800);
    }

    aud.addEventListener('play', () => { VFX.playing = true; $('play').textContent = '||'; });
    aud.addEventListener('pause', () => { VFX.playing = false; $('play').textContent = '>'; });
    aud.addEventListener('ended', () => { select(cur + 1, true); });
    aud.addEventListener('error', () => { if (!aud.src) return; toast('cannot load: ' + (tracks[cur] || {}).title + ', skipping'); setTimeout(() => select(cur + 1, true), 1200); });
    aud.addEventListener('loadedmetadata', () => { $('tdur').textContent = fmt(aud.duration); });
    aud.addEventListener('timeupdate', () => {
        $('tcur').textContent = fmt(aud.currentTime);
        if (!seeking && aud.duration) $('seek').value = Math.round(aud.currentTime / aud.duration * 1000);
    });
    aud.addEventListener('playing', () => { if (tracks[cur]) { document.title = tracks[cur].title + ' // tomGRIM VFX'; toast(tracks[cur].title); } });

    $('play').addEventListener('click', toggle);
    $('prev').addEventListener('click', () => { if (aud.currentTime > 3) aud.currentTime = 0; else select(cur - 1, started); });
    $('next').addEventListener('click', () => select(cur + 1, started));
    const sk = $('seek');
    sk.addEventListener('input', () => { seeking = true; if (aud.duration) $('tcur').textContent = fmt(sk.value / 1000 * aud.duration); });
    sk.addEventListener('change', () => { if (aud.duration) aud.currentTime = sk.value / 1000 * aud.duration; seeking = false; if (VFX.resetBarGrid) VFX.resetBarGrid(true); });
    $('vol').addEventListener('input', e => { aud.volume = e.target.value / 100; });
    aud.volume = 0.85;

    // collapse / expand
    function showPlayer(v) { body.classList.toggle('pl-hidden', !v); placeEdgeChrome(); }
    $('pl-hide').addEventListener('click', () => showPlayer(false));
    $('tab').addEventListener('click', () => showPlayer(true));
    if (matchMedia('(max-width:600px)').matches) showPlayer(false);

    // edge chrome: keep the + circle lined up with the PLAYER tab, stack FULLSCREEN
    // under OPTIONS, and park the options panel beside the OPTIONS tab (not over it).
    function placeEdgeChrome() {
        const tab = $('tab'), splat = $('splat-btn'), optsBtn = $('btn-opts'), fsBtn = $('btn-fs');
        // short landscape: HOME + MIC + PLAYER do not all fit at the usual spot; slide the PLAYER tab down so none overlap
        {
            tab.style.bottom = '';
            const homeEl = $('home-tab'), micEl = $('mic-tab');
            const hb = homeEl ? homeEl.getBoundingClientRect().bottom : 0;
            const mh0 = (micEl && micEl.offsetHeight) || 110, th0 = tab.offsetHeight || 110;
            const b0 = parseFloat(getComputedStyle(tab).bottom) || 90;
            if (window.innerHeight - b0 - th0 < hb + 8 + mh0 + 8) {
                tab.style.bottom = Math.max(8, Math.round(window.innerHeight - (hb + 8 + mh0 + 8) - th0)) + 'px';
            }
        }
        const tr = tab.getBoundingClientRect();
        const or = optsBtn.getBoundingClientRect();
        fsBtn.style.top = Math.round(or.bottom + 8) + 'px';
        let cy = tr.top + tr.height / 2;
        const btnH = splat.offsetHeight || 44;
        const player = $('player');
        const playerOpen = !body.classList.contains('pl-hidden');
        if (playerOpen) {
            // use the resting box, not the in-slide transform, so the circle lifts as soon as the player opens
            const cs = getComputedStyle(player);
            const bottom = parseFloat(cs.bottom) || 12;
            const left = parseFloat(cs.left) || 0;
            const top = window.innerHeight - bottom - player.offsetHeight;
            const right = left + player.offsetWidth;
            if (right > window.innerWidth - 70 && top < cy + btnH / 2 + 8) {
                cy = top - 8 - btnH / 2;
            }
        }
        if (cy < btnH / 2 + 8) cy = btnH / 2 + 8;
        // short landscape screens: the circle must not sit under the FULLSCREEN / OPTIONS tabs on the right edge
        const fsr = fsBtn.getBoundingClientRect();
        if (fsr.width && fsr.height) {
            const sr = splat.getBoundingClientRect();
            const sLeft = window.innerWidth - (parseFloat(getComputedStyle(splat).right) || 12) - (splat.offsetWidth || 44);
            if (sLeft + (splat.offsetWidth || 44) > fsr.left && cy - btnH / 2 < fsr.bottom + 8) {
                cy = Math.min(fsr.bottom + 8 + btnH / 2, window.innerHeight - btnH / 2 - 8);
            }
        }
        splat.style.top = cy + 'px';
        splat.style.bottom = 'auto';
        splat.style.transform = 'translateY(-50%)';
        // PLAYER tab resting box (ignore the hide-transform)
        const tabW = tab.offsetWidth || 37, tabH = tab.offsetHeight || 110;
        const tabBottom = parseFloat(getComputedStyle(tab).bottom) || 90;
        const tabTopRest = window.innerHeight - tabBottom - tabH;
        const micTab = $('mic-tab'), vu = $('vu'), micMsg = $('mic-msg');
        if (micTab) {
            const mh = micTab.offsetHeight || 110;
            const home = $('home-tab');
            const hr = home ? home.getBoundingClientRect() : { bottom: 0 };
            let micTop = tabTopRest - 8 - mh;
            if (playerOpen) {
                const cs = getComputedStyle(player);
                const pTop = window.innerHeight - (parseFloat(cs.bottom) || 12) - player.offsetHeight;
                micTop = hr.bottom + 8;
                if (micTop + mh + 8 > pTop && pTop - mh - 8 > hr.bottom + 8) micTop = pTop - 8 - mh;
            } else if (micTop < hr.bottom + 8) {
                micTop = hr.bottom + 8;
            }
            micTab.style.top = Math.round(micTop) + 'px';
            micTab.style.bottom = 'auto';
            if (vu) {
                const mr = { top: micTop, height: mh, right: micTab.getBoundingClientRect().right };
                vu.style.top = Math.round(micTop) + 'px';
                vu.style.height = mh + 'px';
                vu.style.left = Math.round(Math.max(mr.right + 4, micTab.offsetWidth + 2)) + 'px';
            }
            if (micMsg) {
                micMsg.style.top = Math.round(micTop + mh / 2) + 'px';
                micMsg.style.bottom = 'auto';
                micMsg.style.transform = 'translateY(-50%)';
                micMsg.style.left = (vu ? (parseFloat(vu.style.left) || 44) + 12 : 50) + 'px';
            }
        }
        const gap = 6;
        // If the OPTIONS tab has no box (hidden), park the panel at the screen corner instead of
        // computing an offset from a zero rect (that pushed it off-screen in landscape stereo).
        let optsTop = Math.max(0, Math.round(or.top)), optsRight = Math.max(0, Math.round(window.innerWidth - or.left + gap));
        if (!or.width || !or.height || optsRight >= window.innerWidth - 20) { optsTop = 8; optsRight = 8; }
        document.documentElement.style.setProperty('--opts-top', optsTop + 'px');
        document.documentElement.style.setProperty('--opts-right', optsRight + 'px');
    }
    function opts(v) {
        body.classList.toggle('opts', v);
        $('btn-opts').setAttribute('aria-pressed', v);
        if (v && window.vfxGUI) window.vfxGUI.open();
        if (v) placeEdgeChrome();
    }
    $('btn-opts').addEventListener('click', () => opts(!body.classList.contains('opts')));
    function enablePendingInput () {
        if (window.VFX && VFX.pendingInput && VFX.noteGesture) VFX.noteGesture();
    }
    $('mic-tab').addEventListener('click', () => {
        if (window.VFX && VFX.pendingInput === 'mic') { VFX.noteGesture(); return; }
        const on = !(window.VFX && VFX.micOn && VFX.source === 'mic');
        if (window.VFX && VFX.setSource) VFX.setSource(on ? 'mic' : 'player');
    });
    const micMsg = $('mic-msg');
    if (micMsg) micMsg.addEventListener('click', enablePendingInput);
    $('fx').addEventListener('pointerdown', enablePendingInput);
    // alignment + marks: one in each half, same spot in both, zero disparity; fade after a few seconds
    function syncGuides(restart) {
        const g = $('stereo-guides');
        if (!g) return;
        const show = !!(window.FLUID && FLUID.base && FLUID.base.STEREO_GUIDES);
        body.classList.toggle('stereo-guides', show);
        if (restart || !g.dataset.armed) {
            g.dataset.armed = '1';
            g.classList.remove('fade');
            clearTimeout(syncGuides.t);
            syncGuides.t = setTimeout(() => g.classList.add('fade'), 6000);
        }
    }
    function syncStereoChrome() {
        syncGuides(false);
        const want = !!(window.FLUID && FLUID.base && FLUID.base.STEREO);
        const on = !!(want && window.innerWidth > window.innerHeight);
        const was = body.classList.contains('stereo');
        const wanted = body.classList.contains('stereo-want');
        if (want === wanted && on === was) return;
        body.classList.toggle('stereo-want', want);
        body.classList.toggle('stereo', on);
        if (on && !was) showPlayer(false);
        const hint = $('stereo-hint');
        if (hint) hint.classList.toggle('show', want && !on);
        placeEdgeChrome();
        syncGuides(on && !was);
    }
    window.VFXSyncStereo = syncStereoChrome;
    window.closeVFXOpts = () => opts(false);
    $('stereo-exit-btn').addEventListener('click', () => {
        if (window.FLUID && FLUID.base) FLUID.base.STEREO = false;
        if (window.VFXSyncStereoUI) window.VFXSyncStereoUI();
        else syncStereoChrome();
    });
    $('stereo-opts-btn').addEventListener('click', () => opts(true));
    placeEdgeChrome();
    window.addEventListener('resize', placeEdgeChrome);
    if (window.visualViewport) visualViewport.addEventListener('resize', placeEdgeChrome);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(placeEdgeChrome);
    $('player').addEventListener('transitionend', ev => { if (ev.propertyName === 'transform' || ev.propertyName === 'opacity') placeEdgeChrome(); });
    // a tap outside the panel (and not on OPTIONS) closes it and is swallowed so it does not splat
    document.addEventListener('pointerdown', e => {
        if (!body.classList.contains('opts')) return;
        const t = e.target;
        if (!t || !t.closest) return;
        if (t.closest('#btn-opts') || t.closest('.dg') || t.closest('#stereo-exit')) return;
        if ($('help').classList.contains('show') && t.closest('#help')) return;
        opts(false);
        if (t.closest('#btn-fs') || t.closest('#home-tab') || t.closest('#tab') || t.closest('#mic-tab') || t.closest('#splat-btn')) return;
        e.preventDefault();
        e.stopPropagation();
    }, true);

    // full screen: Fullscreen API on documentElement so the player tab stays in the tree.
    // iOS iPhone has no Fullscreen API, so fall back to an immersive mode with the same chrome.
    const root = document.documentElement;
    const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
    let fsPrevPlayer; // restore open/collapsed state when leaving fullscreen
    function enterFsChrome() {
        if (fsPrevPlayer === undefined) fsPrevPlayer = !body.classList.contains('pl-hidden');
        showPlayer(false);
        hintExit();
    }
    function exitFsChrome() {
        if (fsPrevPlayer !== undefined) { showPlayer(fsPrevPlayer); fsPrevPlayer = undefined; }
    }
    function syncFsTab() {
        const on = !!(fsEl() || body.classList.contains('immersive'));
        $('btn-fs').innerHTML = on ? '<span>&#x2715; EXIT</span>' : '<span>&#x26F6; FULLSCREEN</span>';
        $('btn-fs').setAttribute('aria-pressed', on);
        $('btn-fs').title = on ? 'Exit full screen (F)' : 'Full screen (F)';
        placeEdgeChrome();
    }
    function fsSync() {
        const on = !!fsEl();
        const was = body.classList.contains('fs');
        body.classList.toggle('fs', on);
        if (on && !was) enterFsChrome();
        else if (!on && was && !body.classList.contains('immersive')) exitFsChrome();
        syncFsTab();
    }
    function hintExit() { const x = $('fsx'); x.classList.add('show'); clearTimeout(hintExit.t); hintExit.t = setTimeout(() => x.classList.remove('show'), 3000); }
    function enterFS() {
        const req = root.requestFullscreen || root.webkitRequestFullscreen;
        if (req) { try { const p = req.call(root, { navigationUI: 'hide' }); if (p && p.catch) p.catch(() => immersive(true)); } catch (e) { immersive(true); } }
        else immersive(true);
    }
    function exitFS() {
        if (fsEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
        immersive(false);
    }
    function immersive(v) {
        const was = body.classList.contains('immersive');
        body.classList.toggle('immersive', v);
        if (v && !was) enterFsChrome();
        else if (!v && was && !fsEl()) exitFsChrome();
        syncFsTab();
    }
    function toggleFS() { (fsEl() || body.classList.contains('immersive')) ? exitFS() : enterFS(); }
    document.addEventListener('fullscreenchange', () => { fsSync(); placeEdgeChrome(); });
    document.addEventListener('webkitfullscreenchange', () => { fsSync(); placeEdgeChrome(); });
    $('btn-fs').addEventListener('click', toggleFS);
    $('fsx-btn').addEventListener('click', exitFS);

    // on-page random-splats circle (moved out of the OPTIONS menu)
    const splatBtn = $('splat-btn');
    function flashSplat () {
        if (!window.FLUID || !FLUID.randomSplats) return;
        FLUID.randomSplats();
        splatBtn.classList.add('flash');
        clearTimeout(flashSplat.t);
        flashSplat.t = setTimeout(() => splatBtn.classList.remove('flash'), 180);
    }
    splatBtn.addEventListener('click', flashSplat);

    // help dialog
    function help (v) {
        $('help').classList.toggle('show', v);
        $('help').setAttribute('aria-hidden', v ? 'false' : 'true');
        if (v) $('help-x').focus();
    }
    window.openVFXHelp = () => help(true);
    $('help-x').addEventListener('click', () => help(false));
    $('help').addEventListener('click', e => { if (e.target.id === 'help') help(false); });
    // tapping the smoke while in fullscreen briefly re-shows the exit button
    $('fx').addEventListener('pointerdown', () => { if (body.classList.contains('fs') || body.classList.contains('immersive')) hintExit(); });

    // gate
    function go(music) {
        $('gate').classList.add('gone');
        const src = (window.FLUID && FLUID.base && FLUID.base.SOURCE) || (window.VFX && (VFX.pendingInput || VFX.source));
        const wantsInput = src === 'mic' || src === 'internal';
        // CLICK TO START enables the pending mic/internal share; "no music" just opens the smoke (hint stays).
        if (wantsInput) {
            if (music) enablePendingInput();
            return;
        }
        if (music) { start().then(() => aud.play().catch(err => { console.warn(err); toast('tap play to start'); })); }
    }
    $('go').addEventListener('click', () => go(true));
    $('go-silent').addEventListener('click', () => go(false));

    // keyboard
    window.addEventListener('keydown', e => {
        if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && e.code !== 'Space') return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const g = !$('gate').classList.contains('gone');
        if ($('help').classList.contains('show') && (e.code === 'Escape' || e.code === 'KeyO')) { e.preventDefault(); help(false); return; }
        if (e.code === 'Escape') { help(false); return; }
        if (g && (e.code === 'Enter' || e.code === 'Space')) { e.preventDefault(); go(true); return; }
        switch (e.code) {
            case 'Space': e.preventDefault(); toggle(); break;
            case 'KeyN': case 'ArrowRight': if (e.target.tagName !== 'INPUT') select(cur + 1, started); break;
            case 'KeyB': case 'ArrowLeft': if (e.target.tagName !== 'INPUT') select(cur - 1, started); break;
            case 'KeyF': toggleFS(); break;
            case 'KeyH': showPlayer(body.classList.contains('pl-hidden')); break;
            case 'KeyO': opts(!body.classList.contains('opts')); break;
        }
    });

    // keep the page from scrolling/zooming while touching the smoke
    ['gesturestart', 'gesturechange'].forEach(ev => document.addEventListener(ev, e => e.preventDefault()));
    $('fx').addEventListener('touchmove', e => e.preventDefault(), { passive: false });

    window.VFXPlayer = { select, toggle, get tracks() { return tracks; }, get cur() { return cur; } };
    load().catch(e => { $('ttl').textContent = 'tracklist unavailable'; console.error(e); });
})();
