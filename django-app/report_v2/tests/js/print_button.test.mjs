import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../../static/report_v2/report.js', import.meta.url), 'utf8');
const exportCode = source.slice(source.indexOf('    const printButton ='), source.indexOf('    // -- email modal'));
function setup(pending = false) {
    let click;
    const calls = [], timers = [], responses = [];
    const inflight = new Map(pending ? [['chart', {}]] : []);
    const state = {widgets: pending ? {chart:{pendingSeq:1,lastAppliedSeq:-1,overrides:{comparison:null}}} : {}};
    const frames = pending ? [{id:'chart',type:'bar',el:{dataset:{contextToken:'signed'}}}] : [];
    const button = { addEventListener(event, callback) { click = callback; } };
    const status = { textContent: '' };
    const link = { click() {calls.push(['download',this.href,this.download]);}, remove() {} };
    const document = {
        querySelector(selector) { return selector.includes('print-status') ? status : button; },
        body: {appendChild() {}}
    };
    const window = {
        fetch(url, options) { calls.push(['fetch',url,options]); return new Promise(resolve => responses.push(resolve)); },
        setTimeout(callback) { timers.push(callback); },
        URL: {createObjectURL() {return 'blob:synthetic';}, revokeObjectURL(url) {calls.push(['revoke',url]);}}
    };
    new Function('document','window','root','inflightByWidget','frames','state','baseDefaults','CSRFToken','el',exportCode)(document,window,{dataset:{slug:'new'}},inflight,frames,state,()=>({}),()=>'',()=>link);
    return {click, calls, status, button, inflight, state, timers,
        respond(status, payload, type='application/json') {
            responses.shift()({status,ok:status>=200 && status<300,headers:{get() {return type;}},
                json:()=>Promise.resolve(payload),blob:()=>Promise.resolve('PDF bytes')});
        }};
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('PDF click freezes state and downloads bytes without opening a tab', async () => {
    const h=setup();h.click();
    assert.equal(h.button.disabled,true);
    assert.equal(h.calls.length,1);
    h.respond(201,{token:'frozen',pdf_url:'/report/new/pdf/frozen/'});await flush();
    assert.equal(h.calls.at(-1)[1],'/report/new/pdf/frozen/');
    assert.equal(h.calls.at(-1)[2].credentials,'same-origin');
    h.respond(200,{},'application/pdf');await flush();
    assert.deepEqual(h.calls.at(-1),['download','blob:synthetic','new.pdf']);
    assert.equal(h.status.textContent,'PDF downloaded.');
    assert.equal(h.button.disabled,false);
    h.timers.shift()();
    assert.deepEqual(h.calls.at(-1),['revoke','blob:synthetic']);
});

test('snapshot failure shows the server error and permits retry', async () => {
    const h=setup();h.click();h.respond(400,{error:'Export rejected'});await flush();
    assert.equal(h.status.textContent,'Export rejected');
    assert.equal(h.button.disabled,false);
    assert.equal(h.calls.length,1);
});

test('PDF renderer failure does not download an error document', async () => {
    const h=setup();h.click();h.respond(201,{token:'frozen',pdf_url:'/pdf/'});await flush();
    h.respond(502,{error:'PDF unavailable'});await flush();
    assert.equal(h.status.textContent,'PDF unavailable');
    assert.equal(h.button.disabled,false);
    assert.equal(h.calls.filter(c=>c[0]==='download').length,0);
});

test('an expired session cannot be saved as a PDF', async () => {
    const h=setup();h.click();h.respond(201,{token:'frozen',pdf_url:'/pdf/'});await flush();
    h.respond(200,{},'text/html');await flush();
    assert.match(h.status.textContent,/Reload/);
    assert.equal(h.calls.filter(c=>c[0]==='download').length,0);
});

test('a stale published version fails immediately instead of retrying', async () => {
    const h=setup();h.click();h.respond(409,{status:'stale',error:'Report version changed; reload'});await flush();
    assert.equal(h.button.disabled,false);
    assert.equal(h.status.textContent,'Report version changed; reload');
});

test('PDF waits for widget updates before freezing the selected state', async () => {
    const h=setup(true);h.click();
    assert.equal(h.calls.length,0);
    assert.match(h.status.textContent,/pending/);
    h.inflight.clear();h.state.widgets.chart.lastAppliedSeq=1;h.timers.shift()();
    assert.equal(h.calls.length,1);
    assert.match(h.status.textContent,/Preparing/);
    h.respond(201,{token:'frozen',pdf_url:'/pdf/'});await flush();
    h.respond(200,{},'application/pdf');await flush();
    assert.equal(h.button.disabled,false);
});
