(function (root) {
    'use strict';
    const clamp = value => Math.max(0, Math.min(1, value));
    const point = (event, bounds) => ({x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height)});
    const roundPoint = p => ({x: Math.round(p.x * 100000) / 100000, y: Math.round(p.y * 100000) / 100000});

    let activePrintPages = null, activePrintStyle = null;
    async function printPdf(pdf, marks, paintMarks, message, changed) {
        if (activePrintPages) activePrintPages.remove();
        if (activePrintStyle) activePrintStyle.remove();
        const pages = document.createElement('div');
        pages.className = 'score-print-pages';
        activePrintPages = pages;
        let pageStyle;
        let paper;
        try {
            for (let number = 1; number <= pdf.numPages; number++) {
                message('Preparing page ' + number + ' of ' + pdf.numPages + ' for print\u2026');
                const page = await pdf.getPage(number);
                const original = page.getViewport({scale: 1});
                if (number === 1) paper = original;
                const ratio = original.height / original.width;
                const scale = Math.min(1200 / original.width, Math.sqrt(2200000 / (original.width * original.height)));
                const viewport = page.getViewport({scale});
                const sheet = document.createElement('div');
                sheet.className = 'score-print-page';
                sheet.style.width = '98%'; sheet.style.aspectRatio = original.width + ' / ' + original.height;
                const canvas = document.createElement('canvas');
                canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
                canvas.style.width = '100%'; canvas.style.height = '100%';
                await page.render({canvasContext: canvas.getContext('2d'), viewport}).promise;
                const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                svg.setAttribute('viewBox', '0 0 1000 ' + (1000 * ratio));
                svg.style.width = '100%'; svg.style.height = '100%';
                paintMarks(svg, number, ratio, marks);
                sheet.appendChild(canvas); sheet.appendChild(svg); pages.appendChild(sheet);
            }
            if (!paper) throw new Error('PDF has no printable pages');
            pageStyle = document.createElement('style');
            pageStyle.textContent = '@page { size: ' + paper.width + 'pt ' + paper.height + 'pt; margin: 0; }';
            document.head.appendChild(pageStyle);
            activePrintStyle = pageStyle;
            document.body.appendChild(pages);
            document.body.classList.add('score-printing');
            root.addEventListener('afterprint', () => {
                if (activePrintPages !== pages) return;
                pages.remove(); activePrintPages = null;
                pageStyle.remove(); activePrintStyle = null;
                document.body.classList.remove('score-printing');
                changed();
            }, {once: true});
            root.print();
            changed();
        } catch (error) {
            pages.remove(); activePrintPages = null;
            if (pageStyle) pageStyle.remove();
            activePrintStyle = null;
            document.body.classList.remove('score-printing');
            message('Could not prepare every score page for printing. Please try again.', true);
        }
    }
    async function printOriginal(container, pdfjs) {
        const button = container.querySelector('[data-print]');
        if (container.getAttribute('data-score-export-access') !== '1' || button.disabled) return;
        button.disabled = true;
        const message = text => { container.querySelector('[data-score-status]').textContent = text; };
        try {
            const pdf = await pdfjs.getDocument({url: container.getAttribute('data-pdf-url')}).promise;
            await printPdf(pdf, [], function () {}, message, function () {});
        } catch (error) { message('Could not load the score for printing. Please try again.'); }
        finally { button.disabled = false; }
    }

    class Markings {
        constructor(save, changed) {
            this.save = save;
            this.changed = changed || function () {};
            this.marks = [];
            this.undoStack = [];
            this.redoStack = [];
            this.revision = 0;
            this.edits = this.savedEdits = 0;
            this.saving = false;
            this.pending = null;
            this.conflict = false;
            this.state = 'loading';
        }
        load(data) {
            if (!data || !Array.isArray(data.marks) || !Number.isInteger(data.revision) || data.revision < 0) throw new Error('Invalid saved markings');
            this.marks = data.marks;
            this.revision = data.revision;
            this.undoStack = []; this.redoStack = [];
            this.edits = this.savedEdits = 0;
            this.pending = null; this.conflict = false;
            this.state = 'saved'; this.changed();
        }
        get dirty() { return this.edits !== this.savedEdits || this.pending !== null; }
        replace(marks, checkpoint = true) {
            if (checkpoint) this.undoStack.push(this.marks);
            if (this.undoStack.length > 100) this.undoStack.shift();
            this.redoStack = [];
            this.marks = marks; this.edits++; this.state = 'unsaved'; this.changed();
        }
        undo() {
            if (!this.undoStack.length) return;
            this.redoStack.push(this.marks); this.marks = this.undoStack.pop();
            this.edits++; this.state = 'unsaved'; this.changed();
        }
        redo() {
            if (!this.redoStack.length) return;
            this.undoStack.push(this.marks); this.marks = this.redoStack.pop();
            this.edits++; this.state = 'unsaved'; this.changed();
        }
        async flush() {
            if (this.saving || this.conflict || !this.dirty) return;
            this.saving = true;
            this.pending = this.pending || {marks: this.marks, revision: this.revision, edits: this.edits};
            const pending = this.pending;
            this.state = 'saving'; this.changed();
            let succeeded = false;
            try {
                const result = await this.save({marks: pending.marks, revision: pending.revision});
                if (!result || result.revision !== pending.revision + 1) throw new Error('Save was not acknowledged');
                this.revision = result.revision;
                this.savedEdits = pending.edits;
                this.pending = null;
                this.state = this.dirty ? 'unsaved' : 'saved';
                succeeded = true;
            } catch (error) {
                this.conflict = !!(error.response && error.response.status === 409);
                this.state = this.conflict ? 'conflict' : 'error';
            } finally {
                this.saving = false; this.changed();
            }
            if (succeeded && this.dirty) await this.flush();
        }
    }

    class Editor {
        constructor(container, pdfjs, http) {
            this.root = container; this.pdfjs = pdfjs; this.http = http;
            this.canvas = this.find('canvas'); this.svg = this.find('.score-markings');
            this.sheet = this.find('.score-sheet'); this.scroller = this.find('.score-scroll');
            this.status = this.find('[data-score-status]');
            this.tool = 'read'; this.page = 1; this.zoom = root.matchMedia('(max-width: 767px)').matches ? 1 : 0.75;
            this.find('[data-zoom-label]').textContent = Math.round(this.zoom * 100) + '%';
            this.ready = false; this.rendering = false; this.printing = false; this.renderId = 0;
            this.stroke = null; this.textDrag = null; this.pointerId = null; this.pdf = null; this.textDraft = null;
            this.store = new Markings(data => this.http.put(this.url, Object.assign({}, this.identity, data)).then(response => response.data), () => this.changed());
            this.url = container.getAttribute('data-annotations-url');
            this.canExport = container.getAttribute('data-score-export-access') === '1';
            this.restoreWidth();
            this.bind(); this.start();
        }
        find(selector) { return this.root.querySelector(selector); }
        all(selector) { return this.root.querySelectorAll(selector); }
        async start() {
            this.ready = false; this.message('Loading score\u2026'); this.controls();
            try {
                this.pdf = this.pdf || await this.pdfjs.getDocument({url: this.root.getAttribute('data-pdf-url')}).promise;
                if (this.pdf.numPages > 2000) throw new Error('Too many pages');
                this.identity = {score: this.root.getAttribute('data-score-version'), fingerprint: this.pdf.fingerprint};
                await this.render(this.page);
                const data = this.url ? (await this.http.get(this.url, {params: this.identity})).data : {revision: 0, marks: []};
                this.store.load(data);
                this.ready = true; this.changed();
            } catch (error) {
                this.message('Your score or saved markings could not be loaded. Retry to begin editing.', true);
                this.find('[data-retry-load]').hidden = false;
                this.controls();
            }
        }
        message(text, error) {
            this.status.textContent = text;
            this.status.classList.toggle('text-danger', !!error);
        }
        changed() {
            this.paint(); this.controls();
            const labels = {loading: 'Loading your markings\u2026', saved: 'All markings saved', unsaved: 'Unsaved changes\u2026', saving: 'Saving\u2026', error: 'Could not save. Your changes are still here. Retry before leaving.', conflict: 'The score or markings changed elsewhere. Reload to continue; your changes have not been saved.'};
            this.message(this.url ? labels[this.store.state] : '', ['error', 'conflict'].includes(this.store.state));
            this.find('[data-retry-save]').hidden = this.store.state !== 'error';
            this.find('[data-reload-score]').hidden = !this.store.conflict;
            clearTimeout(this.saveTimer);
            if (this.url && this.store.state === 'unsaved') this.saveTimer = setTimeout(() => this.store.flush(), 650);
        }
        controls() {
            const editing = !!this.url && this.ready && !this.rendering && !this.store.conflict;
            if (this.textDraft) this.textDraft.input.readOnly = this.store.conflict;
            this.all('[data-edit-control]').forEach(el => { el.disabled = !editing; });
            this.find('.score-color-button').classList.toggle('disabled', !editing);
            this.find('[data-undo]').disabled = !editing || !this.store.undoStack.length;
            this.find('[data-redo]').disabled = !editing || !this.store.redoStack.length;
            this.find('[data-clear-all]').disabled = !editing || !this.store.marks.length;
            // Guest annotation controls open signup even while the PDF is loading.
            this.all('.score-toolbar [data-bs-toggle="modal"]').forEach(el => {
                el.disabled = false; el.classList.remove('disabled');
            });
            this.find('[data-prev]').disabled = !this.pdf || this.rendering || this.page <= 1;
            this.find('[data-next]').disabled = !this.pdf || this.rendering || this.page >= this.pdf.numPages;
            this.find('[data-print]').disabled = this.canExport !== false && (!this.ready || this.rendering || this.printing);
            this.all('[data-zoom]').forEach(el => {
                const step = Number(el.getAttribute('data-zoom'));
                el.disabled = !this.pdf || this.rendering || (step < 0 && this.zoom <= 0.5) || (step > 0 && this.zoom >= 2.5);
            });
            const canPan = this.canPanScore();
            this.scroller.style.touchAction = canPan ? 'none' : 'pan-y';
            const touchAction = this.tool === 'read' && !canPan ? 'pan-y' : 'none';
            this.sheet.style.touchAction = touchAction;
            this.svg.style.touchAction = touchAction;
            this.svg.setAttribute('data-tool', this.tool);
            this.svg.style.cursor = this.tool === 'read' ? 'auto' : (this.tool === 'text' ? 'text' : 'crosshair');
            this.all('button[data-tool]').forEach(el => {
                const selected = el.getAttribute('data-tool') === this.tool;
                el.classList.toggle('active', selected); el.setAttribute('aria-pressed', String(selected));
            });
        }
        selectTool(tool) {
            this.stopPan();
            const next = this.tool === tool ? 'read' : tool;
            this.finishTextDrag(); this.finishStroke(); this.finishText();
            this.tool = next; this.controls();
            this.updatePaletteColor();
        }
        updatePaletteColor() {
            const color = this.find('[data-color]').value;
            this.find('.score-color-button .icon-palette').style.color = color;
            this.all('[data-color-option]').forEach(option => {
                const selected = option.getAttribute('data-color-option') === color;
                option.setAttribute('aria-pressed', String(selected));
                option.querySelector('[data-color-check]').hidden = !selected;
            });
        }
        selectColor(value) {
            if (!/^#[0-9a-f]{6}$/i.test(value)) return;
            this.find('[data-color]').value = value.toLowerCase();
            this.updatePaletteColor();
        }
        restoreWidth() {
            let value;
            try { value = root.localStorage.getItem('pianolit.score.pen-width'); } catch (error) { return; }
            if (value) this.selectWidth(value, false);
        }
        selectWidth(value, remember = true) {
            if (![0.001, 0.002, 0.004, 0.006, 0.009, 0.013, 0.018].includes(Number(value))) return;
            value = String(Number(value));
            this.find('[data-width]').value = value;
            this.all('[data-width-option]').forEach(option => {
                const selected = option.getAttribute('data-width-option') === value;
                option.classList.toggle('active', selected);
                option.setAttribute('aria-checked', String(selected));
                option.querySelector('[data-width-check]').hidden = !selected;
                if (selected) this.find('[data-width-preview]').setAttribute('stroke-width', option.querySelector('[data-width-sample]').getAttribute('stroke-width'));
            });
            if (remember) {
                try { root.localStorage.setItem('pianolit.score.pen-width', value); } catch (error) { /* Editing still works when browser storage is unavailable. */ }
            }
        }
        clearAll() {
            if (!this.ready || this.rendering || this.store.conflict) return;
            this.finishTextDrag(); this.finishStroke(); this.finishText();
            if (this.store.marks.length) this.store.replace([]);
        }
        toggleFullscreen() {
            this.stopPan();
            this.fullscreenTap = null; this.lastFullscreenTap = null;
            const active = !this.root.classList.contains('is-fullscreen');
            this.root.classList.toggle('is-fullscreen', active);
            this.find('.score-toolbar').classList.toggle('shadow', active);
            this.find('.score-toolbar').classList.toggle('rounded-top', !active);
            document.body.classList.toggle('score-editor-fullscreen-open', active);
            const button = this.find('[data-fullscreen]');
            button.setAttribute('aria-label', active ? 'Exit full screen' : 'Full screen');
            button.setAttribute('title', active ? 'Exit full screen' : 'Full screen');
            button.querySelector('i').classList.toggle('icon-maximize', !active);
            button.querySelector('i').classList.toggle('icon-minimize', active);
            if (this.pdf) this.render(this.page).catch(() => this.renderError());
        }
        preventTouchScroll(event) {
            if (this.tool !== 'read' || this.textDrag) event.preventDefault();
        }
        adjustZoom(step) {
            const next = Math.max(0.5, Math.min(2.5, Math.round((this.zoom + step) * 100) / 100));
            if (next === this.zoom) return;
            this.zoom = next;
            this.render(this.page).catch(() => this.renderError());
        }
        cancelPinchMarking() {
            this.stopPan();
            this.wheelSwipe = null;
            const pointer = this.pointerId;
            this.stroke = null; this.textDrag = null; this.pointerId = null;
            this.svg.removeAttribute('data-dragging-text');
            if (pointer !== null && this.svg.hasPointerCapture(pointer)) this.svg.releasePointerCapture(pointer);
            this.finishText(); this.paint();
        }
        pinchZoom(amount) {
            if (!this.pdf || this.printing || !Number.isFinite(amount)) return;
            // Accumulate small movements, then zoom in finer 5% steps.
            const threshold = Math.log(1.2);
            this.pinchAmount = (this.pinchAmount || 0) + amount;
            const steps = Math.trunc(this.pinchAmount / threshold);
            if (!steps) return;
            this.pinchAmount -= steps * threshold;
            this.adjustZoom(steps * 0.05);
        }
        canPanScore() {
            return !!this.pdf && !this.printing && this.scroller.scrollWidth > this.scroller.clientWidth + 1;
        }
        panScore(x, y) {
            // The existing layout scrolls horizontally here and vertically in its outer viewer.
            const vertical = this.root.classList.contains('is-fullscreen') ? this.root : document.scrollingElement;
            const beforeX = this.scroller.scrollLeft, beforeY = vertical.scrollTop;
            this.scroller.scrollLeft += x; vertical.scrollTop += y;
            return this.scroller.scrollLeft !== beforeX || vertical.scrollTop !== beforeY;
        }
        stopPan() {
            if (this.panFrame) root.cancelAnimationFrame(this.panFrame);
            this.panFrame = null; this.touchPan = null; this.touchSwipe = null;
        }
        canSwipeScore() {
            return this.ready && !!this.pdf && this.pdf.numPages > 1 && !this.rendering && !this.printing &&
                this.tool === 'read' && !this.textDrag && !this.stroke && !this.touchPinching &&
                this.gestureScale === undefined && !this.canPanScore();
        }
        swipeTouchStart(event) {
            if (!this.canSwipeScore() || event.touches.length !== 1 ||
                event.target.closest('input, textarea, select, button, a, [contenteditable], [data-mark-id]')) return;
            const touch = event.touches[0];
            this.touchSwipe = {id: touch.identifier, x: touch.clientX, y: touch.clientY, time: event.timeStamp, page: this.page};
        }
        swipeTouchMove(event) {
            const swipe = this.touchSwipe;
            if (!swipe) return;
            if (!this.canSwipeScore() || event.touches.length !== 1) { this.touchSwipe = null; return; }
            const touch = Array.from(event.touches).find(touch => touch.identifier === swipe.id);
            if (!touch) { this.touchSwipe = null; return; }
            const x = Math.abs(touch.clientX - swipe.x), y = Math.abs(touch.clientY - swipe.y);
            // Let vertical reading scrolls remain native, even if the finger later veers sideways.
            if (y > 12 && y >= x) this.touchSwipe = null;
            else if (x > 12 && x > y * 1.5) event.preventDefault();
        }
        swipeTouchEnd(event) {
            const swipe = this.touchSwipe;
            this.touchSwipe = null;
            if (!swipe || event.type === 'touchcancel' || event.touches.length || !this.canSwipeScore() ||
                this.page !== swipe.page || event.timeStamp - swipe.time > 800) return;
            const touch = Array.from(event.changedTouches).find(touch => touch.identifier === swipe.id);
            if (!touch) return;
            const x = touch.clientX - swipe.x, y = touch.clientY - swipe.y;
            if (Math.abs(x) < 50 || Math.abs(x) <= Math.abs(y) * 1.5) return;
            const button = this.find(x < 0 ? '[data-next]' : '[data-prev]');
            if (button.disabled) return;
            event.preventDefault();
            button.click();
        }
        swipeWheel(event) {
            const unit = event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? this.scroller.clientWidth : 1);
            const x = event.deltaX * unit, y = event.deltaY * unit;
            let swipe = this.wheelSwipe;
            // Momentum can keep emitting tiny deltas between separate physical swipes.
            // Recognize renewed movement or a deliberate reversal without requiring pointer movement.
            const fresh = swipe && swipe.turned && !this.rendering && event.timeStamp - swipe.turnedAt >= 180 &&
                Math.abs(x) >= 12 && (swipe.settled || Math.sign(x) !== swipe.direction);
            if (swipe && (fresh || event.timeStamp - swipe.time > 250)) swipe = this.wheelSwipe = null;
            // Keep consuming the momentum of a completed turn while its page renders.
            if (event.shiftKey || event.metaKey || this.tool !== 'read' || this.printing || this.canPanScore() ||
                (!this.canSwipeScore() && !(swipe && swipe.turned && this.rendering)) ||
                event.target.closest('input, textarea, select, button, a, [contenteditable], [data-mark-id]')) {
                this.wheelSwipe = null;
                return false;
            }
            if (!swipe) swipe = this.wheelSwipe = {x: 0, y: 0, page: this.page, axis: null, turned: false};
            swipe.time = event.timeStamp;
            if (swipe.turned && Math.hypot(x, y) < 4) swipe.settled = true;
            swipe.x += x; swipe.y += Math.abs(y);
            if (!swipe.axis && Math.max(Math.abs(swipe.x), swipe.y) > 12) {
                swipe.axis = Math.abs(swipe.x) > swipe.y * 1.5 ? 'x' : 'y';
            }
            if (swipe.axis === 'y' || Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 1.5 ||
                Math.abs(swipe.x) <= swipe.y * 1.5) return false;
            // Cancel horizontal browser navigation from the first horizontal wheel event.
            event.preventDefault();
            if (swipe.turned || this.page !== swipe.page || Math.abs(swipe.x) < 50) return true;
            swipe.turned = true; swipe.turnedAt = event.timeStamp; swipe.direction = Math.sign(swipe.x);
            const button = this.find(swipe.x > 0 ? '[data-next]' : '[data-prev]');
            if (!button.disabled) button.click();
            return true;
        }
        panWheel(event) {
            if (!this.canPanScore() || event.shiftKey) return;
            event.preventDefault(); this.stopPan();
            const unit = event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? this.scroller.clientHeight : 1);
            this.panScore(event.deltaX * unit, event.deltaY * unit);
        }
        panTouchStart(event) {
            this.stopPan();
            if (!this.canPanScore() || this.tool !== 'read' || this.touchPinching || event.touches.length !== 1 ||
                event.target.closest('input, textarea, [contenteditable], [data-mark-id]')) return;
            const touch = event.touches[0];
            this.touchPan = {id: touch.identifier, x: touch.clientX, y: touch.clientY, time: event.timeStamp, vx: 0, vy: 0};
            event.preventDefault();
        }
        panTouchMove(event) {
            const pan = this.touchPan;
            if (!pan || event.touches.length !== 1) return;
            const touch = Array.from(event.touches).find(touch => touch.identifier === pan.id);
            if (!touch) return;
            event.preventDefault();
            const x = pan.x - touch.clientX, y = pan.y - touch.clientY;
            const elapsed = Math.max(1, event.timeStamp - pan.time);
            pan.vx = Math.max(-3, Math.min(3, x / elapsed)); pan.vy = Math.max(-3, Math.min(3, y / elapsed));
            this.panScore(x, y);
            pan.x = touch.clientX; pan.y = touch.clientY; pan.time = event.timeStamp;
        }
        panTouchEnd(event) {
            const pan = this.touchPan;
            if (!pan) return;
            event.preventDefault(); this.touchPan = null;
            if (event.type === 'touchcancel' || event.timeStamp - pan.time > 80) return;
            let previous;
            const glide = time => {
                const elapsed = previous === undefined ? 16 : Math.min(32, time - previous);
                previous = time;
                const moved = this.panScore(pan.vx * elapsed, pan.vy * elapsed);
                const decay = Math.pow(0.92, elapsed / 16);
                pan.vx *= decay; pan.vy *= decay;
                if (moved && Math.hypot(pan.vx, pan.vy) > 0.02) this.panFrame = root.requestAnimationFrame(glide);
                else this.panFrame = null;
            };
            if (Math.hypot(pan.vx, pan.vy) > 0.02) this.panFrame = root.requestAnimationFrame(glide);
        }
        pinchWheel(event) {
            if (!event.ctrlKey) { if (!this.swipeWheel(event)) this.panWheel(event); return; }
            this.wheelSwipe = null;
            event.preventDefault();
            if (this.touchPinching || this.gestureScale !== undefined) return;
            const now = Date.now();
            if (!this.pinchWheelTime || now - this.pinchWheelTime > 200) {
                this.pinchAmount = 0; this.cancelPinchMarking();
            }
            this.pinchWheelTime = now;
            const unit = event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? this.scroller.clientHeight : 1);
            this.pinchZoom(-event.deltaY * unit * 0.01);
        }
        pinchTouchStart(event) {
            if (event.touches.length === 1) { this.panTouchStart(event); this.swipeTouchStart(event); return; }
            this.touchSwipe = null;
            if (event.touches.length !== 2 || !Array.from(event.touches).every(touch => this.scroller.contains(touch.target))) return;
            event.preventDefault();
            this.touchPinching = true; this.gestureScale = undefined; this.pinchAmount = 0; this.pinchWheelTime = 0;
            this.touchPinch = Array.from(event.touches).map(touch => touch.identifier);
            this.touchDistance = this.pinchDistance(event.touches);
            this.touchCenter = this.pinchCenter(event.touches);
            this.cancelPinchMarking();
        }
        pinchCenter(touches) {
            const pair = this.touchPinch.map(id => Array.from(touches).find(touch => touch.identifier === id));
            if (pair.some(touch => !touch)) return null;
            return {x: (pair[0].clientX + pair[1].clientX) / 2, y: (pair[0].clientY + pair[1].clientY) / 2};
        }
        pinchDistance(touches) {
            const pair = this.touchPinch.map(id => Array.from(touches).find(touch => touch.identifier === id));
            if (pair.some(touch => !touch)) return 0;
            return Math.hypot(pair[0].clientX - pair[1].clientX, pair[0].clientY - pair[1].clientY);
        }
        pinchTouchMove(event) {
            if (!this.touchPinching) { this.panTouchMove(event); this.swipeTouchMove(event); return; }
            event.preventDefault();
            if (!this.touchPinch || event.touches.length !== 2) return;
            const distance = this.pinchDistance(event.touches);
            const center = this.pinchCenter(event.touches);
            if (center && this.touchCenter && this.canPanScore()) this.panScore(this.touchCenter.x - center.x, this.touchCenter.y - center.y);
            if (distance > 0 && this.touchDistance > 0) this.pinchZoom(Math.log(distance / this.touchDistance));
            this.touchDistance = distance; this.touchCenter = center;
        }
        pinchTouchEnd(event) {
            if (!this.touchPinching) { this.panTouchEnd(event); this.swipeTouchEnd(event); return; }
            event.preventDefault();
            if (event.touches.length < 2) this.touchPinch = null;
            // A remaining finger must not resume drawing or scrolling midway through a pinch.
            if (!event.touches.length) { this.touchPinching = false; this.pinchAmount = 0; }
        }
        pinchGesture(event) {
            event.preventDefault();
            if (event.type === 'gestureend') { this.gestureScale = undefined; return; }
            if (this.touchPinching) return; // iOS also emits touch events for this gesture.
            if (event.type === 'gesturestart') {
                this.gestureScale = event.scale || 1; this.pinchAmount = 0; this.cancelPinchMarking();
            } else if (this.gestureScale !== undefined && event.scale > 0) {
                this.pinchZoom(Math.log(event.scale / this.gestureScale));
                this.gestureScale = event.scale;
            }
        }
        bindPinchZoom() {
            this.scroller.style.touchAction = 'pan-y';
            this.scroller.addEventListener('wheel', event => this.pinchWheel(event), {passive: false});
            const options = {passive: false, capture: true};
            this.scroller.addEventListener('touchstart', event => this.pinchTouchStart(event), options);
            this.scroller.addEventListener('touchmove', event => this.pinchTouchMove(event), options);
            ['touchend', 'touchcancel'].forEach(type => this.scroller.addEventListener(type, event => this.pinchTouchEnd(event), options));
            ['gesturestart', 'gesturechange', 'gestureend'].forEach(type => this.scroller.addEventListener(type, event => this.pinchGesture(event), options));
        }
        isReadingScore(target) {
            return this.tool === 'read' && (target === this.root || this.scroller.contains(target)) &&
                !target.closest('input, textarea, select, button, a, [contenteditable], [data-mark-id]');
        }
        trackFullscreenTap(event) {
            // Pointerdown precedes touchstart and may deselect a tool in the score margin.
            if (event.type === 'touchstart' && this.fullscreenTap && this.fullscreenTap.pointerType === 'touch') return;
            const point = event.touches ? event.touches[0] || event.changedTouches[0] : event;
            if (event.type === 'touchstart' || event.type === 'pointerdown') {
                this.fullscreenTap = {x: point.clientX, y: point.clientY, time: event.timeStamp,
                    pointerType: event.pointerType, score: this.isReadingScore(event.target)};
                return;
            }
            const tap = this.fullscreenTap;
            if (!tap) return;
            if (!point || Math.hypot(point.clientX - tap.x, point.clientY - tap.y) > 10 || event.timeStamp - tap.time > 350) {
                this.fullscreenTap = null;
                return;
            }
            if (event.type === 'touchmove' || event.type === 'pointermove') return;
            this.fullscreenTap = null;
            if (tap.score && this.isReadingScore(event.target)) {
                this.stopPan();
                this.root.dispatchEvent(new Event('score:tap'));
            }
            return tap;
        }
        preventFullscreenPageZoom(event) {
            if (!this.root.classList.contains('is-fullscreen')) return;
            if (event.type === 'wheel') {
                if (event.ctrlKey) event.preventDefault();
                return;
            }
            if (event.type === 'dblclick' || event.type.indexOf('gesture') === 0) {
                event.preventDefault(); this.fullscreenTap = null; this.lastFullscreenTap = null;
                return;
            }
            // Finish touch taps only on touchend, alongside the existing double-tap zoom guard.
            if (event.type.startsWith('pointer')) {
                if (event.pointerType === 'touch' && event.type !== 'pointerdown') return;
                if (event.type === 'pointercancel' || !event.isPrimary || (event.type === 'pointerdown' && event.button !== 0)) {
                    this.fullscreenTap = null;
                    return;
                }
                this.trackFullscreenTap(event);
                return;
            }
            if (event.type === 'touchcancel' || event.touches.length > 1) {
                this.fullscreenTap = null; this.lastFullscreenTap = null;
                if (event.touches.length > 1) event.preventDefault();
                return;
            }
            const tap = this.trackFullscreenTap(event);
            if (event.type === 'touchend') {
                const previous = this.lastFullscreenTap;
                // Native inputs retain their focus/picker behavior; pointer-based score actions already ran.
                if (!tap || event.touches.length ||
                    event.target.closest('input, textarea, select, label')) { this.lastFullscreenTap = null; return; }
                if (previous && event.timeStamp - previous.time < 350 && Math.hypot(tap.x - previous.x, tap.y - previous.y) < 24) {
                    const wasPrevented = event.defaultPrevented;
                    event.preventDefault();
                    // Canceling touchend suppresses its native click: preserve the second button/link activation.
                    const control = event.target.closest('button, a');
                    if (!wasPrevented && control && !control.disabled) control.click();
                }
                this.lastFullscreenTap = {x: tap.x, y: tap.y, time: event.timeStamp};
            }
        }
        keydown(event) {
            if (event.key === 'Escape' && this.root.classList.contains('is-fullscreen')) this.toggleFullscreen();
            if (event.defaultPrevented || event.isComposing || event.altKey ||
                !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
            // Keep native text history, and ignore inactive score tabs or unfinished gestures.
            if (event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]') ||
                !this.root.getClientRects().length || this.printing || this.stroke || this.textDrag) return;
            const button = this.find(event.shiftKey ? '[data-redo]' : '[data-undo]');
            if (button.disabled) return;
            event.preventDefault();
            button.click();
        }
        bind() {
            this.bindPinchZoom();
            ['wheel', 'gesturestart', 'gesturechange', 'gestureend', 'touchstart', 'touchmove', 'touchend', 'touchcancel',
                'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'dblclick'].forEach(type => {
                document.addEventListener(type, event => this.preventFullscreenPageZoom(event), {passive: false, capture: true});
            });
            const color = this.find('[data-color]');
            const updateColor = () => this.updatePaletteColor();
            color.addEventListener('input', updateColor);
            color.addEventListener('change', updateColor);
            this.updatePaletteColor();
            this.all('[data-color-option]').forEach(el => el.addEventListener('click', () => {
                this.selectColor(el.getAttribute('data-color-option'));
                root.bootstrap.Dropdown.getOrCreateInstance(this.find('#score-color-picker')).hide();
            }));
            this.all('button[data-tool]:not([data-bs-toggle="modal"])').forEach(el => el.addEventListener('click', () => this.selectTool(el.getAttribute('data-tool'))));
            this.all('[data-width-option]').forEach(el => el.addEventListener('click', () => this.selectWidth(el.getAttribute('data-width-option'))));
            this.all('.score-color-control, .score-width-control').forEach(control => control.addEventListener('keydown', event => {
                if (event.key !== 'Escape' || !control.querySelector('.dropdown-menu').classList.contains('show')) return;
                event.stopPropagation();
                const button = control.querySelector('[data-bs-toggle="dropdown"]');
                root.bootstrap.Dropdown.getOrCreateInstance(button).hide();
                button.focus();
            }));
            // Inspect the original target before editing replaces an SVG mark in the DOM.
            document.addEventListener('pointerdown', event => {
                this.stopPan();
                if (this.tool === 'read' || this.sheet.contains(event.target)) return;
                const button = event.target.closest('button[data-tool]');
                if (button && this.root.contains(button)) return;
                const palette = event.target.closest('.score-color-control');
                if (palette && this.root.contains(palette)) return;
                const thickness = event.target.closest('.score-width-control');
                if (thickness && this.root.contains(thickness)) return;
                // Turning the score page keeps the current annotation tool active.
                const pageButton = event.target.closest('button[data-prev], button[data-next]');
                if (pageButton && this.root.contains(pageButton)) return;
                this.selectTool('read');
            }, true);
            this.all('[data-undo]:not([data-bs-toggle="modal"])').forEach(el => el.addEventListener('click', () => { this.finishText(); this.store.undo(); }));
            this.all('[data-redo]:not([data-bs-toggle="modal"])').forEach(el => el.addEventListener('click', () => { this.finishText(); this.store.redo(); }));
            this.all('[data-clear-all]:not([data-bs-toggle="modal"])').forEach(el => el.addEventListener('click', () => this.clearAll()));
            this.find('[data-fullscreen]').addEventListener('click', () => this.toggleFullscreen());
            this.find('[data-print]').addEventListener('click', () => this.printScore());
            this.all('[data-bs-toggle="modal"]').forEach(button => button.addEventListener('click', () => {
                // The full-screen score sits above Bootstrap dialogs.
                if (this.root.classList.contains('is-fullscreen')) this.toggleFullscreen();
            }));
            document.addEventListener('keydown', event => this.keydown(event));
            this.find('[data-prev]').addEventListener('click', () => this.render(this.page - 1).catch(() => this.renderError()));
            this.find('[data-next]').addEventListener('click', () => this.render(this.page + 1).catch(() => this.renderError()));
            this.all('[data-zoom]').forEach(el => el.addEventListener('click', () => {
                this.adjustZoom(Number(el.getAttribute('data-zoom')));
            }));
            this.find('[data-retry-load]').addEventListener('click', () => { this.find('[data-retry-load]').hidden = true; if (this.ready) this.render(this.page).catch(() => this.renderError()); else this.start(); });
            this.find('[data-retry-save]').addEventListener('click', () => this.store.flush());
            this.find('[data-reload-score]').addEventListener('click', () => {
                if (root.confirm('Reload the saved score? Your unsaved markings in this tab will be replaced.')) {
                    this.discarding = true; root.location.reload();
                }
            });
            this.svg.addEventListener('pointerdown', event => this.down(event));
            this.svg.addEventListener('pointermove', event => this.move(event));
            this.svg.addEventListener('pointerup', event => {
                if (event.pointerId !== this.pointerId) return;
                if (this.textDrag) this.finishTextDrag(); else this.finishStroke();
            });
            this.svg.addEventListener('pointercancel', () => {
                this.stroke = null; this.textDrag = null; this.pointerId = null;
                this.svg.removeAttribute('data-dragging-text'); this.paint();
            });
            this.svg.addEventListener('lostpointercapture', () => {
                if (this.textDrag) this.finishTextDrag(); else this.finishStroke();
            });
            // Safari can still scroll the page during a stroke despite touch-action on SVG.
            this.sheet.addEventListener('touchmove', event => this.preventTouchScroll(event), {passive: false});
            root.addEventListener('beforeunload', event => {
                this.finishTextDrag(); this.finishStroke(); this.finishText();
                if (this.store.dirty && !this.discarding) { this.store.flush(); event.preventDefault(); event.returnValue = ''; }
            });
            root.addEventListener('online', () => { if (this.ready && this.store.state === 'error') this.store.flush(); });
            root.addEventListener('resize', () => {
                clearTimeout(this.resizeTimer);
                this.resizeTimer = setTimeout(() => { if (this.pdf && !this.rendering) this.render(this.page).catch(() => this.renderError()); }, 200);
            });
        }
        renderError() { this.message('This page could not be displayed. Retry loading the score.', true); this.find('[data-retry-load]').hidden = false; }
        showPageTop() {
            const {top, height} = this.sheet.getBoundingClientRect();
            if (!height) return; // The score tab may have closed while the page rendered.
            const fullscreen = this.root.classList.contains('is-fullscreen');
            const visibleTop = fullscreen ? Math.max(0, this.find('.score-toolbar').getBoundingClientRect().bottom) : 0;
            const visibleBottom = Math.min(root.innerHeight, this.find('.score-footer').getBoundingClientRect().top);
            if (top >= visibleTop && top < visibleBottom) return;
            if (fullscreen) this.root.scrollTop = 0;
            else this.root.scrollIntoView({block: 'start', inline: 'nearest', behavior: 'instant'});
        }
        async render(number) {
            if (!this.pdf || number < 1 || number > this.pdf.numPages) return;
            if (this.rendering) { this.queuedPage = number; return; }
            const pageChanged = number !== this.page;
            if (pageChanged) this.stopPan();
            this.finishTextDrag(); this.finishStroke();
            if (pageChanged) this.finishText();
            this.rendering = true; this.controls();
            const id = ++this.renderId;
            let canvas;
            try {
                const page = await this.pdf.getPage(number);
                const original = page.getViewport({scale: 1});
                const width = Math.max(240, (this.scroller.clientWidth || 680) - 24) * this.zoom;
                const ratio = original.height / original.width;
                // Cap canvas pixels for mobile Safari; the vector ink stays sharp at every zoom.
                const density = Math.min(root.devicePixelRatio || 1, 2, Math.sqrt(7000000 / (width * width * ratio)));
                const viewport = page.getViewport({scale: width / original.width * density});
                canvas = document.createElement('canvas');
                canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
                await page.render({canvasContext: canvas.getContext('2d'), viewport}).promise;
                if (id !== this.renderId) return;
                this.canvas.width = canvas.width; this.canvas.height = canvas.height;
                this.canvas.getContext('2d').drawImage(canvas, 0, 0);
                this.sheet.style.width = width + 'px'; this.sheet.style.height = (width * ratio) + 'px';
                this.ratio = ratio; this.page = number;
                if (root.PianoActivity && this.analyticsPage !== number) {
                    root.PianoActivity.record('score_page', {value: String(number)});
                    this.analyticsPage = number;
                }
                this.svg.setAttribute('viewBox', '0 0 1000 ' + (1000 * ratio));
                this.find('[data-page-label]').textContent = number + ' / ' + this.pdf.numPages;
                this.find('[data-zoom-label]').textContent = Math.round(this.zoom * 100) + '%';
                this.paint(); this.positionText();
                if (pageChanged) {
                    this.showPageTop();
                    this.root.dispatchEvent(new Event('score:pagechange'));
                }
            } finally {
                // Safari retains canvas backing stores after detached elements
                // become unreachable; release the render buffer after copying.
                if (canvas) canvas.width = canvas.height = 0;
                this.rendering = false; this.controls();
                if (this.queuedPage) {
                    const next = this.queuedPage; this.queuedPage = null;
                    this.render(next).catch(() => this.renderError());
                }
            }
        }
        async printScore() {
            if (this.canExport === false || !this.ready || this.rendering || this.printing) return;
            this.finishTextDrag(); this.finishStroke(); this.finishText();
            this.printing = true; this.controls();
            try {
                await printPdf(this.pdf, this.store.marks.slice(), this.paintMarks.bind(this), this.message.bind(this), this.changed.bind(this));
            } finally {
                this.printing = false; this.controls();
            }
        }

        paint() {
            while (this.svg.firstChild) this.svg.removeChild(this.svg.firstChild);
            if (!this.ratio) return;
            this.paintMarks(this.svg, this.page, this.ratio,
                this.store.marks.map(mark => this.textDrag && mark.id === this.textDrag.mark.id ? this.textDrag.mark : mark)
                .concat(this.stroke ? [this.stroke] : [])
                .filter(mark => !this.textDraft || mark.id !== this.textDraft.mark.id));
        }
        paintMarks(svg, page, ratio, marks) {
            marks.filter(mark => mark.page === page).forEach(mark => {
                const el = document.createElementNS('http://www.w3.org/2000/svg', mark.type === 'text' ? 'text' : 'path');
                el.setAttribute('data-mark-id', mark.id);
                if (mark.type === 'text') {
                    el.setAttribute('x', mark.x * 1000); el.setAttribute('y', mark.y * 1000 * ratio);
                    el.setAttribute('font-size', mark.size * 1000); el.setAttribute('font-family', 'Arial, sans-serif');
                    el.setAttribute('font-weight', '600'); el.setAttribute('fill', mark.color);
                    el.textContent = mark.text;
                } else {
                    let points = mark.points;
                    if (points.length === 1) points = [points[0], {x: points[0].x + 0.00001, y: points[0].y}];
                    el.setAttribute('d', points.map((p, index) => (index ? 'L' : 'M') + (p.x * 1000) + ' ' + (p.y * 1000 * ratio)).join(' '));
                    el.setAttribute('fill', 'none'); el.setAttribute('stroke', mark.color);
                    el.setAttribute('stroke-width', mark.width * 1000);
                    el.setAttribute('stroke-linecap', 'round'); el.setAttribute('stroke-linejoin', 'round');
                    if (mark.type === 'highlight') el.setAttribute('stroke-opacity', '0.45');
                }
                svg.appendChild(el);
            });
        }
        down(event) {
            if (!this.ready || this.rendering || this.store.conflict || this.touchPinching || this.gestureScale !== undefined || this.pointerId !== null || event.button > 0 || event.isPrimary === false) return;
            if (this.tool === 'read') {
                const hit = event.target.closest('[data-mark-id]');
                const existing = hit && this.store.marks.find(mark => mark.id === hit.getAttribute('data-mark-id') && mark.type === 'text' && mark.page === this.page);
                if (!existing) return;
                event.preventDefault();
                this.textDrag = {original: existing, mark: Object.assign({}, existing), startX: event.clientX, startY: event.clientY, moved: false};
                this.pointerId = event.pointerId;
                this.svg.setAttribute('data-dragging-text', '');
                this.svg.setPointerCapture(event.pointerId);
                return;
            }
            event.preventDefault();
            this.finishText();
            if (this.tool === 'text') {
                const hit = event.target.closest('[data-mark-id]');
                const existing = hit && this.store.marks.find(mark => mark.id === hit.getAttribute('data-mark-id') && mark.type === 'text');
                if (existing) { this.beginText(existing); return; }
            }
            if (this.tool === 'erase') {
                const hit = event.target.closest('[data-mark-id]');
                if (hit) this.store.replace(this.store.marks.filter(mark => mark.id !== hit.getAttribute('data-mark-id')));
                return;
            }
            if (this.store.marks.length >= 1000) { this.message('This score has reached 1,000 markings. Erase a marking to add another.', true); return; }
            const p = roundPoint(point(event, this.svg.getBoundingClientRect()));
            const mark = {id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2), page: this.page, color: this.find('[data-color]').value};
            if (this.tool === 'text') {
                this.beginText(Object.assign(mark, {type: 'text', text: '', size: 0.02, x: p.x, y: p.y}));
            } else {
                const widthControl = this.find('[data-width]');
                const width = widthControl ? Number(widthControl.value) : 0.004;
                this.stroke = Object.assign(mark, {type: this.tool === 'highlight' ? 'highlight' : 'stroke', width: this.tool === 'highlight' ? 0.02 : width, points: [p]});
                this.pointerId = event.pointerId; this.svg.setPointerCapture(event.pointerId); this.paint();
            }
        }
        beginText(mark) {
            const input = document.createElement('input');
            input.type = 'text'; input.maxLength = 80;
            input.className = 'score-text-input'; input.value = mark.text;
            input.setAttribute('aria-label', 'Text on score');
            input.setAttribute('autocomplete', 'off');
            this.textDraft = {mark: Object.assign({}, mark), input, changed: false};
            input.addEventListener('input', () => { this.syncText(); this.positionText(); });
            input.addEventListener('blur', () => this.finishText());
            input.addEventListener('keydown', event => {
                if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); input.blur(); }
            });
            this.sheet.appendChild(input); this.paint(); this.positionText();
            // Focus synchronously inside the page click so touch devices open the keyboard.
            input.focus({preventScroll: true});
        }
        positionText() {
            if (!this.textDraft) return;
            const {mark, input} = this.textDraft;
            const width = this.sheet.clientWidth, height = this.sheet.clientHeight;
            const size = mark.size * width;
            const context = this.canvas.getContext('2d');
            context.font = '600 ' + size + 'px Arial';
            const metrics = context.measureText(input.value || ' ');
            const baseline = Number.isFinite(metrics.fontBoundingBoxAscent)
                ? (size * 1.2 - metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2 + metrics.fontBoundingBoxAscent
                : size * 0.9;
            Object.assign(input.style, {
                left: (mark.x * width) + 'px', top: (mark.y * height - baseline) + 'px',
                fontSize: size + 'px', color: mark.color,
                width: Math.max(size, metrics.width + size * 0.5) + 'px',
                maxWidth: Math.max(size, width * (1 - mark.x)) + 'px'
            });
        }
        syncText() {
            const draft = this.textDraft;
            if (!draft || this.store.conflict) return;
            const text = draft.input.value.trim();
            const previous = this.store.marks.find(mark => mark.id === draft.mark.id);
            if ((previous ? previous.text : '') === text) return;
            const mark = Object.assign({}, draft.mark, {text});
            const marks = this.store.marks.filter(item => item.id !== mark.id);
            if (text) marks.push(mark);
            if (new Blob([JSON.stringify(marks)]).size > 1900000) {
                draft.input.value = previous ? previous.text : '';
                this.message('This score has reached its marking capacity. Erase some markings before adding more.', true);
                return;
            }
            this.store.replace(marks, !draft.changed);
            draft.changed = true;
        }
        finishText() {
            if (!this.textDraft) return;
            this.syncText();
            const input = this.textDraft.input;
            this.textDraft = null;
            input.remove(); this.paint();
        }
        move(event) {
            if (this.textDrag && event.pointerId === this.pointerId) {
                event.preventDefault();
                const drag = this.textDrag;
                const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
                if (!drag.moved && Math.hypot(dx, dy) < 3) return;
                drag.moved = true;
                const bounds = this.svg.getBoundingClientRect();
                const position = roundPoint({x: clamp(drag.original.x + dx / bounds.width), y: clamp(drag.original.y + dy / bounds.height)});
                drag.mark.x = position.x; drag.mark.y = position.y;
                this.paint();
                return;
            }
            if (!this.stroke || event.pointerId !== this.pointerId) return;
            event.preventDefault();
            this.stroke.points.push(roundPoint(point(event, this.svg.getBoundingClientRect())));
            if (this.stroke.points.length >= 1500) this.stroke.points = this.stroke.points.filter((p, i) => i % 2 === 0 || i === 1499);
            this.paint();
        }
        finishStroke() {
            if (!this.stroke) return;
            const stroke = this.stroke; const pointerId = this.pointerId;
            this.stroke = null; this.pointerId = null;
            if (this.svg.hasPointerCapture(pointerId)) this.svg.releasePointerCapture(pointerId);
            this.addMark(stroke);
        }
        finishTextDrag() {
            if (!this.textDrag) return;
            const drag = this.textDrag, pointerId = this.pointerId;
            this.textDrag = null; this.pointerId = null;
            this.svg.removeAttribute('data-dragging-text');
            if (this.svg.hasPointerCapture(pointerId)) this.svg.releasePointerCapture(pointerId);
            if (!this.store.conflict && drag.moved && (drag.mark.x !== drag.original.x || drag.mark.y !== drag.original.y)) {
                this.store.replace(this.store.marks.map(mark => mark.id === drag.mark.id ? drag.mark : mark));
            } else this.paint();
        }
        addMark(mark) {
            const marks = this.store.marks.concat([mark]);
            // Leave room for the request envelope below the server's 2 MB limit.
            if (new Blob([JSON.stringify(marks)]).size > 1900000) {
                this.paint();
                this.message('This score has reached its marking capacity. Erase some markings before adding more.', true);
                return;
            }
            this.store.replace(marks);
        }
    }
    root.ScoreEditor = {Markings, Editor, point, roundPoint, printOriginal};
})(window);
