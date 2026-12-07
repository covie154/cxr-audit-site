import assert from "node:assert/strict";
import test from "node:test";
import { datasetOption } from "../../static/report_v2/widgets/dataset.mjs";

const fields = [
    { id: "month", label: "Month" }, { id: "site", label: "Site" },
    { id: "sens", label: "Sensitivity", unit: "rate[0,1]" },
    { id: "spec", label: "Specificity", unit: "rate[0,1]" },
];

test("maps monthly sensitivity and specificity independently and preserves gaps", () => {
    const option = datasetOption("line", {
        fields, axes: { month: ["2026-01", "2026-02", "2026-03"] },
        rows: [{ month: "2026-01", sens: 0.8, spec: 0.9 }, { month: "2026-03", sens: 1, spec: null }],
    }, { x: "month", y: ["sens", "spec"] });
    assert.deepEqual(option.series.map(({ name, encode }) => ({ name, encode })), [
        { name: "Sensitivity", encode: { x: "month", y: "sens" } },
        { name: "Specificity", encode: { x: "month", y: "spec" } },
    ]);
    assert.deepEqual(option.dataset[0].source[1], { month: "2026-02" });
    assert.equal(option.series[0].connectNulls, false);
});

test("encodes a separate dataset per site and groups bars by default", () => {
    const option = datasetOption("bar", {
        fields,
        rows: [{ month: "2026-01", site: "A", spec: 0.2 }, { month: "2026-01", site: "B", spec: 0.5 }],
    }, { x: "month", split: "site", y: ["spec"] });
    assert.deepEqual(option.series.map((series) => series.name), ["Specificity (A)", "Specificity (B)"]);
    assert.deepEqual(option.dataset.map((data) => data.source.map((row) => row.site)), [["A"], ["B"]]);
    assert.equal(option.series[0].stack, undefined);
});

test("pie encodes category and value and returns an empty state for zero total", () => {
    const result = { fields: [{ id: "site", label: "Site" }, { id: "n", label: "Studies" }], rows: [{ site: "A", n: 2 }] };
    const mapping = { x: "site", y: ["n"] };
    assert.deepEqual(datasetOption("pie", result, mapping).series[0].encode, { itemName: "site", value: "n" });
    assert.equal(datasetOption("pie", { ...result, rows: [{ site: "A", n: 0 }] }, mapping), null);
});
