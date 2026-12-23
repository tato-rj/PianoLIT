const assert = require('assert');
const init = require('../../resources/js/components/webapp-navigation');

function setup(controlsHeight, player) {
    const events = {}, menuEvents = {}, documentEvents = {}, frames = [], values = {}, classes = new Set();
    let clock = 0, pinned = false, height = 68, bottom = '12px';
    const mobile = {matches: true};
    const menu = {dataset: {}, contains: element => element === menu,
        addEventListener: (name, callback) => { menuEvents[name] = callback; },
        getBoundingClientRect: () => ({height}),
        classList: {toggle(name, on) { if (on) classes.add(name); else classes.delete(name); }}};
    const scoreEvents = {};
    function scoreBar() {
        const classes = new Set(), events = {};
        return {events, hidden: () => classes.has('is-scrolled-away'),
            addEventListener: (name, callback) => { events[name] = callback; },
            classList: {toggle(name, on) { if (on) classes.add(name); else classes.delete(name); }}};
    }
    const toolbar = scoreBar();
    const editor = {scrollTop: 0, scrollHeight: 1500, clientHeight: 800,
        fullscreen: false, classList: {contains: name => name === 'is-fullscreen' && editor.fullscreen},
        querySelectorAll: selector => selector === '.score-toolbar, .score-footer' ? [toolbar, controls] : [],
        querySelector: selector => (selector.includes('[data-tool][aria-pressed="true"]') && toolbar.toolSelected) ||
            (selector.includes('.dropdown-menu.show') && toolbar.dropdownOpen) ||
            (selector.includes('.score-metronome-panel:not([hidden])') && controls.metronomeOpen),
        addEventListener: (name, callback) => { scoreEvents[name] = callback; }};
    const controls = controlsHeight === undefined ? null : {
        ...scoreBar(),
        closest: selector => selector === '.score-editor' ? editor : null,
        getBoundingClientRect: () => ({height: controlsHeight})};
    const doc = {activeElement: null, documentElement: {scrollHeight: 4800, style: {setProperty(name, value) { values[name] = value; }}},
        querySelector: selector => selector === '[data-webapp-navigation]' ? menu : selector === '.score-editor .score-footer' ? controls : selector === '[data-playlist-player]' ? player : (pinned ? {} : null),
        getElementById: () => null, addEventListener: (name, callback) => { documentEvents[name] = callback; }};
    const win = {document: doc, scrollY: 0, innerHeight: 800, performance: {now: () => clock},
        matchMedia: () => mobile, getComputedStyle: () => ({bottom}),
        addEventListener: (name, callback) => { events[name] = callback; },
        requestAnimationFrame: callback => { frames.push(callback); return frames.length; },
        MutationObserver: class {
            constructor(callback) { this.callback = callback; }
            observe(target) { target.notify = this.callback; }
        }};
    const api = init(win);
    return {win, doc, menu, api, mobile, events, menuEvents, documentEvents, values, frames, controls, toolbar,
        hidden: () => classes.has('is-scrolled-away'),
        controlsHidden() {
            assert.strictEqual(toolbar.hidden(), controls.hidden(), 'Both score toolbars hide and return together.');
            return controls.hidden();
        },
        fullscreen(on) { editor.fullscreen = on; editor.notify(); },
        tapScore() { scoreEvents['score:tap'](); },
        turnPage(y = 0) {
            editor.scrollTop = y;
            scoreEvents['score:pagechange']();
            this.scrollScore(y);
        },
        scrollScore(y, ms = 16) { clock += ms; editor.scrollTop = y; scoreEvents.scroll(); frames.splice(0).forEach(callback => callback()); },
        pin: value => { pinned = value; },
        dimensions: (h, b) => { height = h; bottom = b; api.measure(); },
        controlsHeight: value => { controlsHeight = value; api.measure(); },
        scroll(y, ms = 16) { clock += ms; win.scrollY = y; events.scroll(); frames.splice(0).forEach(callback => callback()); }};
}

