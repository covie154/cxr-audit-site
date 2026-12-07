import { formatValue } from "./format.mjs";
import { el, buildChart, chartLifecycle, clearContainer } from "./registry.mjs";
import { render as renderTable } from "./table.mjs";

export function datasetOption(type, result, mapping, options = {}) {
    const { x, y, split } = mapping;
    const fields = new Map(result.fields.map((field) => [field.id, field]));
    const dimensions = result.fields.map((field) => field.id);
    const unit = fields.get(y[0]).unit;
    const dataset = [];
    const series = [];
    const selectedLabels = y.map((id) => fields.get(id).label);
    if (type === "pie") {
        dataset.push({ dimensions, source: result.rows });
        if (!result.rows.some((row) => row[y[0]] > 0)) { return null; }
        return {
            dataset, tooltip: { trigger: "item", renderMode: "richText", valueFormatter: (value) => formatValue(value, unit) },
            legend: { type: "scroll" },
            series: [{ id: y[0], name: fields.get(y[0]).label, type,
                radius: options.donut ? ["45%", "70%"] : "70%", encode: { itemName: x, value: y[0] } }],
        };
    }
    const groups = split ? Array.from(new Set(result.rows.map((row) => row[split]))).sort() : [null];
    const categories = (result.axes && result.axes[x]) || Array.from(new Set(result.rows.map((row) => row[x]))).sort();
    for (const [index, group] of groups.entries()) {
        const byX = new Map(result.rows.filter((row) => !split || row[split] === group).map((row) => [row[x], row]));
        dataset.push({ dimensions, source: categories.map((category) => byX.get(category) || { [x]: category }) });
        for (const measure of y) {
            const label = fields.get(measure).label;
            const name = selectedLabels.filter((item) => item === label).length > 1 ? label + " [" + measure + "]" : label;
            series.push({
                id: JSON.stringify([measure, group]), name: split ? name + " (" + group + ")" : name,
                type, datasetIndex: index, encode: { x, y: measure },
                ...(type === "line" ? { connectNulls: false } : {}),
                ...(mapping.stack ? { stack: "total" } : {}),
            });
        }
    }
    const bounds = options.yAxis || {};
    return {
        dataset, series,
        xAxis: { type: "category", data: categories, name: fields.get(x).label },
        yAxis: { type: "value", min: bounds.min, max: bounds.max, axisLabel: { formatter: (value) => formatValue(value, unit) } },
        legend: { type: "scroll" },
        tooltip: { trigger: "axis", renderMode: "richText", valueFormatter: (value) => formatValue(value, unit) },
        grid: { containLabel: true },
    };
}

export function renderDataset(type, container, payload, options) {
    clearContainer(container);
    const instance = { type, container, disposed: false, resize() {}, dispose() {} };
    const { result_set: result, encoding: mapping } = payload;
    const option = result.rows.length ? datasetOption(type, result, mapping, { ...options, yAxis: payload.y_axis }) : null;
    if (!option || !option.series.length) {
        container.appendChild(el("p", "widget-empty", "No values to chart in this window."));
        return instance;
    }
    const mount = el("div", "widget-chart-box widget-chart");
    container.appendChild(mount);
    const chart = buildChart(mount, () => instance.disposed);
    instance.chart = chart.chart;
    chart.chart.setOption(option);
    const alternative = el("div", "widget-a11y");
    container.appendChild(alternative);
    const table = renderTable(alternative, { rows: result.rows, result_set: result, caption: payload.caption });
    chartLifecycle(instance, chart);
    const dispose = instance.dispose;
    instance.dispose = () => { table.dispose(); dispose(); };
    return instance;
}
