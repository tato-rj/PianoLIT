const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

module.exports = async function () {
    const window = {};
    const renderBuffers = [];
    const bodyClasses = new Set();
    const body = {children: [], classList: {add: name => bodyClasses.add(name), remove: name => bodyClasses.delete(name)},
        appendChild(element) { this.children.push(element); element.parent = this; }};
    const element = tag => {
        const node = {tag, style: {}, children: [], attributes: {},
        appendChild(child) { this.children.push(child); child.parent = this; },
        remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); },
        setAttribute(name, value) { this.attributes[name] = String(value); },
        getContext: () => ({})};
        if (tag === 'canvas') renderBuffers.push(node);
        return node;
    };
    const head = {children: [], appendChild(child) { this.children.push(child); child.parent = this; }};
    const document = {body, head, createElement: element, createElementNS: (namespace, tag) => element(tag)};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../resources/js/views/score-editor.js'), 'utf8'), {window, document, Event, setTimeout, clearTimeout, Blob: class { constructor(parts) { this.size = Buffer.byteLength(parts.join("")); } }});
    const {Markings, Editor, point, roundPoint} = window.ScoreEditor;
    // Toolbar icons precede the annotation SVG after the Lucide migration.
    // Exercise construction and painting so an icon can never become the drawing layer.
    const svgNode = children => ({
        children,
        get firstChild() { return this.children[0]; },
        removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }
    });
    const pencilPath = {};
    const pencilSvg = svgNode([pencilPath]);
    const markingsSvg = svgNode([{}]);
    window.matchMedia = () => ({matches: false});
    class ConstructedEditor extends Editor {
        bind() {}
        start() {}
    }
    const initialized = new ConstructedEditor({
        querySelector(selector) {
            if (selector === 'svg') return pencilSvg;
            if (selector === '.score-markings') return markingsSvg;
            return {};
        },
        getAttribute: () => '/annotations'
    }, {}, {});
    assert.strictEqual(initialized.svg, markingsSvg, 'Annotation layer must be selected instead of the first toolbar icon SVG');
    initialized.paint();
    assert.strictEqual(markingsSvg.children.length, 0, 'Painting clears only the annotation layer');
    assert.strictEqual(pencilSvg.firstChild, pencilPath, 'Painting preserves the pencil icon geometry');
    assert.strictEqual(initialized.canExport, false, 'Score export requires an explicit subscription grant');
    initialized.ready = true;
    initialized.finishTextDrag = () => { throw new Error('Restricted print must stop before preparing pages or markings'); };
    await initialized.printScore();
    const subscriber = new ConstructedEditor({
        querySelector: () => ({}),
        getAttribute: name => name === 'data-score-export-access' ? '1' : '/annotations'
    }, {}, {});
    assert.strictEqual(subscriber.canExport, true, 'Subscribers retain score export');

    // Exercise capture-phase pointerdown and the real page-button handlers: it
    // used to switch to Read before the page button's click could render.
    const pageEditor = Object.create(Editor.prototype), pageControls = {}, pageListeners = {};
    const pageControl = selector => pageControls[selector] || (pageControls[selector] = {
        listeners: {}, style: {}, value: selector === '[data-color]' ? '#e53935' : '.006',
        addEventListener(type, handler) { this.listeners[type] = handler; },
        setAttribute(name, value) { this[name] = value; },
        getBoundingClientRect: () => ({left: 0, top: 0, width: 500, height: 800}),
        setPointerCapture() {}, hasPointerCapture: () => false,
        contains: target => target.onSheet,
    });
    pageEditor.find = pageControl; pageEditor.all = () => [];
    let fullscreenScore = false, sheetTop = 160, pageScrolls = 0;
    const fullscreenPagePositions = [];
    window.innerHeight = 800;
    pageEditor.root = {contains: target => target.owned, classList: {contains: name => name === 'is-fullscreen' && fullscreenScore},
        dispatchEvent(event) {
            if (fullscreenScore && event.type === 'score:pagechange') fullscreenPagePositions.push(this.scrollTop);
        },
        scrollIntoView() { pageScrolls++; }};
    pageEditor.sheet = pageControl('.score-sheet'); pageEditor.svg = pageControl('.score-markings');
    pageEditor.sheet.getBoundingClientRect = () => ({top: sheetTop, height: 800});
    pageControl('.score-toolbar').getBoundingClientRect = () => ({bottom: 84});
    pageControl('.score-footer').getBoundingClientRect = () => ({top: 720});
    pageEditor.scroller = {clientWidth: 680};
    pageEditor.canvas = {getContext: () => ({drawImage() {}})};
    pageEditor.pdf = {numPages: 3, getPage: async () => ({
        getViewport: ({scale}) => ({width: 612 * scale, height: 792 * scale}),
        render: () => ({promise: Promise.resolve()})
    })};
    pageEditor.page = 1; pageEditor.zoom = .75; pageEditor.renderId = 0;
    pageEditor.ready = true; pageEditor.tool = 'read'; pageEditor.pointerId = null;
    pageEditor.store = new Markings(() => {}); pageEditor.store.load({revision: 0, marks: []});
    for (const method of ['bindPinchZoom', 'updatePaletteColor', 'controls', 'paint', 'positionText']) pageEditor[method] = () => {};
    pageEditor.beginText = mark => pageEditor.addMark(Object.assign(mark, {text: '1'}));
    const originalDocumentListener = document.addEventListener, originalWindowListener = window.addEventListener;
    document.addEventListener = (type, handler) => { pageListeners[type] = handler; };
    window.addEventListener = () => {};
    pageEditor.bind();
    document.addEventListener = originalDocumentListener; window.addEventListener = originalWindowListener;
    for (const tool of ['pen', 'text', 'highlight', 'erase']) {
        pageEditor.selectTool(tool);
        for (const [selector, expectedPage] of [['[data-next]', 2], ['[data-prev]', 1]]) {
            const button = Object.assign(pageControl(selector), {owned: true});
            // The actual target may be the Lucide SVG/path inside the button.
            const target = {closest: value => value === 'button[data-prev], button[data-next]' ? button : null};
            pageListeners.pointerdown({target});
            await button.listeners.click();
            assert.strictEqual(pageEditor.page, expectedPage, tool + ': page buttons still turn the score');
            assert.strictEqual(pageEditor.tool, tool, tool + ': page turns keep the selected tool');
            if (tool !== 'erase') {
                pageEditor.down({clientX: 50, clientY: 80, button: 0, isPrimary: true, pointerId: 1,
                    target: {closest: () => null}, preventDefault() {}});
                pageEditor.finishStroke();
                const mark = pageEditor.store.marks[pageEditor.store.marks.length - 1];
                assert.strictEqual(mark.page, expectedPage, 'Writing continues immediately on the destination page');
                assert.strictEqual(mark.type, tool === 'pen' ? 'stroke' : tool);
                assert.strictEqual(mark.color, '#e53935', 'Page turns retain the selected color');
                if (tool === 'pen') assert.strictEqual(mark.width, .006, 'Page turns retain pencil thickness');
            }
        }
        pageListeners.pointerdown({target: {closest: () => null}});
        assert.strictEqual(pageEditor.tool, 'read', 'Clicks outside the score still deselect the tool');
        pageEditor.tool = tool;
        pageListeners.pointerdown({target: {closest: value => value === 'button[data-prev], button[data-next]' ? {owned: false} : null}});
        assert.strictEqual(pageEditor.tool, 'read', 'Page buttons outside this editor do not retain its tool');
    }

    assert.strictEqual(pageScrolls, 0, 'Page turns leave an already visible sheet top in place.');
    sheetTop = -300;
    await pageControl('[data-next]').listeners.click();
    assert.strictEqual(pageScrolls, 1, 'Normal view brings an offscreen page start back into view.');
    await pageEditor.render(pageEditor.page);
    assert.strictEqual(pageScrolls, 1, 'Rendering the current page again keeps the reading position.');
    fullscreenScore = true;
    pageEditor.root.scrollTop = 400;
    pageEditor.scroller.scrollLeft = 72;
    await pageEditor.render(pageEditor.page);
    assert.strictEqual(pageEditor.root.scrollTop, 400, 'A full-screen zoom redraw keeps the vertical position.');
    await pageControl('[data-prev]').listeners.click();
    assert.strictEqual(pageEditor.root.scrollTop, 0, 'Previous page starts at the top of the full-screen viewer.');
    assert.strictEqual(pageEditor.scroller.scrollLeft, 72, 'Turning the page preserves horizontal panning.');
    pageEditor.root.scrollTop = 10;
    sheetTop = 104;
    await pageControl('[data-next]').listeners.click();
    assert.strictEqual(pageEditor.root.scrollTop, 10, 'A visible page start below the toolbar stays in place.');
    pageEditor.root.scrollTop = 50;
    sheetTop = 64;
    await pageControl('[data-next]').listeners.click();
    assert.strictEqual(pageEditor.root.scrollTop, 0, 'A page start covered by the annotation toolbar is brought into view.');
    assert.deepStrictEqual(fullscreenPagePositions, [0, 10, 0], 'Only page turns notify the menus, after settling the scroll position.');
    assert.strictEqual(pageScrolls, 1, 'Full-screen page turns never scroll the background document.');

    const guest = Object.create(Editor.prototype);
    guest.url = ''; guest.page = 1; guest.pdf = null;
    guest.root = {getAttribute: () => '/free-pick.pdf'};
    guest.pdfjs = {getDocument: () => ({promise: Promise.resolve({numPages: 3, fingerprint: 'guest-pdf'})})};
    guest.http = {get: () => { throw new Error('Guests must not load account markings'); }};
    guest.store = new Markings(() => { throw new Error('Guests must not save markings'); });
    guest.render = async page => { assert.strictEqual(page, 1); };
    guest.controls = () => {}; guest.changed = () => {}; guest.message = () => {};
    await guest.start();
    assert.strictEqual(guest.ready, true, 'Guests can use the full multi-page score viewer without an account');
    assert.strictEqual(guest.store.dirty, false);
    guest.paint = () => {};
    guest.find = () => ({});
    let guestMessage;
    guest.message = text => { guestMessage = text; };
    guest.store.state = 'unsaved';
    Editor.prototype.changed.call(guest);
    assert.strictEqual(guest.saveTimer, undefined, 'Guest changes must never schedule account saves');
    assert.strictEqual(guestMessage, '', 'Guests see the annotation toolbar instead of a sign-in status message');

    const a = {id: 'a', page: 1, type: 'text', text: '1 2 3'};
    const b = {id: 'b', page: 2, type: 'stroke', points: [{x: .3, y: .4}]};
    let database = {revision: 0, marks: []};
    const store = new Markings(async data => { database = {revision: data.revision + 1, marks: data.marks}; return {revision: database.revision}; });
    store.load(database);
    assert.strictEqual(store.dirty, false);
    store.replace([a]); store.replace([a, b]); store.undo();
    assert.strictEqual(store.marks.length, 1);
    store.redo(); assert.strictEqual(store.marks[1].page, 2);
    await store.flush(); assert.strictEqual(store.dirty, false);
    const reopened = new Markings(() => {});
    reopened.load(database); assert.strictEqual(reopened.marks[0].text, '1 2 3');
    store.replace([]); await store.flush(); assert.strictEqual(database.marks.length, 0, 'Erasing every mark must persist');
    assert.throws(() => reopened.load('<html>sign in</html>'));

    const shortcuts = Object.create(Editor.prototype);
    let visibleScore = true, fullscreen = false, undoClicks = 0, redoClicks = 0;
    shortcuts.root = {getClientRects: () => visibleScore ? [{}] : [], classList: {contains: () => fullscreen}};
    shortcuts.store = new Markings(() => {});
    shortcuts.store.load({revision: 0, marks: []});
    const undoButton = {disabled: false, click() { undoClicks++; shortcuts.store.undo(); }};
    const redoButton = {disabled: false, click() { redoClicks++; shortcuts.store.redo(); }};
    shortcuts.find = selector => selector === '[data-redo]' ? redoButton : undoButton;
    shortcuts.toggleFullscreen = () => { fullscreen = false; };
    const undoKey = changes => Object.assign({key: 'z', ctrlKey: false, metaKey: false, shiftKey: false,
        altKey: false, defaultPrevented: false, isComposing: false, target: {closest: () => null},
        preventDefault() { this.defaultPrevented = true; }}, changes);
    for (const modifiers of [{ctrlKey: true}, {metaKey: true}, {metaKey: true, key: 'Z'}]) {
        shortcuts.store.replace([a]);
        const event = undoKey(modifiers);
        shortcuts.keydown(event);
        assert.strictEqual(event.defaultPrevented, true);
        assert.strictEqual(shortcuts.store.marks.length, 0, 'Ctrl/Cmd+Z uses annotation undo');
        const redo = undoKey(Object.assign({}, modifiers, {shiftKey: true, key: 'Z'}));
        shortcuts.keydown(redo);
        assert.strictEqual(redo.defaultPrevented, true);
        assert.strictEqual(shortcuts.store.marks[0].id, 'a', 'Ctrl/Cmd+Shift+Z restores the undone annotation');
        shortcuts.store.load({revision: 0, marks: []});
    }
    for (const changes of [{}, {ctrlKey: true, altKey: true},
        {ctrlKey: true, key: 'y'}, {ctrlKey: true, isComposing: true}, {ctrlKey: true, defaultPrevented: true},
        {ctrlKey: true, target: {closest: () => ({tagName: 'INPUT'})}}]) {
        for (const shiftKey of [false, true]) shortcuts.keydown(undoKey(Object.assign({}, changes, {shiftKey})));
    }
    for (const state of ['hidden', 'disabled', 'printing', 'stroke', 'textDrag']) {
        visibleScore = state !== 'hidden'; undoButton.disabled = redoButton.disabled = state === 'disabled';
        shortcuts.printing = state === 'printing'; shortcuts.stroke = state === 'stroke' ? {} : null;
        shortcuts.textDrag = state === 'textDrag' ? {} : null;
        for (const shiftKey of [false, true]) {
            const event = undoKey({ctrlKey: true, shiftKey});
            shortcuts.keydown(event);
            assert.strictEqual(event.defaultPrevented, false, 'Inactive/blocked editing keeps native keyboard behavior');
        }
    }
    assert.strictEqual(undoClicks, 3, 'Other shortcuts, typing fields and blocked editors do not undo annotations');
    assert.strictEqual(redoClicks, 3, 'Redo uses the same typing and editing-state safeguards');
    fullscreen = true;
    shortcuts.keydown(undoKey({key: 'Escape'}));
    assert.strictEqual(fullscreen, false, 'Fullscreen Escape behavior is preserved');

    const textStore = new Markings(async data => ({revision: data.revision + 1}));
    textStore.load({revision: 0, marks: []});
    const editor = Object.create(Editor.prototype);
    editor.store = textStore;
    editor.paint = () => {};
    editor.message = () => {};
    let removed = false;
    const input = {value: '   ', remove: () => { removed = true; }};
    editor.textDraft = {mark: a, input, changed: false};
    editor.syncText();
    assert.strictEqual(textStore.dirty, false, 'Empty text must not create a save');
    input.value = '1'; editor.syncText();
    input.value = '1 2'; editor.syncText();
    assert.strictEqual(textStore.marks[0].text, '1 2', 'Typing updates the same annotation in place');
    assert.strictEqual(textStore.undoStack.length, 1, 'One typing session is one undo action');
    await textStore.flush();
    assert.strictEqual(textStore.dirty, false, 'Text saves while the cursor is still active');
    input.value = ''; editor.syncText(); editor.finishText();
    assert.strictEqual(textStore.marks.length, 0, 'Clearing saved text removes its annotation');
    assert.strictEqual(editor.textDraft, null); assert.strictEqual(removed, true);
    textStore.undo(); assert.strictEqual(textStore.marks.length, 0);
    textStore.load({revision: 2, marks: [a]});
    editor.textDraft = {mark: a, input: {value: '5'}, changed: false};
    editor.syncText();
    assert.strictEqual(textStore.marks.length, 1, 'Editing existing text must not duplicate it');
    textStore.undo(); assert.strictEqual(textStore.marks[0].text, a.text);

    const pen = Object.create(Editor.prototype);
    pen.ready = true; pen.rendering = false; pen.tool = 'pen'; pen.pointerId = null; pen.page = 1;
    pen.store = new Markings(async data => ({revision: data.revision + 1}));
    pen.store.load({revision: 0, marks: []});
    pen.find = selector => selector === '[data-color]' ? {value: '#20252b'} : null;
    pen.finishText = () => {}; pen.paint = () => {};
    pen.svg = {getBoundingClientRect: () => ({left: 0, top: 0, width: 500, height: 800}),
        setPointerCapture: () => {}, hasPointerCapture: () => false};
    pen.down({clientX: 50, clientY: 80, button: 0, isPrimary: true, pointerId: 1, preventDefault: () => {}});
    pen.move({clientX: 100, clientY: 160, pointerId: 1, preventDefault: () => {}});
    pen.finishStroke();
    assert.strictEqual(pen.store.marks.length, 1, 'Pen draws when the width selector is absent');
    assert.strictEqual(pen.store.marks[0].width, .004);
    assert.strictEqual(pen.store.marks[0].points.length, 2);
    pen.page = 2; pen.tool = 'highlight'; pen.find = selector => selector === '[data-color]' ? {value: '#ffe066'} : null;
    pen.down({clientX: 50, clientY: 80, button: 0, isPrimary: true, pointerId: 2, preventDefault: () => {}});
    pen.move({clientX: 100, clientY: 160, pointerId: 2, preventDefault: () => {}});
    pen.finishStroke();
    assert.strictEqual(pen.store.marks[1].type, 'highlight');
    assert.strictEqual(pen.store.marks[1].width, .02);
    assert.strictEqual(pen.store.marks[1].color, '#ffe066');

    pen.clearAll();
    assert.strictEqual(pen.store.marks.length, 0, 'Clear all immediately removes markings across the score');
    pen.store.undo();
    assert.strictEqual(pen.store.marks.length, 2, 'Clear all can be undone');
    assert.strictEqual(pen.store.marks[1].page, 2, 'Undo restores markings on other score pages');

    const sharedColor = {value: '#20252b'};
    const palette = {style: {}};
    const colorOptions = ['#20252b', '#e53935', '#f57c00', '#fbc02d', '#2eaf4a', '#1565d8', '#8e44ad', '#e14d9b'].map(value => ({
        value, check: {hidden: true}, getAttribute: () => value,
        setAttribute(name, state) { this[name] = state; },
        querySelector() { return this.check; }
    }));
    pen.find = selector => selector === '[data-color]' ? sharedColor : (selector === '.score-color-button .icon-palette' ? palette : null);
    pen.all = selector => selector === '[data-color-option]' ? colorOptions : [];
    pen.controls = () => {}; pen.finishTextDrag = () => {};
    for (const tool of ['pen', 'highlight']) {
        for (const timing of ['before', 'after']) {
            pen.selectTool('read');
            sharedColor.value = '#20252b';
            const selectedColor = timing === 'before' ? '#2eaf4a' : '#1565d8';
            if (timing === 'before') pen.selectColor(selectedColor);
            pen.selectTool(tool);
            if (timing === 'after') pen.selectColor(selectedColor);
            pen.updatePaletteColor();
            assert.strictEqual(sharedColor.value, selectedColor, tool + ': choosing color ' + timing + ' selecting the tool retains that color');
            assert.strictEqual(palette.style.color, selectedColor, 'Palette reflects the shared writing color');
            assert.strictEqual(colorOptions.filter(option => !option.check.hidden).length, 1, 'Only the selected color shows a check');
            assert.strictEqual(colorOptions.find(option => option.value === selectedColor)['aria-pressed'], 'true');
            pen.down({clientX: 50, clientY: 80, button: 0, isPrimary: true, pointerId: 3, preventDefault: () => {}});
            pen.finishStroke();
            const mark = pen.store.marks[pen.store.marks.length - 1];
            assert.strictEqual(mark.color, selectedColor, tool + ': new markings use the color chosen ' + timing + ' selecting the tool');
            assert.strictEqual(mark.type, tool === 'highlight' ? 'highlight' : 'stroke');
            const otherTool = tool === 'highlight' ? 'pen' : 'highlight';
            pen.selectTool(otherTool);
            assert.strictEqual(sharedColor.value, selectedColor, 'Switching writing tools does not replace the chosen color');
            pen.selectTool(otherTool);
            assert.strictEqual(pen.tool, 'read');
            assert.strictEqual(sharedColor.value, selectedColor, 'Toggling a tool off retains the chosen color');
        }
    }
    assert.strictEqual(pen.store.marks[0].color, '#20252b', 'Changing the picker does not recolor existing marks');
    assert.strictEqual(pen.store.marks[1].color, '#ffe066', 'Existing highlights retain their original color');
    pen.selectColor('invalid');
    assert.strictEqual(sharedColor.value, '#1565d8', 'Invalid color selections do not change the writing color');
    pen.selectColor('#21AA55');
    assert.strictEqual(sharedColor.value, '#21aa55', 'Custom colors use the same selection path');
    assert.strictEqual(colorOptions.filter(option => !option.check.hidden).length, 0, 'A custom color does not leave a preset incorrectly checked');
    pen.selectColor('#1565d8');

    const widthInput = {value: '0.004'};
    const widthPreview = {setAttribute(name, value) { this[name] = value; }};
    const widthOptions = ['0.001', '0.002', '0.004', '0.006', '0.009', '0.013', '0.018'].map((value, index) => ({
        value, check: {hidden: true}, classList: {toggle() {}},
        getAttribute: () => value,
        setAttribute(name, checked) { this[name] = checked; },
        querySelector(selector) {
            if (selector === '[data-width-check]') return this.check;
            return selector === '[data-width-sample]' ? {getAttribute: () => String(index + 1)} : {getAttribute: () => null};
        }
    }));
    pen.find = selector => ({'[data-color]': sharedColor, '[data-width]': widthInput,
        '[data-width-preview]': widthPreview, '.score-color-button .icon-palette': palette})[selector] || null;
    pen.all = selector => selector === '[data-width-option]' ? widthOptions : colorOptions;
    for (const option of widthOptions) {
        pen.selectWidth(option.value);
        assert.strictEqual(widthInput.value, option.value);
        assert.strictEqual(widthOptions.filter(item => item['aria-checked'] === 'true').length, 1, 'Exactly one thickness is selected');
        assert.strictEqual(option['aria-checked'], 'true');
        assert.strictEqual(widthOptions.filter(item => !item.check.hidden).length, 1, 'Only the selected thickness displays a checkmark');
        assert.strictEqual(option.check.hidden, false);
        assert.strictEqual(widthPreview['stroke-width'], option.querySelector('[data-width-sample]').getAttribute(), 'Toolbar sample reflects the selected thickness instead of the checkmark icon');
        pen.selectTool('pen');
        pen.down({clientX: 50, clientY: 80, button: 0, isPrimary: true, pointerId: 3, preventDefault: () => {}});
        pen.finishStroke();
        assert.strictEqual(pen.store.marks[pen.store.marks.length - 1].width, Number(option.value), 'New pencil strokes use the selected width');
        pen.selectWidth('0.004');
        assert.strictEqual(pen.tool, 'pen', 'Choosing a width keeps the pen active');
        pen.selectTool('pen');
    }
    pen.selectWidth('0.006');
    pen.selectWidth('0.5');
    assert.strictEqual(widthInput.value, '0.006', 'Unsupported widths are ignored');
    pen.selectTool('highlight');
    pen.down({clientX: 50, clientY: 80, button: 0, isPrimary: true, pointerId: 3, preventDefault: () => {}});
    pen.finishStroke();
    assert.strictEqual(pen.store.marks[pen.store.marks.length - 1].width, .02, 'Pen thickness leaves highlighter width unchanged');
    assert.strictEqual(pen.store.marks[0].width, .004, 'Changing thickness does not alter saved pencil strokes');
    assert.strictEqual(sharedColor.value, '#1565d8', 'Thickness selection retains the chosen color');

    const browserPreferences = new Map();
    window.localStorage = {getItem: key => browserPreferences.get(key) || null, setItem: (key, value) => browserPreferences.set(key, value)};
    pen.selectWidth('0.013');
    assert.strictEqual(browserPreferences.get('pianolit.score.pen-width'), '0.013', 'Choosing a brush persists its width in this browser');
    function openAnotherPiece() {
        const input = {value: '0.004'};
        const preview = {setAttribute(name, value) { this[name] = value; }};
        const options = widthOptions.map(option => Object.assign({}, option, {
            check: {hidden: option.value !== '0.004'}, 'aria-checked': String(option.value === '0.004')
        }));
        const reopened = new ConstructedEditor({
            querySelector(selector) {
                if (selector === '[data-width]') return input;
                if (selector === '[data-width-preview]') return preview;
                return {};
            },
            querySelectorAll: () => options,
            getAttribute: () => '/another-piece/annotations'
        }, {}, {});
        return {reopened, input, preview, options};
    }
    const otherPiece = openAnotherPiece();
    assert.strictEqual(otherPiece.input.value, '0.013', 'A new piece editor restores the saved brush');
    assert.strictEqual(otherPiece.reopened.tool, 'read', 'Restoring brush preferences does not activate drawing automatically');
    assert.strictEqual(otherPiece.options.find(option => option.value === '0.013').check.hidden, false);
    assert.strictEqual(otherPiece.options.filter(option => !option.check.hidden).length, 1);
    assert.strictEqual(otherPiece.preview['stroke-width'], '6', 'The restored brush updates the toolbar sample');
    pen.selectWidth('invalid');
    assert.strictEqual(browserPreferences.get('pianolit.score.pen-width'), '0.013', 'Invalid choices cannot replace the saved brush');
    browserPreferences.set('pianolit.score.pen-width', '0.5');
    assert.strictEqual(openAnotherPiece().input.value, '0.004', 'Unsupported stored widths retain the default');
    browserPreferences.set('pianolit.score.pen-width', '0.00400');
    assert.strictEqual(openAnotherPiece().input.value, '0.004', 'Stored widths are normalized to a supported preset');
    window.localStorage = {getItem() { throw new Error('Storage blocked'); }, setItem() { throw new Error('Storage full'); }};
    assert.strictEqual(openAnotherPiece().input.value, '0.004', 'Blocked storage does not prevent opening the editor');
    pen.selectWidth('0.009');
    assert.strictEqual(widthInput.value, '0.009', 'Brush selection still works when preferences cannot be saved');
    delete window.localStorage;

    let newText;
    const textTool = Object.create(Editor.prototype);
    textTool.ready = true; textTool.rendering = false; textTool.tool = 'text'; textTool.pointerId = null; textTool.page = 1;
    textTool.store = new Markings(async data => ({revision: data.revision + 1}));
    textTool.store.load({revision: 0, marks: []});
    textTool.find = selector => selector === '[data-color]' ? {value: '#20252b'} : null;
    textTool.finishText = () => {};
    textTool.beginText = mark => { newText = mark; };
    textTool.svg = {getBoundingClientRect: () => ({left: 0, top: 0, width: 500, height: 800})};
    textTool.down({clientX: 50, clientY: 80, button: 0, isPrimary: true, pointerId: 1,
        target: {closest: () => null}, preventDefault: () => {}});
    assert.strictEqual(newText.size, .02, 'Text defaults to Small without a size selector');
    textTool.find = selector => selector === '[data-color]' ? sharedColor : palette;
    textTool.all = () => colorOptions;
    textTool.controls = () => {}; textTool.finishTextDrag = () => {}; textTool.finishStroke = () => {};
    textTool.tool = 'highlight';
    textTool.selectTool('text');
    textTool.down({clientX: 50, clientY: 80, button: 0, isPrimary: true, pointerId: 1,
        target: {closest: () => null}, preventDefault: () => {}});
    assert.strictEqual(newText.color, sharedColor.value, 'Text also uses the color selected with another writing tool');

    const dragEditor = Object.create(Editor.prototype);
    const savedText = Object.assign({}, a, {x: .25, y: .3, size: .02, color: '#20252b'});
    dragEditor.ready = true; dragEditor.rendering = false; dragEditor.tool = 'read'; dragEditor.pointerId = null; dragEditor.page = 1;
    dragEditor.store = new Markings(async data => ({revision: data.revision + 1}));
    dragEditor.store.load({revision: 0, marks: [savedText]});
    dragEditor.paint = () => {};
    dragEditor.svg = {getBoundingClientRect: () => ({left: 0, top: 0, width: 500, height: 800}),
        setPointerCapture: () => {}, hasPointerCapture: () => false, setAttribute: () => {}, removeAttribute: () => {}};
    const textHit = {closest: () => ({getAttribute: () => savedText.id})};
    dragEditor.down({target: textHit, clientX: 100, clientY: 100, button: 0, isPrimary: true, pointerId: 4, preventDefault: () => {}});
    dragEditor.move({clientX: 101, clientY: 101, pointerId: 4, preventDefault: () => {}});
    dragEditor.finishTextDrag();
    assert.strictEqual(dragEditor.store.dirty, false, 'Tapping saved text must not create an edit');
    dragEditor.down({target: textHit, clientX: 100, clientY: 100, button: 0, isPrimary: true, pointerId: 5, preventDefault: () => {}});
    let dragPrevented = false;
    dragEditor.preventTouchScroll({preventDefault: () => { dragPrevented = true; }});
    assert.strictEqual(dragPrevented, true, 'Moving text in Read mode blocks mobile scrolling');
    dragEditor.move({clientX: 150, clientY: 180, pointerId: 5, preventDefault: () => {}});
    assert.strictEqual(dragEditor.store.marks[0].x, .25, 'Dragging previews without changing the saved mark');
    dragEditor.finishTextDrag();
    assert.strictEqual(dragEditor.store.marks[0].x, .35);
    assert.strictEqual(dragEditor.store.marks[0].y, .4);
    dragEditor.store.undo();
    assert.strictEqual(dragEditor.store.marks[0].x, .25, 'Moved text remains undoable');

    const zoomEditor = Object.create(Editor.prototype);
    zoomEditor.zoom = .75; zoomEditor.page = 1; zoomEditor.render = () => Promise.resolve();
    zoomEditor.adjustZoom(-.25); assert.strictEqual(zoomEditor.zoom, .5);
    zoomEditor.adjustZoom(-.25); assert.strictEqual(zoomEditor.zoom, .5, 'Zoom stops at 50%');

    const pinch = Object.create(Editor.prototype);
    let pinchRenders = 0, releasedPointer = null;
    const pinchListeners = {};
    const scoreTouchTarget = {};
    pinch.scroller = {style: {}, clientHeight: 600, contains: target => target === scoreTouchTarget,
        addEventListener(type, handler, options) { pinchListeners[type] = {handler, options}; }};
    pinch.pdf = {}; pinch.page = 1; pinch.zoom = 1; pinch.pointerId = null;
    pinch.svg = {removeAttribute() {}, hasPointerCapture: id => id === 7, releasePointerCapture: id => { releasedPointer = id; }};
    pinch.finishText = () => {}; pinch.paint = () => {};
    pinch.render = () => { pinchRenders++; return Promise.resolve(); };
    pinch.bindPinchZoom();
    assert.strictEqual(pinch.scroller.style.touchAction, 'pan-y', 'The score reserves horizontal swipes while allowing native vertical scrolling');
    for (const {options} of Object.values(pinchListeners)) assert.strictEqual(options.passive, false);
    const pinchEvent = changes => Object.assign({ctrlKey: false, deltaY: -20, deltaMode: 0,
        defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }}, changes);
    const scrollWheel = pinchEvent(); pinchListeners.wheel.handler(scrollWheel);
    assert.strictEqual(scrollWheel.defaultPrevented, false, 'Ordinary trackpad scrolling is preserved');
    pinch.stroke = {points: []}; pinch.pointerId = 7;
    const trackpad = pinchEvent({ctrlKey: true}); pinchListeners.wheel.handler(trackpad);
    assert.strictEqual(trackpad.defaultPrevented, true, 'Trackpad pinch blocks page zoom');
    assert.strictEqual(pinch.zoom, 1.05, 'Trackpad pinch uses a fine 5% zoom step');
    assert.strictEqual(pinch.stroke, null, 'Starting pinch discards an unfinished marking');
    assert.strictEqual(releasedPointer, 7);
    pinchListeners.wheel.handler(pinchEvent({ctrlKey: true, deltaY: 40}));
    assert.strictEqual(pinch.zoom, .95, 'Reverse pinch zooms out');
    pinch.pinchAmount = 0; pinch.pinchWheelTime = 0;
    pinchListeners.wheel.handler(pinchEvent({ctrlKey: true, deltaY: -1, deltaMode: 1}));
    assert.strictEqual(pinch.zoom, .95, 'Small movements accumulate without rendering each event');
    pinchListeners.wheel.handler(pinchEvent({ctrlKey: true, deltaY: -1, deltaMode: 1}));
    assert.strictEqual(pinch.zoom, 1);

    const touches = distance => [{identifier: 1, clientX: 0, clientY: 0, target: scoreTouchTarget},
        {identifier: 2, clientX: distance, clientY: 0, target: scoreTouchTarget}];
    const oneFinger = pinchEvent({touches: touches(100).slice(0, 1)});
    pinchListeners.touchstart.handler(oneFinger);
    assert.strictEqual(oneFinger.defaultPrevented, false, 'One finger can still scroll in read mode');
    const outside = pinchEvent({touches: [touches(100)[0], Object.assign({}, touches(100)[1], {target: {}})]});
    pinchListeners.touchstart.handler(outside);
    assert.strictEqual(outside.defaultPrevented, false, 'A pinch that starts outside the score is not intercepted');
    const startTouch = pinchEvent({touches: touches(100)}); pinchListeners.touchstart.handler(startTouch);
    assert.strictEqual(startTouch.defaultPrevented, true);
    pinchListeners.touchmove.handler(pinchEvent({touches: touches(130)}));
    assert.strictEqual(pinch.zoom, 1.05, 'Two-finger spread zooms the score in');
    pinchListeners.gesturestart.handler(pinchEvent({type: 'gesturestart', scale: 1}));
    pinchListeners.gesturechange.handler(pinchEvent({type: 'gesturechange', scale: 2}));
    pinchListeners.wheel.handler(pinchEvent({ctrlKey: true}));
    assert.strictEqual(pinch.zoom, 1.05, 'Overlapping Safari/wheel events cannot double-zoom a touch pinch');
    pinchListeners.touchmove.handler(pinchEvent({touches: touches(90)}));
    assert.strictEqual(pinch.zoom, 1, 'Two-finger contraction zooms the score out');
    pinchListeners.touchend.handler(pinchEvent({touches: touches(90).slice(0, 1)}));
    assert.strictEqual(pinch.touchPinching, true, 'The remaining finger cannot begin a new marking');
    pinch.ready = true; pinch.store = {conflict: false}; pinch.tool = 'pen';
    pinch.down({pointerId: 1, isPrimary: true, button: 0});
    assert.strictEqual(pinch.stroke, null);
    pinchListeners.touchcancel.handler(pinchEvent({touches: []}));
    assert.strictEqual(pinch.touchPinching, false, 'All fingers released or canceled ends pinch handling');

    pinchListeners.gesturestart.handler(pinchEvent({type: 'gesturestart', scale: 1}));
    pinchListeners.gesturechange.handler(pinchEvent({type: 'gesturechange', scale: 1.3}));
    assert.strictEqual(pinch.zoom, 1.05, 'Safari trackpad gestures use score zoom');
    pinchListeners.wheel.handler(pinchEvent({ctrlKey: true}));
    assert.strictEqual(pinch.zoom, 1.05, 'Safari wheel duplicates are ignored while its gesture is active');
    pinchListeners.gesturechange.handler(pinchEvent({type: 'gesturechange', scale: .9}));
    assert.strictEqual(pinch.zoom, 1);
    pinchListeners.gestureend.handler(pinchEvent({type: 'gestureend'}));
    assert.strictEqual(pinch.gestureScale, undefined);
    pinch.pinchZoom(100); assert.strictEqual(pinch.zoom, 2.5);
    pinch.pinchZoom(-200); assert.strictEqual(pinch.zoom, .5);
    const beforePinchRenders = pinchRenders;
    pinch.pinchZoom(-1); pinch.pinchZoom(NaN);
    pinch.printing = true; pinch.pinchZoom(1);
    pinch.printing = false; pinch.pdf = null; pinch.pinchZoom(1);
    assert.strictEqual(pinchRenders, beforePinchRenders, 'Limits, invalid data, printing and unloaded PDFs do not render');

    const queuedZoom = Object.create(Editor.prototype), pdfRenders = [], zoomLabels = {};
    queuedZoom.pdf = {numPages: 1, getPage: async () => ({
        getViewport: ({scale}) => ({width: 612 * scale, height: 792 * scale}),
        render: ({viewport}) => ({promise: new Promise((resolve, reject) => pdfRenders.push({viewport, resolve, reject}))})
    })};
    queuedZoom.page = 1; queuedZoom.zoom = .75; queuedZoom.renderId = 0;
    queuedZoom.scroller = {clientWidth: 680}; queuedZoom.sheet = {style: {}};
    queuedZoom.canvas = {getContext: () => ({drawImage() {}})};
    queuedZoom.svg = {setAttribute() {}};
    queuedZoom.find = selector => zoomLabels[selector] || (zoomLabels[selector] = {});
    for (const method of ['finishTextDrag', 'finishStroke', 'controls', 'paint', 'positionText']) queuedZoom[method] = () => {};
    queuedZoom.renderError = () => { throw new Error('Pinch render failed'); };
    const initialRender = queuedZoom.render(1);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const firstBuffer = renderBuffers[renderBuffers.length - 1];
    queuedZoom.pinchZoom(.2);
    assert.strictEqual(queuedZoom.zoom, .8, 'Pinch can accumulate while PDF rendering is busy');
    pdfRenders[0].resolve(); await initialRender;
    assert.strictEqual(firstBuffer.width, 0, 'Completed renders release their temporary Safari backing store');
    assert.strictEqual(firstBuffer.height, 0);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.strictEqual(pdfRenders.length, 2, 'The latest zoom receives a queued PDF render');
    pdfRenders[1].resolve();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert(Math.abs(parseFloat(queuedZoom.sheet.style.width) - 524.8) < .00001);
    assert.strictEqual(zoomLabels['[data-zoom-label]'].textContent, '80%');
    assert.strictEqual(queuedZoom.rendering, false);
    const failedRender = assert.rejects(queuedZoom.render(1), /PDF page failed/);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const failedBuffer = renderBuffers[renderBuffers.length - 1];
    pdfRenders[2].reject(new Error('PDF page failed'));
    await failedRender;
    assert.strictEqual(failedBuffer.width, 0, 'Failed renders also release temporary canvas memory');
    assert.strictEqual(failedBuffer.height, 0);
    assert.strictEqual(queuedZoom.rendering, false, 'A failed page restores the viewer controls');

    const panning = Object.create(Editor.prototype), panFrames = new Map();
    let nextPanFrame = 0, panFullscreen = false;
    window.requestAnimationFrame = callback => { const id = ++nextPanFrame; panFrames.set(id, callback); return id; };
    window.cancelAnimationFrame = id => panFrames.delete(id);
    const panContainer = max => {
        let top = 0, left = 0;
        return {get scrollTop() { return top; }, set scrollTop(value) { top = Math.max(0, Math.min(max, value)); },
            get scrollLeft() { return left; }, set scrollLeft(value) { left = Math.max(0, Math.min(max, value)); }};
    };
    document.scrollingElement = panContainer(2000);
    panning.root = Object.assign(panContainer(2000), {classList: {contains: () => panFullscreen}});
    panning.scroller = Object.assign(panContainer(2000), {scrollWidth: 1500, clientWidth: 500, clientHeight: 800,
        contains: () => true});
    panning.pdf = {}; panning.tool = 'read'; panning.pointerId = null;
    panning.svg = {removeAttribute() {}, hasPointerCapture: () => false};
    panning.finishText = panning.paint = () => {};
    const diagonalWheel = pinchEvent({deltaX: 50, deltaY: 30});
    panning.pinchWheel(diagonalWheel);
    assert.strictEqual(diagonalWheel.defaultPrevented, true);
    assert.strictEqual(panning.scroller.scrollLeft, 50);
    assert.strictEqual(document.scrollingElement.scrollTop, 30, 'Diagonal wheel moves both axes in normal view');
    panFullscreen = true;
    panning.pinchWheel(pinchEvent({deltaX: -20, deltaY: 40}));
    assert.strictEqual(panning.scroller.scrollLeft, 30);
    assert.strictEqual(panning.root.scrollTop, 40, 'Fullscreen pans its own vertical viewer');
    assert.strictEqual(document.scrollingElement.scrollTop, 30, 'Fullscreen cannot pan the background page');
    panning.pinchWheel(pinchEvent({deltaX: 1, deltaY: 2, deltaMode: 1}));
    assert.strictEqual(panning.scroller.scrollLeft, 46);
    assert.strictEqual(panning.root.scrollTop, 72);
    const panTouch = (x, y, time, changes) => pinchEvent(Object.assign({type: 'touchmove', timeStamp: time,
        target: {closest: () => null}, touches: [{identifier: 1, clientX: x, clientY: y}]}, changes));
    panning.pinchTouchStart(panTouch(200, 200, 0, {type: 'touchstart'}));
    const diagonalTouch = panTouch(180, 170, 20);
    panning.pinchTouchMove(diagonalTouch);
    assert.strictEqual(diagonalTouch.defaultPrevented, true);
    assert.strictEqual(panning.scroller.scrollLeft, 66);
    assert.strictEqual(panning.root.scrollTop, 102, 'Single-finger swipe follows both coordinates');
    panning.pinchTouchMove(panTouch(170, 130, 40));
    assert.strictEqual(panning.scroller.scrollLeft, 76);
    assert.strictEqual(panning.root.scrollTop, 142, 'A swipe can change direction without locking to an axis');
    panning.pinchTouchEnd(panTouch(170, 130, 45, {type: 'touchend', touches: []}));
    const [frameId, glide] = Array.from(panFrames)[0]; panFrames.delete(frameId); glide(16);
    assert(panning.scroller.scrollLeft > 76 && panning.root.scrollTop > 142, 'A swipe glides in both directions');
    panning.stopPan(); assert.strictEqual(panFrames.size, 0, 'A new interaction stops momentum');
    panning.pinchTouchStart(panTouch(200, 200, 50, {type: 'touchstart'}));
    panning.pinchTouchMove(panTouch(190, 190, 60));
    panning.pinchTouchEnd(panTouch(190, 190, 65, {type: 'touchcancel', touches: []}));
    assert.strictEqual(panFrames.size, 0, 'Canceled swipes have no momentum');
    panning.pinchTouchStart(panTouch(200, 200, 70, {type: 'touchstart'}));
    panning.pinchTouchStart(pinchEvent({touches: touches(100)}));
    assert.strictEqual(panning.touchPan, null, 'A second finger switches from pan to pinch');
    panning.tool = 'pen'; panning.zoom = 1.5;
    const beforeTwoFingerX = panning.scroller.scrollLeft, beforeTwoFingerY = panning.root.scrollTop;
    const translatedTouches = touches(100).map(touch => Object.assign({}, touch, {clientX: touch.clientX - 20, clientY: -30}));
    panning.pinchTouchMove(pinchEvent({touches: translatedTouches}));
    assert.strictEqual(panning.scroller.scrollLeft, beforeTwoFingerX + 20);
    assert.strictEqual(panning.root.scrollTop, beforeTwoFingerY + 30, 'Two fingers pan diagonally even while a writing tool is active');
    assert.strictEqual(panning.zoom, 1.5, 'Translating both fingers does not change zoom');
    panning.pinchTouchEnd(pinchEvent({touches: []}));
    for (const changes of [{target: {closest: () => ({})}}, {}]) {
        panning.tool = changes.target ? 'read' : 'pen';
        const event = panTouch(200, 200, 80, Object.assign({type: 'touchstart'}, changes));
        panning.pinchTouchStart(event);
        assert.strictEqual(event.defaultPrevented, false, 'Text dragging and drawing tools keep their touch behavior');
    }
    panning.tool = 'read'; panning.scroller.scrollWidth = 500;
    const fittingWheel = pinchEvent({deltaX: 50, deltaY: 30}); panning.pinchWheel(fittingWheel);
    assert.strictEqual(fittingWheel.defaultPrevented, false, 'Scores that fit retain native page scrolling');
    const fittingTouch = panTouch(200, 200, 100, {type: 'touchstart'}); panning.pinchTouchStart(fittingTouch);
    assert.strictEqual(fittingTouch.defaultPrevented, false);

    const swiping = Object.create(Editor.prototype), swipeListeners = {}, turnedPages = [];
    swiping.root = {classList: {contains: () => false}};
    swiping.scroller = {style: {}, scrollWidth: 500, clientWidth: 500, contains: () => true,
        addEventListener(type, handler) { swipeListeners[type] = handler; }};
    swiping.pdf = {numPages: 3}; swiping.page = 2; swiping.ready = true; swiping.tool = 'read';
    swiping.svg = {removeAttribute() {}, hasPointerCapture: () => false};
    swiping.finishText = swiping.paint = () => {};
    swiping.find = selector => ({
        get disabled() { return selector === '[data-next]' ? swiping.page >= 3 : swiping.page <= 1; },
        click() { swiping.page += selector === '[data-next]' ? 1 : -1; turnedPages.push(swiping.page); }
    });
    swiping.bindPinchZoom();
    const swipeEvent = (type, x, y, time, changes) => panTouch(x, y, time, Object.assign({type,
        touches: type === 'touchend' || type === 'touchcancel' ? [] : [{identifier: 1, clientX: x, clientY: y}],
        changedTouches: [{identifier: 1, clientX: x, clientY: y}]}, changes));
    const swipe = (x, y = 4, changes = {}) => {
        const start = swipeEvent('touchstart', 200, 200, 0, changes.start);
        swipeListeners.touchstart(start);
        const move = swipeEvent('touchmove', 200 + x, 200 + y, 100, changes.move);
        swipeListeners.touchmove(move);
        const end = swipeEvent(changes.cancel ? 'touchcancel' : 'touchend', 200 + x, 200 + y, changes.time || 150, changes.end);
        swipeListeners[end.type](end);
        return {start, move, end};
    };
    const leftSwipe = swipe(-90);
    assert.strictEqual(swiping.page, 3, 'Swiping left turns to the next score page');
    assert.strictEqual(leftSwipe.start.defaultPrevented, false, 'Touchstart leaves native vertical scrolling available');
    assert.strictEqual(leftSwipe.move.defaultPrevented, true, 'A deliberate horizontal swipe suppresses native horizontal scrolling');
    assert.strictEqual(leftSwipe.end.defaultPrevented, true, 'Turning a page suppresses the synthetic tap');
    swipe(90); assert.strictEqual(swiping.page, 2, 'Swiping right turns to the previous page');
    swiping.page = 1; swipe(90); assert.strictEqual(swiping.page, 1, 'The first page never wraps');
    swiping.page = 3; swipe(-90); assert.strictEqual(swiping.page, 3, 'The last page never wraps');
    swiping.page = 2;
    for (const args of [[-20], [-70, 70], [-20, 100], [-90, 4, {time: 1000}], [-90, 4, {cancel: true}],
        [-90, 4, {end: {changedTouches: [{identifier: 2, clientX: 110, clientY: 204}]}}],
        [-90, 4, {start: {target: {closest: () => ({})}}}]]) {
        swipe(...args);
        assert.strictEqual(swiping.page, 2, 'Taps, diagonal/vertical scrolls, long holds, cancellation, other fingers and annotations never turn pages');
    }
    swipeListeners.touchstart(swipeEvent('touchstart', 200, 200, 0));
    const verticalSwipe = swipeEvent('touchmove', 200, 250, 30); swipeListeners.touchmove(verticalSwipe);
    swipeListeners.touchend(swipeEvent('touchend', 100, 250, 150));
    assert.strictEqual(verticalSwipe.defaultPrevented, false);
    assert.strictEqual(swiping.page, 2, 'A vertical reading scroll cannot become a page turn halfway through');
    for (const tool of ['pen', 'highlight', 'erase', 'text']) {
        swiping.tool = tool; swipe(-90);
        assert.strictEqual(swiping.page, 2, 'Annotation tools retain their one-finger gestures');
    }
    swiping.tool = 'read';
    for (const [key, value] of [['ready', false], ['rendering', true], ['printing', true],
        ['textDrag', {}], ['stroke', {}], ['touchPinching', true], ['gestureScale', 1]]) {
        const previous = swiping[key]; swiping[key] = value;
        swipe(-90); assert.strictEqual(swiping.page, 2, 'Loading, printing and unfinished gestures cannot turn pages');
        swiping[key] = previous;
    }
    swipeListeners.touchstart(swipeEvent('touchstart', 200, 200, 0));
    swipeListeners.touchstart(pinchEvent({touches: touches(100)}));
    swipeListeners.touchend(swipeEvent('touchend', 100, 200, 150));
    assert.strictEqual(swiping.page, 2, 'A two-finger pinch never finishes as a page turn');
    swipeListeners.touchstart(swipeEvent('touchstart', 200, 200, 0));
    swipeListeners.touchstart(pinchEvent({touches: [...touches(100), {identifier: 3}]}));
    swipeListeners.touchend(swipeEvent('touchend', 100, 200, 150));
    assert.strictEqual(swiping.page, 2, 'Extra fingers cancel a pending page turn');
    assert.deepStrictEqual(turnedPages, [3, 2], 'Each deliberate swipe activates exactly one existing page control');

    let wheelTime = 0;
    const trackpadScroll = (x, y = 0, changes = {}) => {
        const event = pinchEvent(Object.assign({deltaX: x, deltaY: y, timeStamp: wheelTime += 20,
            target: {closest: () => null}}, changes));
        swipeListeners.wheel(event);
        return event;
    };
    const newWheelGesture = () => { wheelTime += 300; swiping.wheelSwipe = null; swiping.page = 2; };
    turnedPages.length = 0; swiping.page = 1;
    trackpadScroll(12); trackpadScroll(18);
    assert.strictEqual(swiping.page, 1, 'Small trackpad deltas accumulate before turning a page');
    assert.strictEqual(trackpadScroll(25).defaultPrevented, true);
    assert.strictEqual(swiping.page, 2, 'A leftward trackpad swipe advances the score');
    swiping.rendering = true;
    assert.strictEqual(trackpadScroll(100).defaultPrevented, true, 'Momentum stays consumed during page rendering');
    swiping.rendering = false;
    for (const x of [90, 60, 40, 20, 5, -3]) trackpadScroll(x);
    assert.strictEqual(swiping.page, 2, 'Momentum and a small rebound cannot skip more pages');
    wheelTime += 300; trackpadScroll(70);
    assert.strictEqual(swiping.page, 3, 'A fresh trackpad gesture can turn another page');
    wheelTime += 300; trackpadScroll(-70);
    assert.strictEqual(swiping.page, 2, 'The reverse trackpad gesture turns to the previous page');
    assert.deepStrictEqual(turnedPages, [2, 3, 2]);
    newWheelGesture(); swiping.page = 1;
    trackpadScroll(70);
    for (let i = 0; i < 20; i++) trackpadScroll(.5);
    assert.strictEqual(swiping.page, 2, 'A long low-energy momentum tail never turns an extra page');
    trackpadScroll(70);
    assert.strictEqual(swiping.page, 3, 'A fresh swipe at the same pointer position works without waiting for momentum events to stop');
    wheelTime += 180; trackpadScroll(-70);
    assert.strictEqual(swiping.page, 2, 'A deliberate reverse swipe works without moving the pointer or waiting for an idle gap');
    newWheelGesture(); swiping.page = 1;
    trackpadScroll(70);
    for (let i = 0; i < 20; i++) trackpadScroll(.5);
    for (const x of [2, 4, 8, 12, 20, 20]) trackpadScroll(x);
    assert.strictEqual(swiping.page, 3, 'A new swipe can build gradually after the previous momentum tail');
    newWheelGesture(); swiping.page = 1;
    trackpadScroll(70);
    for (const x of [100, 80, 60, 40, 20, 10, 5, 2, .5, -.5, -3]) trackpadScroll(x);
    assert.strictEqual(swiping.page, 2, 'Acceleration, deceleration and tiny rebound within one flick still turn only one page');
    assert.strictEqual(trackpadScroll(0, 100).defaultPrevented, false, 'Vertical scrolling remains native immediately after a horizontal swipe');
    for (const [page, x] of [[1, -70], [3, 70]]) {
        newWheelGesture(); swiping.page = page; trackpadScroll(x);
        assert.strictEqual(swiping.page, page, 'Trackpad gestures do not wrap past the score boundaries');
    }
    newWheelGesture();
    assert.strictEqual(trackpadScroll(1).defaultPrevented, true, 'The first horizontal event suppresses browser history navigation');
    trackpadScroll(20); assert.strictEqual(swiping.page, 2, 'A tiny gesture never turns the page');
    newWheelGesture();
    assert.strictEqual(trackpadScroll(5, 60).defaultPrevented, false);
    assert.strictEqual(trackpadScroll(120).defaultPrevented, false);
    assert.strictEqual(swiping.page, 2, 'A vertical scroll cannot become a page turn halfway through');
    newWheelGesture();
    assert.strictEqual(trackpadScroll(60, 50).defaultPrevented, false, 'Diagonal scrolling stays native');
    assert.strictEqual(swiping.page, 2);
    for (const changes of [{shiftKey: true}, {metaKey: true}, {target: {closest: () => ({})}}]) {
        newWheelGesture();
        assert.strictEqual(trackpadScroll(70, 0, changes).defaultPrevented, false);
        assert.strictEqual(swiping.page, 2, 'Modified scrolling and text controls do not turn pages');
    }
    for (const [key, value] of [['ready', false], ['rendering', true], ['printing', true], ['tool', 'pen'],
        ['tool', 'highlight'], ['tool', 'text'], ['tool', 'erase'], ['textDrag', {}], ['stroke', {}],
        ['touchPinching', true], ['gestureScale', 1]]) {
        newWheelGesture();
        const previous = swiping[key]; swiping[key] = value;
        assert.strictEqual(trackpadScroll(70).defaultPrevented, false);
        assert.strictEqual(swiping.page, 2, 'Blocked editors and annotation gestures cannot turn pages with the trackpad');
        swiping[key] = previous;
    }
    newWheelGesture(); swiping.scroller.scrollWidth = 1000; swiping.scroller.scrollLeft = 0;
    trackpadScroll(70);
    assert.strictEqual(swiping.page, 2, 'Zoomed scores keep horizontal trackpad panning');
    assert.strictEqual(swiping.scroller.scrollLeft, 70);
    swiping.scroller.scrollWidth = 500;
    for (const deltaMode of [1, 2]) {
        newWheelGesture(); trackpadScroll(deltaMode === 1 ? 4 : 1, 0, {deltaMode});
        assert.strictEqual(swiping.page, 3, 'Line/page wheel units use the same page-turn threshold');
    }
    newWheelGesture(); trackpadScroll(20);
    swiping.pinchZoom = () => {};
    trackpadScroll(0, -20, {ctrlKey: true});
    assert.strictEqual(swiping.wheelSwipe, null, 'Trackpad pinch zoom discards an unfinished horizontal gesture');
    assert.strictEqual(swiping.page, 2);
    delete window.requestAnimationFrame; delete window.cancelAnimationFrame; delete document.scrollingElement;

    const zoomProtection = Object.create(Editor.prototype);
    let protectedFullscreen = false, protectedClicks = 0;
    const protectedButton = {disabled: false, click: () => { protectedClicks++; }};
    const outsideTarget = {closest: selector => selector === 'button, a' ? protectedButton : null};
    const scoreTarget = {isScore: true, closest: () => null};
    const scoreTaps = [];
    zoomProtection.tool = 'read';
    zoomProtection.root = {classList: {contains: () => protectedFullscreen}, dispatchEvent: event => scoreTaps.push(event.type)};
    zoomProtection.scroller = {contains: target => !!target.isScore};
    const protectedEvent = changes => pinchEvent(Object.assign({type: 'touchend', timeStamp: 0, touches: [],
        changedTouches: [{clientX: 10, clientY: 20}], target: outsideTarget}, changes));
    for (const type of ['wheel', 'gesturestart', 'gesturechange', 'gestureend', 'touchstart', 'touchmove', 'touchend', 'dblclick']) {
        const event = protectedEvent({type, ctrlKey: true, touches: [{clientX: 0, clientY: 0}, {clientX: 100, clientY: 0}]});
        zoomProtection.preventFullscreenPageZoom(event);
        assert.strictEqual(event.defaultPrevented, false, 'Normal-view page zoom is unchanged');
    }
    protectedFullscreen = true;
    for (const type of ['gesturestart', 'gesturechange', 'gestureend', 'dblclick']) {
        const event = protectedEvent({type}); zoomProtection.preventFullscreenPageZoom(event);
        assert.strictEqual(event.defaultPrevented, true, 'Fullscreen blocks browser gesture/double-click zoom');
    }
    const protectedScroll = protectedEvent({type: 'wheel'}); zoomProtection.preventFullscreenPageZoom(protectedScroll);
    assert.strictEqual(protectedScroll.defaultPrevented, false, 'Ordinary scrolling remains available');
    const protectedWheel = protectedEvent({type: 'wheel', ctrlKey: true, target: scoreTarget});
    zoomProtection.preventFullscreenPageZoom(protectedWheel);
    assert.strictEqual(protectedWheel.defaultPrevented, true);
    pinch.pdf = {}; pinch.zoom = .75; pinch.pinchWheelTime = 0;
    pinch.pinchWheel(protectedWheel);
    assert.strictEqual(pinch.zoom, .8, 'Preventing browser zoom still lets the score zoom by 5%');
    for (const type of ['touchstart', 'touchmove']) {
        const event = protectedEvent({type, touches: touches(100)}); zoomProtection.preventFullscreenPageZoom(event);
        assert.strictEqual(event.defaultPrevented, true, 'Multitouch outside the score cannot zoom the fullscreen page');
    }
    const protectTap = (time, changes) => {
        zoomProtection.preventFullscreenPageZoom(protectedEvent(Object.assign({type: 'touchstart', timeStamp: time,
            touches: [{clientX: 10, clientY: 20}]}, changes)));
        const end = protectedEvent(Object.assign({timeStamp: time + 30}, changes));
        zoomProtection.preventFullscreenPageZoom(end); return end;
    };
    const firstTap = protectTap(100);
    assert.strictEqual(firstTap.defaultPrevented, false, 'A first button tap retains its native click');
    protectedButton.click(); // Native activation after the unprevented first tap.
    const secondTap = protectTap(200);
    assert.strictEqual(secondTap.defaultPrevented, true, 'The second tap cannot zoom the page');
    assert.strictEqual(protectedClicks, 2, 'Both button presses activate exactly once');
    protectedButton.disabled = true;
    assert.strictEqual(protectTap(300).defaultPrevented, true);
    assert.strictEqual(protectedClicks, 2, 'Disabled buttons never activate during double-tap protection');
    assert.strictEqual(protectTap(400, {target: scoreTarget}).defaultPrevented, true, 'Double taps on the score also cannot magnify the page');
    assert.deepStrictEqual(scoreTaps, ['score:tap'], 'Only the tap on the score toggles controls, even when the browser click is suppressed.');
    const fieldTarget = {closest: () => ({})};
    assert.strictEqual(protectTap(500, {target: fieldTarget}).defaultPrevented, false, 'Native input focus/pickers remain available');
    protectTap(600);
    zoomProtection.preventFullscreenPageZoom(protectedEvent({type: 'touchstart', timeStamp: 700, touches: [{clientX: 10, clientY: 20}]}));
    zoomProtection.preventFullscreenPageZoom(protectedEvent({type: 'touchmove', timeStamp: 710, touches: [{clientX: 60, clientY: 80}]}));
    const swipeEnd = protectedEvent({timeStamp: 750}); zoomProtection.preventFullscreenPageZoom(swipeEnd);
    assert.strictEqual(swipeEnd.defaultPrevented, false, 'Swipes are not mistaken for repeated taps');
    for (const tool of ['pen', 'text', 'highlight', 'erase']) {
        zoomProtection.tool = tool;
        protectTap(900, {target: scoreTarget});
    }
    zoomProtection.tool = 'read';
    protectTap(1000, {target: {isScore: true, closest: selector => selector.includes('[data-mark-id]') ? {} : null}});
    const touch = (type, timeStamp, touches) => zoomProtection.preventFullscreenPageZoom(
        protectedEvent({type, timeStamp, touches, target: scoreTarget}));
    const finger = {clientX: 10, clientY: 20};
    touch('touchstart', 1100, [finger]); touch('touchmove', 1120, [{clientX: 40, clientY: 35}]); touch('touchend', 1200, []);
    touch('touchstart', 1300, [finger]); touch('touchstart', 1310, [finger, finger]); touch('touchend', 1400, []);
    touch('touchstart', 1500, [finger]); touch('touchcancel', 1510, []); touch('touchend', 1550, []);
    touch('touchstart', 1600, [finger]); touch('touchend', 2100, []);
    const pointer = (type, changes) => zoomProtection.preventFullscreenPageZoom(Object.assign({
        type, isPrimary: true, pointerType: 'mouse', button: 0, timeStamp: 2200,
        clientX: 10, clientY: 20, target: scoreTarget
    }, changes));
    zoomProtection.tool = 'pen';
    pointer('pointerdown', {pointerType: 'touch'});
    zoomProtection.tool = 'read'; // Existing outside-sheet handling deselects the pen in the margin.
    touch('touchstart', 2200, [finger]);
    pointer('pointerup', {pointerType: 'touch'});
    touch('touchend', 2240, []);
    assert.strictEqual(scoreTaps.length, 1, 'A tap that deselects a drawing tool cannot hide the controls.');
    pointer('pointerdown'); pointer('pointermove', {clientX: 80}); pointer('pointerup');
    pointer('pointerdown', {button: 2}); pointer('pointerup', {button: 2});
    assert.strictEqual(scoreTaps.length, 1, 'Drawing tools, text marks, drags, pinches, canceled gestures, holds and touch pointer events do not toggle controls.');
    pointer('pointerdown'); pointer('pointerup');
    protectTap(2400, {target: scoreTarget});
    assert.strictEqual(scoreTaps.length, 3, 'Mouse clicks and single taps each toggle once.');
    protectedFullscreen = false;
    protectTap(2600, {target: scoreTarget});
    assert.strictEqual(scoreTaps.length, 3, 'Taps in normal view leave the controls alone.');
    const exited = protectedEvent({type: 'wheel', ctrlKey: true}); zoomProtection.preventFullscreenPageZoom(exited);
    assert.strictEqual(exited.defaultPrevented, false, 'Leaving fullscreen restores page zoom');

    const printEditor = Object.create(Editor.prototype);
    printEditor.canExport = true;
    const printedPages = [], printMessages = [];
    printEditor.pdf = {numPages: 3, getPage: async number => ({
        getViewport: ({scale}) => ({width: 612 * scale, height: 792 * scale}),
        render: () => { printedPages.push(number); return {promise: Promise.resolve()}; }
    })};
    printEditor.store = new Markings(async data => ({revision: data.revision + 1}));
    printEditor.store.load({revision: 0, marks: [
        {id: 'first', page: 1, type: 'text', text: '1', x: .2, y: .3, size: .02, color: '#20252b'},
        {id: 'last', page: 3, type: 'stroke', points: [{x: .1, y: .2}], width: .004, color: '#20252b'}
    ]});
    printEditor.page = 2; printEditor.ready = true; printEditor.rendering = false; printEditor.printing = false;
    printEditor.finishTextDrag = () => {}; printEditor.finishStroke = () => {}; printEditor.finishText = () => {};
    printEditor.controls = () => {}; printEditor.message = value => printMessages.push(value);
    printEditor.changed = () => {};
    let afterPrint, printCalls = 0;
    window.addEventListener = (event, callback) => { if (event === 'afterprint') afterPrint = callback; };
    window.print = () => { printCalls++; assert(bodyClasses.has('score-printing')); };
    await printEditor.printScore();
    assert.deepStrictEqual(printedPages, [1, 2, 3], 'Print prepares every PDF page in order');
    assert.strictEqual(printCalls, 1);
    assert.strictEqual(printEditor.page, 2, 'Printing must leave the open score page unchanged');
    assert.strictEqual(body.children.length, 1);
    assert.strictEqual(body.children[0].children.length, 3);
    assert.strictEqual(head.children[0].textContent, '@page { size: 612pt 792pt; margin: 0; }', 'Print paper matches the PDF instead of the browser default');
    assert.strictEqual(body.children[0].children[0].style.width, '98%', 'Print page nearly fills the paper with room for pagination rounding');
    assert.strictEqual(body.children[0].children[0].style.aspectRatio, '612 / 792', 'Print preserves the original PDF aspect ratio');
    assert.strictEqual(body.children[0].children[0].children[0].style.width, '100%', 'Canvas fits its print page');
    assert.strictEqual(body.children[0].children[0].children[1].children[0].tag, 'text');
    assert.strictEqual(body.children[0].children[1].children[1].children.length, 0);
    assert.strictEqual(body.children[0].children[2].children[1].children[0].tag, 'path');
    afterPrint();
    assert.strictEqual(body.children.length, 0, 'Print pages are removed after the dialog closes');
    assert.strictEqual(head.children.length, 0, 'Temporary paper size is removed after printing');
    assert.strictEqual(bodyClasses.has('score-printing'), false);
    printEditor.pdf.getPage = async () => { throw new Error('PDF page failed'); };
    await printEditor.printScore();
    assert.strictEqual(printCalls, 1, 'A missing PDF page must not print an incomplete document');
    assert.strictEqual(body.children.length, 0);
    assert(printMessages.pop().includes('Could not prepare every score page'));

    const previewButton = {disabled: false}, previewStatus = {};
    const previewContainer = {getAttribute: key => key === 'data-score-export-access' ? '1' : '/original.pdf', querySelector: key => key === '[data-print]' ? previewButton : previewStatus};
    const originalPages = [];
    await window.ScoreEditor.printOriginal(previewContainer, {getDocument: () => ({promise: Promise.resolve({numPages: 2, getPage: async number => ({getViewport: ({scale}) => ({width: 612 * scale, height: 792 * scale}), render: () => { originalPages.push(number); return {promise: Promise.resolve()}; }})})})});
    assert.deepStrictEqual(originalPages, [1, 2], 'An Available export can print the original while on a blocked-score preview');
    assert.strictEqual(previewButton.disabled, false);
    afterPrint();
    previewContainer.getAttribute = () => '0';
    await window.ScoreEditor.printOriginal(previewContainer, {getDocument: () => {throw new Error('Blocked exports must not fetch the PDF');}});

    const touchEditor = Object.create(Editor.prototype);
    let blockedTouches = 0;
    const touchMove = {preventDefault: () => { blockedTouches++; }};
    for (const tool of ['pen', 'text', 'erase']) {
        touchEditor.tool = tool;
        touchEditor.preventTouchScroll(touchMove);
    }
    assert.strictEqual(blockedTouches, 3, 'Touch drags on the score cannot scroll while an editing tool is selected');
    touchEditor.tool = 'read'; touchEditor.preventTouchScroll(touchMove);
    assert.strictEqual(blockedTouches, 3, 'Read mode still permits normal touch scrolling');

    const requests = [];
    const concurrent = new Markings(data => new Promise((resolve, reject) => requests.push({data, resolve, reject})));
    concurrent.load({revision: 0, marks: []}); concurrent.replace([a]);
    const firstSave = concurrent.flush();
    concurrent.replace([a, b]); await concurrent.flush();
    assert.strictEqual(requests.length, 1, 'Only one save may be in flight');
    requests[0].resolve({revision: 1});
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.strictEqual(requests.length, 2);
    assert.strictEqual(requests[1].data.revision, 1);
    assert.strictEqual(requests[1].data.marks.length, 2);
    requests[1].resolve({revision: 2}); await firstSave;
    assert.strictEqual(concurrent.dirty, false);

    concurrent.replace([b]);
    const failed = concurrent.flush(); requests[2].reject(new Error('offline')); await failed;
    assert.strictEqual(concurrent.state, 'error'); assert.strictEqual(concurrent.dirty, true);
    concurrent.replace([a]);
    const retry = concurrent.flush();
    assert.strictEqual(requests[3].data.marks[0], b, 'Retry the original snapshot if its response was lost');
    assert.strictEqual(requests[3].data.revision, 2);
    requests[3].resolve({revision: 3});
    for (let i = 0; i < 5; i++) await Promise.resolve();
    requests[4].resolve({revision: 4}); await retry;
    assert.strictEqual(concurrent.marks[0], a); assert.strictEqual(concurrent.dirty, false);

    concurrent.replace([b]);
    const conflict = concurrent.flush(); requests[5].reject({response: {status: 409}}); await conflict;
    assert.strictEqual(concurrent.conflict, true); assert.strictEqual(concurrent.dirty, true);
    await concurrent.flush(); assert.strictEqual(requests.length, 6, 'A conflict cannot silently overwrite another device');

    const invalid = new Markings(async () => '<html>login</html>');
    invalid.load({revision: 0, marks: []}); invalid.replace([a]); await invalid.flush();
    assert.strictEqual(invalid.state, 'error'); assert.strictEqual(invalid.dirty, true);
    const p = point({clientX: 350, clientY: 500}, {left: 100, top: 100, width: 500, height: 800});
    assert.strictEqual(p.x, .5); assert.strictEqual(p.y, .5);
    const zoomed = point({clientX: 600, clientY: 900}, {left: 100, top: 100, width: 1000, height: 1600});
    assert.strictEqual(zoomed.x, p.x); assert.strictEqual(zoomed.y, p.y);
    assert.strictEqual(roundPoint({x: 0.333333333, y: 0}).x, .33333);
    console.log('Passed: score annotation persistence, full-document printing, text dragging, zoom limits, highlighting, clear/undo, touch scrolling, page coordinates, autosave, retries and conflicts.');
};
