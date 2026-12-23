(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory;
    else factory(root);
})(typeof window === 'undefined' ? this : window, function (win) {
    'use strict';
    const doc = win.document;
    const menu = doc.querySelector('[data-webapp-navigation]');
    if (!menu || menu.dataset.navigationReady) return;
    menu.dataset.navigationReady = 'true';
    const mobile = win.matchMedia('(max-width: 991.98px)');
    const scoreControls = doc.querySelector('.score-editor .score-footer');
    const score = scoreControls && scoreControls.closest('.score-editor');
    const scoreBars = score && score.querySelectorAll('.score-toolbar, .score-footer');
    const player = doc.querySelector('[data-playlist-player]');
    let fullscreen = false;
    let focusedControl = null;
    let hidden = false;
    let space = -1;
    let direction = 0;
    let travel = 0;
    let lastY = scrollY();
    let lastTime = win.performance.now();
    let frame = null;

    // Clamp iOS rubber-band scrolling at both ends before deciding direction.
    function scrollY() {
        const area = fullscreen ? score : doc.documentElement;
        const end = Math.max(0, area.scrollHeight - (fullscreen ? score.clientHeight : win.innerHeight));
        const y = fullscreen ? score.scrollTop : win.scrollY;
        return Math.max(0, Math.min(y || 0, end));
    }

    function syncFullscreen() {
        const active = score.classList.contains('is-fullscreen');
        if (active === fullscreen) return;
        // Restore the controls before switching to the other scroll position.
        setHidden(false);
        fullscreen = active;
        reveal();
    }

    function canHide() {
        return fullscreen || mobile.matches;
    }

    function reveal() {
        resetVisibility(false);
    }

    function resetVisibility(next) {
        setHidden(next);
        direction = travel = 0;
        lastY = scrollY();
        lastTime = win.performance.now();
    }

    function setHidden(next) {
        if (hidden === next) return;
        hidden = next;
        const bars = fullscreen ? scoreBars : [menu];
        bars.forEach(bar => bar.classList.toggle('is-scrolled-away', hidden));
    }

    function measure() {
        if (!canHide()) reveal();
        if (scoreControls) {
            const controlsHeight = scoreControls.getBoundingClientRect().height;
            // Hidden tabs report zero; keep the last visible measurement.
            if (controlsHeight) doc.documentElement.style.setProperty('--score-controls-space', Math.ceil(controlsHeight) + 'px');
        }
        const height = menu.getBoundingClientRect().height;
        const next = height ? Math.ceil(height + (parseFloat(win.getComputedStyle(menu).bottom) || 0)) : 0;
        if (space !== next) {
            space = next;
            doc.documentElement.style.setProperty('--webapp-menu-space', space + 'px');
        }
    }

    function pinned() {
        if (fullscreen) {
            if (focusedControl && focusedControl === doc.activeElement) return true;
            if (score.querySelector('.score-toolbar [data-tool][aria-pressed="true"]')) return true;
            if (score.querySelector('.score-toolbar .dropdown-menu.show, .score-metronome-panel:not([hidden])')) return true;
        } else if (menu.contains(doc.activeElement)) return true;
        if (doc.querySelector('.account-page--prepared, .modal.show, .modal.showing, .offcanvas.show, .offcanvas.showing')) return true;
        const popup = doc.getElementById('bottom-popup');
        return popup && win.getComputedStyle(popup).display !== 'none';
    }

    function update() {
        frame = null;
        const y = scrollY();
        const now = win.performance.now();
        const elapsed = Math.max(1, Math.min(100, now - lastTime));
        const delta = y - lastY;
        if (now - lastTime > 180) direction = travel = 0;
        lastY = y;
        lastTime = now;
        // A tap can hide the score controls even in the first 32px. Keep the normal upward threshold there.
        const showNearTop = y <= 32 && !(fullscreen && hidden);
        if (!canHide() || showNearTop || pinned()) { reveal(); return; }
        if (!delta) return;
        const nextDirection = delta > 0 ? 1 : -1;
        if (nextDirection !== direction) { direction = nextDirection; travel = 0; }
        travel += Math.abs(delta);
        if (direction < 0 && travel >= 8) setHidden(false);
        if (direction > 0 && travel >= 48 && delta / elapsed >= 0.45 && y > 96) setHidden(true);
    }

    function onScroll() {
        if (frame === null) frame = win.requestAnimationFrame(update);
    }
    win.addEventListener('scroll', onScroll, {passive: true});
    win.addEventListener('resize', measure, {passive: true});
    win.addEventListener('pageshow', () => { reveal(); measure(); });
    menu.addEventListener('focusin', reveal);
    ['show.bs.offcanvas', 'hidden.bs.offcanvas', 'show.bs.modal', 'hidden.bs.modal'].forEach(name => doc.addEventListener(name, reveal));
    if (score) {
        syncFullscreen();
        new win.MutationObserver(syncFullscreen).observe(score, {attributes: true, attributeFilter: ['class']});
        score.addEventListener('scroll', onScroll, {passive: true});
        score.addEventListener('score:pagechange', () => {
            // Start measuring gestures from the new page, preserving both bars' visibility.
            if (fullscreen) resetVisibility(hidden);
        });
        score.addEventListener('score:tap', () => {
            if (fullscreen && !pinned()) resetVisibility(!hidden);
        });
        scoreBars.forEach(bar => {
            // Chrome can retain keyboard focus when the same button is clicked after Escape.
            bar.addEventListener('pointerdown', () => { focusedControl = null; });
            bar.addEventListener('focusin', event => {
                focusedControl = event.target.matches(':focus-visible') ? event.target : null;
                reveal();
            });
        });
        doc.addEventListener('shown.bs.tab', () => { reveal(); measure(); });
    }
    if (player && win.MutationObserver) {
        new win.MutationObserver(() => { if (player.hidden) reveal(); })
            .observe(player, {attributes: true, attributeFilter: ['hidden']});
    }
    if (win.ResizeObserver) {
        const observer = new win.ResizeObserver(measure);
        observer.observe(menu);
        if (scoreControls) observer.observe(scoreControls);
    }
    if (win.visualViewport) win.visualViewport.addEventListener('resize', measure, {passive: true});
    const popup = doc.getElementById('bottom-popup');
    if (popup && win.MutationObserver) {
        new win.MutationObserver(() => {
            if (win.getComputedStyle(popup).display !== 'none') reveal();
        }).observe(popup, {attributes: true, attributeFilter: ['style', 'class', 'hidden']});
    }
    measure();
    return {measure};
});