function main() {
    const score = setup(108);
    assert.strictEqual(score.values['--score-controls-space'], '108px', 'The score reserves its actual controls height.');
    score.scroll(120);
    assert.strictEqual(score.values['--score-controls-space'], '108px', 'Hiding navigation does not shrink the score clearance.');
    score.controlsHeight(128);
    assert.strictEqual(score.values['--score-controls-space'], '128px', 'Responsive control rows update their clearance.');
    score.controlsHeight(0);
    assert.strictEqual(score.values['--score-controls-space'], '128px', 'A hidden score tab retains its last visible clearance.');
    score.documentEvents['shown.bs.tab']();
    assert(!score.hidden(), 'Switching tabs restores navigation after mobile scrolling.');

    for (const mobile of [true, false]) {
        const reader = setup(mobile ? 108 : 68);
        reader.mobile.matches = mobile;
        reader.scroll(500);
        reader.tapScore();
        assert(!reader.controlsHidden(), 'Normal page scrolling leaves the score controls visible.');
        reader.fullscreen(true);
        assert(!reader.hidden() && !reader.controlsHidden(), 'Full screen starts with a fresh scroll position.');
        reader.tapScore();
        assert(reader.controlsHidden() && !reader.hidden(), 'A tap hides both controls even at the top of the score.');
        for (const y of [2, 12, 32, 33, 60, 96, 120]) {
            reader.scrollScore(y);
            assert(reader.controlsHidden(), 'Scrolling down after a tap keeps both toolbars hidden at ' + y + 'px.');
        }
        reader.tapScore();
        assert(!reader.controlsHidden(), 'A second tap reveals both controls after scrolling down.');
        reader.scrollScore(0);
        reader.tapScore();
        reader.scrollScore(0);
        assert(reader.controlsHidden(), 'A pending scroll event at the top does not undo a tap.');
        reader.scrollScore(16);
        reader.scrollScore(14);
        assert(reader.controlsHidden(), 'Small reversals near the top do not undo a tap.');
        reader.scrollScore(8);
        assert(!reader.controlsHidden(), 'The usual upward threshold also works near the top.');
        reader.scrollScore(0);
        reader.tapScore(); reader.tapScore();
        assert(!reader.controlsHidden(), 'A second tap reveals both controls.');
        reader.toolbar.toolSelected = true;
        reader.scrollScore(150);
        reader.scrollScore(300);
        assert(!reader.controlsHidden(), 'Scrolling while annotating keeps both toolbars visible.');
        reader.toolbar.toolSelected = false;
        reader.scrollScore(0);
        reader.scrollScore(120);
        assert(reader.controlsHidden() && !reader.hidden(), 'A fast scroll in the score hides both toolbars.');
        reader.turnPage();
        assert(reader.controlsHidden(), 'Automatically returning to the top keeps both controls hidden.');
        reader.scrollScore(20);
        assert(reader.controlsHidden(), 'The next page starts tracking scroll from its own position.');
        reader.scrollScore(12);
        assert(!reader.controlsHidden(), 'An actual upward scroll still reveals both controls.');
        reader.turnPage();
        assert(!reader.controlsHidden(), 'Visible controls stay visible across page turns.');
        reader.scrollScore(60);
        reader.tapScore();
        reader.turnPage(10);
        assert(reader.controlsHidden(), 'A shorter page cannot reveal controls hidden by a tap.');
        reader.tapScore();
        assert(!reader.controlsHidden(), 'A tap still restores the controls after turning a page.');
        reader.scrollScore(120);
        reader.events.resize();
        reader.scrollScore(113);
        assert(reader.controlsHidden(), 'Resizing and small reversals keep the footer hidden.');
        reader.scrollScore(112);
        assert(!reader.controlsHidden(), 'The same eight-pixel reversal reveals the footer.');
        reader.tapScore();
        reader.scrollScore(104);
        assert(!reader.controlsHidden(), 'Upward scrolling reveals controls hidden by a tap.');
        for (let y = 120; y <= 200; y += 10) reader.scrollScore(y, 100);
        assert(!reader.controlsHidden(), 'Slow reading keeps the footer visible.');
        reader.scrollScore(700);
        reader.scrollScore(750); reader.scrollScore(700);
        assert(reader.controlsHidden(), 'Overscroll is clamped to the score, independently of the page.');
        reader.tapScore();
        assert(!reader.controlsHidden(), 'Tapping reveals controls hidden by scrolling.');
        reader.tapScore();
        reader.doc.activeElement = {matches: selector => selector === ':focus-visible'};
        reader.controls.events.focusin({target: reader.doc.activeElement});
        assert(!reader.controlsHidden(), 'Keyboard focus reveals hidden score controls.');
        reader.scrollScore(200); reader.scrollScore(320);
        assert(!reader.controlsHidden(), 'Keyboard focus keeps score controls visible.');
        reader.fullscreen(false);
        reader.controls.events.pointerdown();
        reader.fullscreen(true);
        reader.scrollScore(420);
        assert(reader.controlsHidden(), 'Clicking the same button after Escape clears the keyboard pin.');
        reader.doc.activeElement = {matches: selector => selector === ':focus-visible'};
        reader.toolbar.events.focusin({target: reader.doc.activeElement});
        assert(!reader.controlsHidden(), 'Tabbing to an annotation tool restores both bars.');
        reader.toolbar.events.pointerdown();
        reader.toolbar.dropdownOpen = true;
        reader.tapScore();
        assert(!reader.controlsHidden(), 'A tap dismissing an open picker does not also hide the controls.');
        reader.scrollScore(480);
        assert(!reader.controlsHidden(), 'An open color or pen-width menu keeps the controls visible.');
        reader.toolbar.dropdownOpen = false;
        reader.controls.metronomeOpen = true;
        reader.scrollScore(540);
        assert(!reader.controlsHidden(), 'The open metronome stays accessible.');
        reader.controls.metronomeOpen = false;
        reader.scrollScore(600);
        assert(reader.controlsHidden());
        reader.fullscreen(false);
        assert(!reader.controlsHidden(), 'Leaving full screen restores both toolbars immediately.');
        reader.scroll(580);
        assert.strictEqual(reader.hidden(), mobile, 'Only the mobile page menu hides after full screen.');
    }

    const player = {hidden: false};
    const listening = setup(undefined, player);
    listening.scroll(120);
    assert(listening.hidden());
    player.hidden = true;
    player.notify();
    assert(!listening.hidden(), 'Closing the player restores navigation after mobile scrolling.');

    const app = setup();
    assert.strictEqual(app.values['--webapp-menu-space'], '80px', 'Navigation spacing includes the floating gap.');
    app.scroll(120);
    assert(app.hidden(), 'A fast downward scroll hides navigation.');
    assert.strictEqual(app.values['--webapp-menu-space'], '80px', 'Content spacing stays stable.');
    app.events.resize();
    assert(app.hidden(), 'Mobile browser chrome resizing does not reveal navigation mid-gesture.');
    app.scroll(117); assert(app.hidden(), 'Small scroll jitter keeps navigation hidden.');
    app.scroll(110); assert(!app.hidden(), 'A short upward scroll reveals navigation.');

    app.documentEvents['hidden.bs.offcanvas']();
    for (let y = 115; y <= 180; y += 5) app.scroll(y, 100);
    assert(!app.hidden(), 'Slow downward reading does not hide navigation.');
    app.scroll(260); assert(app.hidden());
    app.menuEvents.focusin(); assert(!app.hidden(), 'Keyboard focus reveals the menu.');
    app.doc.activeElement = app.menu;
    app.scroll(420); assert(!app.hidden(), 'Navigation stays visible while focused.');
    app.doc.activeElement = null;
    app.pin(true); app.scroll(560); assert(!app.hidden(), 'Open overlays keep the menu visible.');
    app.pin(false); app.scroll(700); assert(app.hidden());
    app.events.pageshow(); assert(!app.hidden(), 'Back/forward restoration reveals navigation.');

    app.scroll(4000); assert(app.hidden());
    app.scroll(4200); app.scroll(4100);
    assert(app.hidden(), 'Bottom rubber-band motion does not look like an upward scroll.');
    app.scroll(3990); assert(!app.hidden());
    app.scroll(-40); assert(!app.hidden(), 'Top overscroll always leaves navigation visible.');

    app.dimensions(68, '34px');
    assert.strictEqual(app.values['--webapp-menu-space'], '102px', 'Navigation spacing includes the safe-area gap.');
    app.dimensions(0, '34px');
    assert.strictEqual(app.values['--webapp-menu-space'], '0px', 'Intentionally absent menus reserve no space.');
    app.dimensions(68, '12px');
    app.scroll(240); assert(app.hidden());
    app.mobile.matches = false; app.events.resize();
    assert(!app.hidden(), 'Desktop navigation stays visible.');
    app.scroll(800); assert(!app.hidden());
    app.events.scroll(); app.events.scroll();
    assert.strictEqual(app.frames.length, 1, 'Scroll work is coalesced into one frame.');
    assert.strictEqual(init({document: {querySelector: () => null}}), undefined);
    console.log('Passed: floating navigation and full-screen score scrolling, jitter, overscroll, focus, overlays, safe areas, restoration and responsive spacing.');
}

module.exports = main;
if (require.main === module) main();
