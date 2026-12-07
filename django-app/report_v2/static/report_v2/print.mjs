import './widgets/boot.mjs';
import { registry } from './widgets/registry.mjs';

let failed = false;
const instances = [];

// Frozen payloads only: printing never fetches data or restores page preferences.
for (const card of document.querySelectorAll('[data-print-widget]')) {
    const mount = card.querySelector('[data-export-mount]');
    if (!mount) { continue; }
    const fallback = card.querySelector('[data-export-fallback]');
    try {
        const payload = JSON.parse(card.querySelector('script[type="application/json"]').textContent);
        const instance = registry.render(card.dataset.type, mount, payload, {
            primaryOnly: card.dataset.type === 'value', measurement: card.dataset.measurement, hideCaption: true
        });
        instances.push(instance);
        for (const plot of card.querySelectorAll('[_echarts_instance_]')) {
            const chart = window.echarts.getInstanceByDom(plot);
            chart.setOption({ animation: false });
            if (card.dataset.type === 'boxplot') {
                chart.setOption({ grid: { right: 64 }, xAxis: { axisLabel: { hideOverlap: true } } });
            }
        }
        fallback.hidden = true;
    } catch (error) {
        failed = true;
        mount.hidden = true;
        fallback.hidden = false;
    }
}


// The printable width differs from the screen grid; resize every period chart too.
const resizeCharts = () => instances.forEach((instance) => instance.resize());
window.addEventListener('beforeprint', resizeCharts);
window.matchMedia('print').addEventListener('change', resizeCharts);
const textNodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
while (textNodes.nextNode()) {
    const node = textNodes.currentNode;
    if (!['SCRIPT', 'STYLE'].includes(node.parentElement.tagName)) {
        node.textContent = node.textContent.replace(/—/g, '–');
    }
}

const button = document.querySelector('[data-print-button]');
const status = document.querySelector('[data-print-status]');
if (button) {
    button.disabled = failed;
    button.addEventListener('click', () => window.print());
}
if (status) {
    status.textContent = failed ? 'A card could not be displayed. Reload the report before printing.' : '';
}
document.documentElement.dataset.printReady = failed ? 'error' : 'true';
