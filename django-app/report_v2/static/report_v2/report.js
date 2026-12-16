/* report_v2 controls, stale-safe updates, and snapshot exports. */
import { createPageState, beginRequest, applyWidgetResult, resetWidget as resetWidgetState } from './page_state.mjs';
import './widgets/boot.mjs';

(() => {
    'use strict';

    // -- report page -------------------------------------------------------------------------
    function initializeReport(root, transport) {

    const baseDefaults = (extra) => Object.assign(
        { date: null, filters: {}, comparison: null, page: 1 }, extra || {});

    const CSRFToken = () => {
        // House idiom: hidden input when non-empty, otherwise the csrftoken= cookie.
        const holder = document.querySelector('[data-role="csrf"] [name="csrfmiddlewaretoken"]');
        if (holder && holder.value) { return holder.value; }
        const parts = String(document.cookie || '').split(';');
        for (let i = 0; i < parts.length; i += 1) {
            const pair = parts[i].trim();
            if (pair.indexOf('csrftoken=') === 0) {
                return window.decodeURIComponent(pair.substring('csrftoken='.length));
            }
        }
        return '';
    };

    const DEFAULT_EMPTY = 'No matching records in this window -- the dates or filters may exclude every record. Adjust the controls or reset them.';

    // Scope frames to this report or preview so their controls stay independent.
    const frames = Array.from(root.querySelectorAll('.widget-frame:not([data-decoration])'), (node) => {
        const placeholder = node.querySelector('[data-role="empty-message"]');
        return {
            id: node.dataset.widgetId,
            type: node.dataset.type,
            el: node,
            form: node.querySelector('[data-role="controls"]'),
            body: node.querySelector('[data-widget-body]'),
            summary: node.querySelector('.widget-summary'),
            pager: node.querySelector('.widget-pagination'),
            controls: node.querySelectorAll('.widget-controls input, .widget-controls select, .widget-controls button'),
            defaults: node.dataset.defaultComparison === undefined ? {} : { comparison: node.dataset.defaultComparison },
            serverRendered: true,
            liveNode: null,
            emptyMessage: placeholder ? placeholder.textContent.trim() || DEFAULT_EMPTY : DEFAULT_EMPTY
        };
    });
    const state = createPageState(frames);
    const seqByWidget = new Map();
    const inflightByWidget = new Map();
    const requestQueue = [];
    let activeRequests = 0;
    function drainRequests() {
        while (activeRequests < 3 && requestQueue.length) {
            const run = requestQueue.shift();
            activeRequests += 1;
            Promise.resolve(run()).finally(() => { activeRequests -= 1; drainRequests(); });
        }
    }
    function loadingStatus(frame, text) {
        if (!frame.loadingNote) {
            frame.loadingNote = el('p', 'widget-loading-status');
            frame.loadingNote.setAttribute('role', 'status');
            frame.el.append(frame.loadingNote);
        }
        frame.loadingNote.textContent = text;
        frame.el.setAttribute('aria-busy', text ? 'true' : 'false');
    }

    const el = (tag, className) => {
        const node = document.createElement(tag);
        if (className) { node.className= className; }
        return node;
    };
    const displayDates = (value) => String(value).replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3/$2/$1');
    // Lock-step with views._summary_text: the same numbers, the same shape.
    function summaryText(payload) {
        if (payload && payload.error) { return String(payload.error); }
        const counts = (payload && payload.counts) || {};
        if (!counts.matching) { return DEFAULT_EMPTY; }
        let text = 'matching ' + counts.matching + ' of ' + counts.incoming +
            ' · ' + counts['eligible'] + ' eligible for measurement';
        const coverage = ((payload.dates || {}).coverage_note);
        if (coverage) { text += ' (' + displayDates(coverage) + ')'; }
        return text;
    }

    // Widget modules are loaded before report initialization.
    const widgetRegistry = () => {
        const host = window.__rv2widgets;
        const reg = host && host.registry;
        return reg && typeof reg.render === 'function' && typeof reg.disposeInstance === 'function' ? reg : null;
    };

    function renderFrame(frame, payload) {
        frame.el.querySelectorAll('[data-csv-download]').forEach((link) => {
            const dates = payload.dates || {};
            link.hidden = !dates.window_start || !dates.window_end;
            if (link.hidden) { return; }
            const url = new URL(link.href, window.location.href);
            url.searchParams.set('date_from', dates.window_start);
            url.searchParams.set('date_to', dates.window_end);
            url.searchParams.delete('site');
            const site = (state.widgets[frame.id].overrides.filters || {}).site;
            if (site) { (Array.isArray(site) ? site : [site]).forEach((value) => url.searchParams.append('site', value)); }
            link.href = url.toString();
        });
        const body = frame.body;
        if (!body) { return; }
        const isChild = (node) => Array.prototype.indexOf.call(body.children, node) >= 0;
        if (frame.serverRendered) {
            // The first fresh render replaces the server-rendered initial content wholesale, so a
            // stale server message can never survive underneath the client-side result.
            Array.prototype.slice.call(body.children, 0).forEach((node) => { body.removeChild(node); });
            frame.serverRendered = false;
        }
        if (frame.liveNode && isChild(frame.liveNode)) { body.removeChild(frame.liveNode); }
        frame.liveNode = null;
        const live = el('div', 'widget-live');
        live.setAttribute('data-live-region', '');
        // Dispose the previous instance before mounting the new result.
        const reg = widgetRegistry();
        const kind = frame.type;
        let usedRegistry = false;
        if (reg) {
            try {
                if (frame.regInstance && !frame.regDisposed) {
                    reg.disposeInstance(frame.regInstance);
                }
                frame.regDisposed = true;
                // The shipped renderers own (and re-class) their container element (line/bar set
                // widget-chart classes on it), so they receive a dedicated mount child; the live
                // wrapper itself keeps its widget-live class + data-live-region marker intact.
                const mount = el('div', 'widget-mount');
                live.append(mount);
                const regInstance = reg.render(kind, mount, payload, { primaryOnly: kind === 'value', measurement: frame.el.dataset.measurement, hideCaption: true });
                frame.regInstance = regInstance || null;
                frame.regDisposed = false;
                usedRegistry = true;
            } catch (regError) {
                usedRegistry = false;
            }
        }
        if (!usedRegistry) {
            while (live.firstChild) { live.removeChild(live.firstChild); }
            const note = el('p', 'widget-error');
            note.textContent = payload && payload.error ? String(payload.error)
                : 'The card could not be displayed. Reload the page or use Apply to retry.';
            live.append(note);
        }
        body.append(live);
        frame.liveNode = live;
        renderGroups(frame, payload, false);
        if (frame.pager) {
            const page = payload && payload.pagination;
            frame.pager.hidden = !page || (!page.truncated && page.page <= 1);
            if (page) {
                frame.pager.querySelector('[data-action="previous-page"]').disabled = page.page <= 1;
                frame.pager.querySelector('[data-action="next-page"]').disabled = !page.truncated;
                const start = (page.page - 1) * page.page_size + 1;
                frame.pager.querySelector('[data-page-info]').textContent = page.returned
                    ? 'Rows ' + start + '–' + (start + page.returned - 1) : 'No rows on this page';
                state.widgets[frame.id].overrides.page = page.page;
            }
        }
        body.scrollTop = 0;
        const reference = frame.el.querySelector('[data-reference]');
        if (reference) { reference.textContent = frame.type === 'value' && !payload.llm_ground_truth ? '' : (payload.caption || ''); }
        const summary = frame.summary;
        if (summary) { summary.textContent = summaryText(payload); summary.hidden = frame.type === 'value'; }
    }

    function updateGroupCount(frame) {
        const count = frame.el.querySelector('[data-group-count]');
        if (!count) { return; }
        const boxes = Array.from(frame.el.querySelectorAll('[data-group-value]'));
        count.textContent = '(' + boxes.filter((box) => box.checked).length + ' of ' + boxes.length + ')';
    }

    function renderGroups(frame, payload, reset) {
        const picker = frame.el.querySelector('[data-group-picker]');
        const select = frame.el.querySelector('[data-comparison]');
        const holder = frame.el.querySelector('[data-group-options]');
        if (!picker || !select || !holder) { return; }
        if (select.disabled) { picker.hidden = true; return; }
        if (payload && payload.group_options) { frame.groupOptions = payload.group_options; }
        const field = select.value;
        picker.hidden = !field;
        const menu = frame.el.querySelector('[data-group-menu]');
        if (!field && menu && menu.matches(':popover-open')) { menu.hidePopover(); }
        if (!field) { frame.groupField = ''; return; }
        const existing = Array.from(frame.el.querySelectorAll('[data-group-value]'));
        const chosen = !reset && frame.groupField === field
            ? new Set(existing.filter((box) => box.checked).map((box) => box.value)) : null;
        while (holder.firstChild) { holder.removeChild(holder.firstChild); }
        const legend = el('legend', 'widget-a11y');
        legend.textContent = 'Included groups';
        holder.append(legend);
        for (const value of (frame.groupOptions || {})[field] || []) {
            const label = el('label');
            const box = el('input');
            box.type = 'checkbox';
            box.value = String(value);
            box.setAttribute('data-group-value', '');
            box.checked = chosen === null || chosen.has(box.value);
            box.addEventListener('change', () => updateGroupCount(frame));
            label.append(box, document.createTextNode(String(value)));
            holder.append(label);
        }
        frame.groupField = field;
        updateGroupCount(frame);
    }

    function renderInitialFrames() {
        const deferred = [];
        frames.forEach((frame) => {
            const initial = frame.el.querySelector('[data-initial-payload]');
            if (!initial) { return; }
            try {
                const payload = JSON.parse(initial.textContent);
                if (payload.loading) { deferred.push(frame); return; }
                state.widgets[frame.id].lastResult = payload;
                renderFrame(frame, payload);
            } catch (error) { /* Keep the server-rendered content if hydration fails. */ }
        });
        const visible = (frame) => {
            const rect = frame.el.getBoundingClientRect();
            return rect.bottom > 0 && rect.top < window.innerHeight;
        };
        deferred.sort((a, b) => Number(visible(b)) - Number(visible(a)));
        deferred.forEach((frame) => fetchFrame(frame, state.widgets[frame.id].overrides));
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', renderInitialFrames, { once: true });
    } else {
        renderInitialFrames();
    }

    function dateExpression(value) {
        const text = value.trim().toUpperCase();
        const date = text.match(/^(\d{1,2})([-/])(\d{1,2})\2(\d{2}|\d{4})$/);
        return date ? (date[4].length === 2 ? '20' + date[4] : date[4]) + '-' + date[3].padStart(2, '0') + '-' + date[1].padStart(2, '0') : text;
    }

    function collectOverrides(frame) {
        const overrides = baseDefaults();
        const timeGrouping = frame.el.querySelector('[data-time-grouping]');
        if (timeGrouping) { overrides.time_grouping = timeGrouping.value; }
        const start = frame.el.querySelector('[data-date="start"]');
        const end = frame.el.querySelector('[data-date="end"]');
        if (start && end) {
            overrides.date = {
                start: dateExpression(start.value.trim() || start.defaultValue),
                end: dateExpression(end.value.trim() || end.defaultValue)
            };
        }
        frame.el.querySelectorAll('[data-filter]').forEach((input) => {
            const value = input.value === null || input.value === undefined ? '' : String(input.value).trim();
            if (value !== '') { overrides.filters[input.dataset.filter] = value; }
        });
        const comparison = frame.el.querySelector('[data-comparison]');
        if (comparison && comparison.disabled) { overrides.comparison = ""; }
        if (comparison && !comparison.disabled) {
            overrides.comparison = comparison.value;
            if (comparison.value && frame.el.querySelector('[data-group-options]')) {
                overrides.filters[comparison.value] = Array.from(frame.el.querySelectorAll('[data-group-value]'))
                    .filter((box) => box.checked).map((box) => box.value);
            }
        }
        overrides.page = 1;
        return overrides;
    }

    function showStale(frame, errorText) {
        if (frame.summary) {
            frame.summary.hidden = false;
            const settings = frame.el.querySelector(".widget-settings");
            if (settings) { settings.open = true; }
            frame.summary.textContent = String(errorText || 'The report version has changed.')
                + ' Reload the page for the newest published version.';
        }
        (frame.controls || []).forEach((node) => { node.disabled = true; });
    }

    function handleResult(frame, widgetId, seq, result) {
        const widget = state.widgets[widgetId];
        if (!widget || widget.pendingSeq !== seq) { return; }          // stale: never touch a newer selection
        applyWidgetResult(state, widgetId, result, seq);
        if (widget.lastAppliedSeq !== seq) { return; }                  // the reducer dropped it as stale
        inflightByWidget.delete(widgetId);
        loadingStatus(frame, "");
        const payload = (result && result.payload) || {};
        const status = payload.status;
        const failed = !result.ok || status === 'error' || status === 'rejected' || status === 'stale';
        if (failed) {
            if (!frame.liveNode) { renderFrame(frame, { error: payload.error || 'Unable to load this card. Use Apply to retry.' }); }
            if (status === 'stale') { showStale(frame, payload.error); return; }
            if (frame.summary) {
                frame.summary.hidden = false;
                const settings = frame.el.querySelector(".widget-settings");
                if (settings) { settings.open = true; }
                frame.summary.textContent = String(payload.error || 'The update failed.');
            }
            return;
        }
        renderFrame(frame, payload);
    }

    function fetchFrame(frame, overrides) {
        const widgetId = frame.id;
        const seq = (seqByWidget.get(widgetId) || 0) + 1;
        seqByWidget.set(widgetId, seq);
        beginRequest(state, widgetId, seq);
        const previous = inflightByWidget.get(widgetId);
        if (previous) { previous.abort(); }
        const controller = new AbortController ();
        inflightByWidget.set(widgetId, controller);
        const body = { context: frame.el.dataset.contextToken, request_seq: seq };
        if (overrides.date) { body.date = overrides.date; }
        if (Object.prototype.hasOwnProperty.call(overrides, 'time_grouping')) { body.time_grouping = overrides.time_grouping; }
        if (Object.keys(overrides.filters).length) { body.filters = overrides.filters; }
        if (overrides.comparison !== null) { body.comparison = overrides.comparison; }
        if (frame.type === 'table' && overrides.page > 1) { body.page = overrides.page; }
        loadingStatus(frame, frame.liveNode ? 'Updating...' : 'Loading...');
        requestQueue.push(() => {
            if (controller.signal.aborted) { return; }
            return (transport || window.fetch)(frame.el.dataset.dataUrl, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRFToken': CSRFToken() },
                body: JSON.stringify(body),
                signal: controller.signal
            })
                .then((response) => response.json()
                    .then((payload) => ({ ok: response.ok, status: response.status, payload }))
                    .catch(() => ({ ok: false, payload: { error: response.redirected
                        ? 'Your session has expired. Reload the page to sign in.'
                        : 'The card server returned an invalid response (HTTP ' + response.status + '). Use Apply to retry.' } })))
                .then((result) => {
                    try { handleResult(frame, widgetId, seq, result); }
                    catch (_) {
                        loadingStatus(frame, 'The card loaded, but could not be displayed. Reload the page.');
                    }
                })
                .catch((error) => {
                    if (error && error.name === 'AbortError') { return; }   // superseded by a newer request
                    handleResult(frame, widgetId, seq, {
                        ok: false,
                        payload: { error: 'Could not connect to the card server. Use Apply to retry.' }
                    });
                });
        });
        drainRequests();
    }

    frames.forEach((frame) => {
        const form = frame.form;
        for (const bound of ['start', 'end']) {
            const input = frame.el.querySelector('[data-date="' + bound + '"]');
            const picker = frame.el.querySelector('[data-date-picker="' + bound + '"]');
            if (!input || !picker) { continue; }
            const displayDate = () => {
                const value = dateExpression(input.value);
                if (/^\d{4}-\d{2}-\d{2}$/.test(value)) { input.value = value.split('-').reverse().join('/'); }
                else if (/^[DWMY](?:-\d+)?$/.test(value)) { input.value = value; }
            };
            displayDate();
            input.addEventListener('blur', displayDate);
            picker.addEventListener('click', () => {
                if (typeof picker.showPicker === 'function') {
                    try { picker.showPicker(); } catch (error) { /* Native control remains available. */ }
                }
            });
            picker.addEventListener('change', () => {
                if (picker.value) { input.value = picker.value.split('-').reverse().join('/'); }
            });
            input.addEventListener('input', () => {
                const value = dateExpression(input.value);
                picker.value = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
            });
        }
        if (form) {
            form.addEventListener('submit', (event) => {
                event.preventDefault();
                const widget = state.widgets[frame.id];
                widget.overrides = collectOverrides(frame);
                fetchFrame(frame, widget.overrides);
            });
            form.addEventListener('reset', () => {
                window.setTimeout(() => {                        // let the browser clear the controls first
                    const groupSelect = frame.el.querySelector('[data-comparison]');
                if (groupSelect) { groupSelect.value = frame.defaults.comparison || ''; }
                renderGroups(frame, null, true);
                resetWidgetState(state, frame.id);
                    fetchFrame(frame, state.widgets[frame.id].overrides);
                }, 0);
            });
        }
        const groupMenu = frame.el.querySelector('[data-group-menu]');
        if (groupMenu) {
            groupMenu.addEventListener('beforetoggle', (event) => {
                if (event.newState !== 'open') { return; }
                const trigger = frame.el.querySelector('[data-group-trigger]').getBoundingClientRect();
                groupMenu.style.left = Math.max(12, Math.min(trigger.left, window.innerWidth - 252)) + 'px';
                groupMenu.style.top = Math.max(12, Math.min(trigger.bottom + 4, window.innerHeight - 236)) + 'px';
            });
        }
        const groupSelect = frame.el.querySelector('[data-comparison]');
        if (groupSelect) { groupSelect.addEventListener('change', () => renderGroups(frame, null, true)); }
        for (const [action, checked] of [['select-groups', true], ['clear-groups', false]]) {
            const button = frame.el.querySelector('[data-action="' + action + '"]');
            if (button) {
                button.addEventListener('click', () => {
                    frame.el.querySelectorAll('[data-group-value]').forEach((box) => { box.checked = checked; });
                    updateGroupCount(frame);
                });
            }
        }
        if (frame.pager) {
            for (const [action, step] of [['previous-page', -1], ['next-page', 1]]) {
                frame.pager.querySelector('[data-action="' + action + '"]').addEventListener('click', () => {
                    if (frame.el.getAttribute('aria-busy') === 'true') { return; }
                    const widget = state.widgets[frame.id];
                    const page = widget.overrides.page || 1;
                    fetchFrame(frame, Object.assign({}, widget.overrides, { page: Math.max(1, page + step) }));
                });
            }
        }
    });

    // -- print / email exports (Tasks 17 + 18) ----------------------------------------------
    // Blocks the export while any widget update is pending, then freezes the *server-side*
    // evaluation of every widget under the current selections. The PDF button downloads
    // the frozen report; the email modal sends a legacy-style HTML email off the same snapshot.
    // The snapshot is export state only; nothing here writes it back into widget state.
    const printButton = document.querySelector('[data-action="print"]');
    const printStatus = document.querySelector('[data-role="print-status"]');
    const SNAPSHOT_URL = '/report/' + encodeURIComponent(root.dataset.slug || '') + '/snapshot/';
    const EMAIL_URL = '/report/' + encodeURIComponent(root.dataset.slug || '') + '/email/';
    const PRINT_SETTLE_MS = 15000;
    const PRINT_POLL_MS = 150;

    const updatesSettled = () => {
        if (inflightByWidget.size) { return false; }
        return frames.every((frame) => {
            const widget = state.widgets[frame.id];
            if (!widget) { return true; }
            // -1/-1 means never requested (server defaults are on screen); n/n means applied.
            return widget.pendingSeq <= widget.lastAppliedSeq;
        });
    };

    const snapshotEntries = () => frames.map((frame) => {
        const widget = state.widgets[frame.id] || { overrides: baseDefaults() };
        const overrides = widget.overrides || baseDefaults();
        const entry = { context: frame.el.dataset.contextToken };
        if (overrides.date) { entry.date = overrides.date; }
        if (Object.prototype.hasOwnProperty.call(overrides, 'time_grouping')) { entry.time_grouping = overrides.time_grouping; }
        if (overrides.filters && Object.keys(overrides.filters).length) { entry.filters = overrides.filters; }
        if (overrides.comparison !== null) { entry.comparison = overrides.comparison; }
        if (frame.type === 'table' && overrides.page > 1) { entry.page = overrides.page; }
        return entry;
    });

    const setPrintStatus = (text) => {
        if (printStatus) { printStatus.textContent = text || ''; }
    };

    // Shared freeze: resolves {print_url, token} once every widget update has settled.
    const postSnapshot = (onWait, onPrepare) => new Promise((resolve, reject) => {
        const started = Date.now();
        const attempt = (n) => {
            if (!updatesSettled()) {
                if (Date.now() - started > PRINT_SETTLE_MS) {
                    reject(new Error('Widget updates are still pending; the export was not created. ' +
                        'Try again once they finish.'));
                    return;
                }
                if (onWait) { onWait(); }
                window.setTimeout(() => { attempt(n); }, PRINT_POLL_MS);
                return;
            }
            if (onPrepare) { onPrepare(); }
            window.fetch(SNAPSHOT_URL, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRFToken': CSRFToken() },
                body: JSON.stringify({ settled: true, widgets: snapshotEntries() })
            })
                .then((response) => response.json()
                    .then((payload) => ({ ok: response.ok, status: response.status, payload })))
                .then((result) => {
                    if (result.status === 201 && result.payload.token) {
                        resolve(result.payload);
                        return;
                    }
                    if (result.status === 409 && result.payload.status === 'pending' && n < 4) {
                        // The server still sees an unsettled race; wait and retry.
                        if (onWait) { onWait(); }
                        window.setTimeout(() => { attempt(n + 1); }, PRINT_POLL_MS * 4);
                        return;
                    }
                    reject(new Error((result.payload && result.payload.error) ||
                        ('The export failed (' + result.status + ').')));
                })
                .catch((error) => { reject(error); });
        };
        attempt(0);
    });

    if (printButton) {
        printButton.addEventListener('click', () => {
            printButton.disabled = true;
            setPrintStatus('Preparing PDF…');
            postSnapshot(() => { setPrintStatus('Waiting for pending widget updates…'); },
                () => { setPrintStatus('Preparing PDF…'); })
                .then((payload) => window.fetch(payload.pdf_url, { credentials: 'same-origin' }))
                .then((response) => {
                    if (!response.ok || !(response.headers.get('Content-Type') || '').includes('application/pdf')) {
                        return response.json().catch(() => ({})).then((body) => {
                            throw new Error(body.error || 'Could not download the PDF. Reload the report and try again.');
                        });
                    }
                    return response.blob();
                })
                .then((blob) => {
                    const url = window.URL.createObjectURL(blob);
                    const link = el('a');
                    link.href = url;
                    link.download = (root.dataset.slug || 'report') + '.pdf';
                    document.body.appendChild(link);
                    link.click();
                    link.remove();
                    window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
                    setPrintStatus('PDF downloaded.');
                })
                .catch((error) => { setPrintStatus(error.message || String(error)); })
                .finally(() => { printButton.disabled = false; });
        });
    }

    // -- email modal (Task 18) ---------------------------------------------------------------
    const CHART_TYPES = { line: 1, bar: 1, pie: 1, boxplot: 1 };
    const emailModal = document.querySelector('[data-role="email-modal"]');
    const emailForm = document.querySelector('[data-role="email-form"]');
    const emailRecipients = document.querySelector('[data-role="email-recipients"]');
    const emailNote = document.querySelector('[data-role="email-note"]');
    const emailStatus = document.querySelector('[data-role="email-status"]');
    const emailSend = document.querySelector('[data-action="email-send"]');
    const emailCancel = document.querySelector('[data-action="email-cancel"]');
    const emailButton = document.querySelector('[data-action="email"]');

    const setEmailStatus = (text) => {
        if (emailStatus) { emailStatus.textContent = text || ''; }
    };

    // PNG captures of the live charts (only chart-typed frames with a live instance).
    // The server validates names/content/size against the snapshot; values never come
    // from the browser -- the email body is rendered from the frozen document.
    const captureChartImages = () => {
        const images = {};
        frames.forEach((frame) => {
            if (!CHART_TYPES[frame.type]) { return; }
            if (frame.regDisposed) { return; }
            const plots = Array.from(frame.el.querySelectorAll('[_echarts_instance_]'));
            if (!plots.length) {
                if (frame.el.querySelector('.widget-error')) { throw new Error('A chart could not be loaded. Retry the card before emailing.'); }
                return;
            }
            try {
                // A time-grouped widget has one chart per period, not a root chart.
                const canvas = document.createElement('canvas');
                const ratio = 2;
                canvas.width = Math.max(...plots.map((plot) => plot.clientWidth)) * ratio;
                canvas.height = plots.reduce((height, plot) => height + plot.clientHeight + 28, 0) * ratio;
                const context = canvas.getContext('2d');
                context.fillStyle = '#ffffff';
                context.fillRect(0, 0, canvas.width, canvas.height);
                let top = 0;
                for (const plot of plots) {
                    const chart = window.echarts.getInstanceByDom(plot);
                    const period = plot.closest('.widget-period');
                    const label = period && period.querySelector('.widget-period-label');
                    if (label) {
                        context.fillStyle = '#1f2933';
                        context.font = 'bold 24px Arial';
                        context.fillText(label.textContent, 0, top + 24);
                    }
                    top += 28 * ratio;
                    context.drawImage(chart.getRenderedCanvas({ pixelRatio: ratio, backgroundColor: '#ffffff' }), 0, top);
                    top += plot.clientHeight * ratio;
                }
                images[frame.id] = canvas.toDataURL('image/png');
            } catch (captureError) {
                throw new Error('Could not capture chart "' + frame.id + '". Reload the report and try again.');
            }
        });
        return images;
    };

    if (emailButton && emailModal && emailForm) {
        let emailSession = 0;
        let closeTimer;
        emailButton.addEventListener('click', () => {
            emailSession++;
            window.clearTimeout(closeTimer);
            setEmailStatus('');
            if (emailSend) { emailSend.disabled = false; }
            emailModal.showModal();
            if (emailRecipients) { emailRecipients.focus(); }
        });
        const closeModal = () => {
            emailModal.close();
            setEmailStatus('');
        };
        if (emailCancel) { emailCancel.addEventListener('click', closeModal); }
        emailModal.addEventListener('close', () => {
            if (emailModal.open) { return; }
            emailSession++;
            window.clearTimeout(closeTimer);
            setEmailStatus('');
        });
        emailForm.addEventListener('submit', (event) => {
            event.preventDefault();
            const raw = (emailRecipients && emailRecipients.value) || '';
            const recipients = raw.split(/[,;\n]+/).map((item) => { return item.trim(); })
                .filter((item) => { return item !== ''; });
            if (!recipients.length) {
                setEmailStatus('Error: Enter at least one email address.');
                return;
            }
            const note = ((emailNote && emailNote.value) || '').trim();
            if (emailSend) { emailSend.disabled = true; }   // duplicate-click prevention
            const session = emailSession;
            const isCurrent = () => emailModal.open && session === emailSession;
            const showStatus = (message) => { if (isCurrent()) { setEmailStatus(message); } };
            let images, sent = false;
            showStatus('Preparing report…');
            postSnapshot(() => { showStatus('Waiting for pending widget updates…'); }, () => {
                showStatus('Preparing report…');
                images = captureChartImages();
            })
                .then((payload) => {
                    showStatus('Sending report...');
                    return window.fetch(EMAIL_URL, {
                        method: 'POST',
                        credentials: 'same-origin',
                        headers: { 'Content-Type': 'application/json', 'X-CSRFToken': CSRFToken() },
                        body: JSON.stringify({
                            snapshot: payload.token,
                            recipients: recipients,
                            note: note,
                            images: images
                        })
                    })
                        .then((response) => response.json()
                            .then((body) => ({ ok: response.ok, status: response.status, body })));
                })
                .then((result) => {
                    if (result.ok && result.body.status === 'sent') {
                        sent = true;
                        if (isCurrent()) {
                            showStatus('Report sent');
                            closeTimer = window.setTimeout(() => { if (isCurrent()) { closeModal(); } }, 5000);
                        }
                        return;
                    }
                    if (result.status === 409 && result.body.status === 'duplicate') {
                        showStatus('Error: This report was already sent to these recipients from this snapshot.');
                        return;
                    }
                    showStatus('Error: ' + ((result.body && result.body.error) ||
                        ('The email failed (' + result.status + ').')));
                })
                .catch((error) => {
                    showStatus('Error: ' +
                        (error && error.message ? error.message : String(error)));
                })
                .finally(() => {
                    if (emailSend && isCurrent() && !sent) { emailSend.disabled = false; }
                });
        });
    }
    return function disposeReport() {
        inflightByWidget.forEach((controller) => controller.abort());
        frames.forEach((frame) => {
            if (frame.regInstance && !frame.regDisposed && widgetRegistry()) {
                widgetRegistry().disposeInstance(frame.regInstance);
                frame.regDisposed = true;
            }
        });
    };
    }
    window.__rv2initializeReport = initializeReport;
    const root = document.querySelector('[data-report-page]');
    if (root) { initializeReport(root); }
})();
