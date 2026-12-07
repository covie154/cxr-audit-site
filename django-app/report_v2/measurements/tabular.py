"""Evaluate allowlisted result definitions on a scoped study population."""
from collections import defaultdict
from math import isfinite
from statistics import mean, median, quantiles

from .classification import BinaryClassVocabulary, classification_summary, pairs_from_rows
from ..thresholds import source_id

DATE_DIMENSIONS = {"month": "Month", "week": "Week", "year": "Year"}
SUMMARY_TYPES = {"grouped_summary", "cross_tab", "study_list"}
ROW_COLUMNS = {"accession": "Study ID", "event_date": "Study date", "site": "Site",
               "gt_label": "Reference", "pred_label": "Prediction"}
RATE_MEASURES = {"sensitivity", "specificity"}
NUMERIC_OPS = {"mean", "median", "q1", "q3", "percent"}


def measure_unit(measure, project):
    op = measure["op"]
    if op in {"count", "distinct_count"}:
        return "count"
    if op == "percent" or op in RATE_MEASURES:
        return "rate[0,1]"
    return project.source(measure["source"]).unit


def row_columns(widget, project):
    columns = {key: {"id": key, "label": label, "type": "text", "unit": None}
               for key, label in ROW_COLUMNS.items()}
    for role, binding in widget["query"]["inputs"].items():
        source = project.source(source_id(binding))
        if source.kind == "score" or role == "ground_truth":
            columns[source.source_id] = {
                "id": source.source_id, "label": source.label, "unit": source.unit,
                "type": "number" if source.kind == "score" else "label",
            }
    return columns


def validate(widget, project):
    query = widget.get("query") or {}
    kind = query.get("measurement")
    dimensions = query.get("group_by", [])
    if kind == "numeric_distribution":
        source = project.sources.get(query.get("inputs", {}).get("value"))
        if source is None or source.kind not in {"score", "duration"}:
            raise ValueError("query.inputs.value: choose a numeric or duration source.")
    filters = query.get("fixed_filters", {})
    for dimension in [*dimensions, *filters]:
        if dimension not in project.dimensions and dimension not in DATE_DIMENSIONS:
            raise ValueError(f"query: unknown dimension {dimension!r}.")
    if kind == "numeric_distribution" and (
            len(dimensions) > 1 or any(key in DATE_DIMENSIONS for key in dimensions)):
        raise ValueError("query.group_by: choose at most one configured group for a boxplot.")
    if dimensions and kind not in {"grouped_summary", "cross_tab", "numeric_distribution"}:
        raise ValueError("query.group_by: use a Summary or Cross-tab.")
    if any(key in DATE_DIMENSIONS for key in filters):
        raise ValueError("query.fixed_filters: set calendar limits with the card window.")
    if kind in {"grouped_summary", "cross_tab", "study_list"}:
        allowed = {"ground_truth", "prediction"} if kind != "cross_tab" else set()
        for role, binding in query.get("inputs", {}).items():
            source = project.sources.get(source_id(binding))
            if role not in allowed or source is None or (not isinstance(binding, dict) and source.kind != "label"):
                raise ValueError(f"query.inputs.{role}: choose a compatible registered source.")
    measures = query.get("measures", [])
    matrix = query.get("cross_tab")
    if "study_list" in query and kind != "study_list":
        raise ValueError("query.study_list: choose a Study list.")
    if query.get("named_discordance") and kind != "paired_reference_comparison":
        raise ValueError("query.named_discordance: choose a comparison of two references.")
    if measures and kind not in {"grouped_summary", "cross_tab"}:
        raise ValueError("query.measures: use a Summary or Cross-tab.")
    if kind == "cross_tab" and (len(dimensions) != 2 or len(measures) != 1 or not matrix):
        raise ValueError("query.cross_tab: choose two dimensions and one measure.")
    if matrix and (kind != "cross_tab" or (matrix["normalization"] != "count" and measures[0]["op"] != "count")):
        raise ValueError("query.cross_tab.normalization: percentages require a count measure.")
    if query.get("study_list", "all") != "all" and (
            kind != "study_list" or not {"ground_truth", "prediction"} <= query["inputs"].keys()):
        raise ValueError("query.study_list: choose a reference and prediction for this discrepancy list.")
    if kind == "grouped_summary" and not measures:
        raise ValueError("query.measures: add at least one measure.")
    seen = set(dimensions)
    for measure in measures:
        key, op = measure["id"], measure["op"]
        if key in seen:
            raise ValueError(f"query.measures: repeated output ID {key!r}.")
        seen.add(key)
        source = project.sources.get(measure.get("source"))
        if measure["missing"] == "include" and op != "distinct_count":
            raise ValueError(f"query.measures.{key}.missing: only distinct count can include missing as a category.")
        if measure["missing"] == "zero" and op not in NUMERIC_OPS - {"percent"}:
            raise ValueError(f"query.measures.{key}.missing: zero fill is available for numeric statistics.")
        if op != "percent" and "condition" in measure:
            raise ValueError(f"query.measures.{key}.condition: conditions apply to percentages.")
        if op in NUMERIC_OPS and (source is None or source.kind not in {"score", "duration"}):
            raise ValueError(f"query.measures.{key}.source: choose a numeric or duration source.")
        if op == "distinct_count" and (source is None or source.kind == "text"):
            raise ValueError(f"query.measures.{key}.source: choose a countable source.")
        if op == "percent" and "condition" not in measure:
            raise ValueError(f"query.measures.{key}.condition: specify a condition and denominator.")
        if op == "percent" and not isfinite(measure["condition"]["value"]):
            raise ValueError(f"query.measures.{key}.condition.value: enter a finite value.")
        if op in RATE_MEASURES and not {"ground_truth", "prediction"} <= query.get("inputs", {}).keys():
            raise ValueError(f"query.measures.{key}: choose both a reference and a prediction.")
    display = widget.get("display", {})
    fields = (set(row_columns(widget, project)) if kind in {"study_list", "false_positives", "false_negatives"}
              else seen)
    if kind == "cross_tab":
        fields = set(dimensions[:1])
    columns = [column["id"] for column in display.get("columns", [])]
    if len(set(columns)) != len(columns):
        raise ValueError("display.columns: each output can appear only once.")
    for name in [*columns,
                 *([display["sort"]["id"]] if "sort" in display else [])]:
        if name not in fields:
            raise ValueError(f"display: unknown output {name!r}.")
    chart = display.get("chart")
    if chart:
        chart_type = widget.get("type")
        x, split, ys = chart["x"], chart.get("split"), chart["y"]
        if kind != "grouped_summary" or chart_type not in {"line", "bar", "pie"}:
            raise ValueError("display.chart: choose a Summary line, bar, or pie.")
        if x not in dimensions or (split and (split not in dimensions or split == x)):
            raise ValueError("display.chart: X and split must name distinct grouping dimensions.")
        if set(dimensions) != {x, *([split] if split else [])}:
            raise ValueError("display.chart: map every grouping dimension.")
        by_id = {measure["id"]: measure for measure in measures}
        if set(ys) - by_id.keys():
            raise ValueError("display.chart.y: choose declared measures.")
        if len({measure_unit(by_id[y], project) for y in ys}) > 1:
            raise ValueError("display.chart.y: measures on one axis must use the same unit.")
        if chart_type == "pie" and (len(ys) != 1 or split):
            raise ValueError("display.chart: pie requires one nonnegative measure and no split.")
        if chart.get("stack") and (chart_type != "bar" or not split or len(ys) != 1 or by_id[ys[0]]["op"] != "count"):
            raise ValueError("display.chart.stack: stack a single count across disjoint groups.")
    elif kind == "grouped_summary" and widget.get("type") != "table":
        raise ValueError("display.chart: map the grouped result to the chart.")


def _group_value(row, dimension):
    if dimension not in DATE_DIMENSIONS:
        return row.get(dimension, "Unknown")
    return date_dimension(row.get("event_date", row.get("procedure_start_date")), dimension)


def date_dimension(when, dimension):
    text = str(when)
    if dimension == "year":
        return text[:4]
    if dimension == "month":
        return text[:7]
    from datetime import date
    year, week, _ = date.fromisoformat(text[:10]).isocalendar()
    return f"{year:04d}-W{week:02d}"


def _number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (ValueError, TypeError, OverflowError):
        return None
    return number if isfinite(number) else None


def _measure(rows, measure, project):
    op = measure["op"]
    if op == "count":
        return len(rows)
    if op in RATE_MEASURES:
        result = classification_summary(pairs_from_rows(
            rows, ground_truth_key="gt_label", prediction_key="pred_label",
        ), vocabulary=BinaryClassVocabulary(positive_class=1, negative_class=0, label="binary"))
        return result.metrics.rate(op).value
    field = project.source(measure["source"]).field
    if op == "distinct_count":
        values = [row.get(field) for row in rows]
        return len(set(values) - ({None} if measure["missing"] == "exclude" else set()))
    values = [_number(row.get(field)) for row in rows]
    if op == "percent":
        condition = measure["condition"]
        from operator import ge, gt, le, lt, eq
        compare = {"gte": ge, "gt": gt, "lte": le, "lt": lt, "eq": eq}[condition["operator"]]
        present = [value for value in values if value is not None]
        denominator = len(values) if condition["denominator"] == "eligible" else len(present)
        return sum(compare(value, condition["value"]) for value in present) / denominator if denominator else None
    values = [value for value in values if value is not None or measure["missing"] == "zero"]
    values = [0 if value is None else value for value in values]
    if not values:
        return None
    if op == "mean":
        return mean(values)
    if op == "median":
        return median(values)
    return values[0] if len(values) == 1 else quantiles(values, n=4, method="inclusive")[0 if op == "q1" else 2]


def _sort(rows, definition):
    if not definition:
        return
    key = definition["id"]
    present = sorted((row for row in rows if row.get(key) is not None),
                     key=lambda row: row[key], reverse=definition["order"] == "desc")
    rows[:] = present + [row for row in rows if row.get(key) is None]


def summarize(rows, query, project, display):
    dimensions, measures = query.get("group_by", []), query["measures"]
    fields = [{"id": key, "label": DATE_DIMENSIONS.get(key) or project.dimension(key).label,
               "type": "dimension", "unit": None} for key in dimensions]
    fields.extend({"id": measure["id"], "label": measure["label"], "type": "number",
                   "unit": measure_unit(measure, project)} for measure in measures)
    groups = defaultdict(list)
    if not dimensions:
        groups[()] = []
    for row in rows:
        groups[tuple(_group_value(row, key) for key in dimensions)].append(row)
    if len(groups) > 1000:
        from ..evaluation import OverrideRejectedError
        raise OverrideRejectedError("The analysis exceeds 1,000 result groups. Narrow the population.")
    records = [{**dict(zip(dimensions, group)),
                **{measure["id"]: _measure(groups[group], measure, project) for measure in measures}}
               for group in sorted(groups, key=lambda group: tuple(map(str, group)))]
    _sort(records, display.get("sort"))
    reasons = {
        "percent": "No studies met the denominator criteria.",
        "sensitivity": "No evaluated reference positives.",
        "specificity": "No evaluated reference negatives.",
    }
    for field, measure in zip(fields[len(dimensions):], measures):
        field["missing_reason"] = reasons.get(measure["op"], "No usable values in this group.")
    result = {"fields": fields, "rows": records}
    description = ("One row per " + " and ".join(field["label"].lower() for field in fields[:len(dimensions)])
                   if dimensions else "One row for the eligible population")
    comparators = {"gt": ">", "gte": "\u2265", "lt": "<", "lte": "\u2264", "eq": "="}
    denominators = []
    for measure in measures:
        if measure["op"] == "percent":
            condition = measure["condition"]
            source = project.source(measure["source"])
            unit = f" {source.unit}" if source.unit else ""
            population = "all eligible studies" if condition["denominator"] == "eligible" else "studies with a recorded value"
            denominators.append(f"{measure['label']}: {source.label} {comparators[condition['operator']]} "
                                f"{condition['value']:g}{unit} among {population}")
    description = ". ".join([description, *denominators]) + "."
    chart = {"result_set": result, "caption": description}
    table_rows = records
    if query["measurement"] == "cross_tab":
        row_id, col_id = dimensions
        key = measures[0]["id"]
        mode = query["cross_tab"]["normalization"]
        row_values = list(dict.fromkeys(row[row_id] for row in records))
        col_values = list(dict.fromkeys(row[col_id] for row in records))
        values = {(row[row_id], row[col_id]): row[key] for row in records}
        table_rows = []
        columns = [fields[0]]
        for i, name in enumerate(col_values):
            columns.append({"id": f"cell_{i}", "label": str(name), "type": "number",
                            "unit": fields[-1]["unit"] if mode == "count" else "rate[0,1]"})
        for r in row_values:
            cells = {row_id: r}
            for i, c in enumerate(col_values):
                value = values.get((r, c), 0 if measures[0]["op"] == "count" else None)
                if mode != "count":
                    denominator = (sum(values.get((r, other), 0) for other in col_values) if mode == "row"
                                   else sum(values.get((other, c), 0) for other in row_values))
                    value = value / denominator if denominator else None
                cells[f"cell_{i}"] = value
            table_rows.append(cells)
        _sort(table_rows, display.get("sort"))
        chart["result_set"] = {"fields": columns, "rows": table_rows}
    return {}, {"rows": table_rows, "chart": chart,
                "units": {field["id"]: field["unit"] for field in chart["result_set"]["fields"] if field["unit"]}}


def study_list(rows, widget, project):
    query = widget["query"]
    display = widget.get("display", {})
    fields = row_columns(widget, project)
    defaults = ["accession", "event_date", "site"]
    identifiers = {role: binding if isinstance(binding, str) else binding["source"]
                   for role, binding in query["inputs"].items()}
    defaults.extend(source for source in (identifiers.get("prediction"), identifiers.get("ground_truth"))
                    if source in fields)
    preset = query.get("study_list", "all")
    if preset != "all":
        reference, prediction = (0, 1) if preset == "false_positives" else (1, 0)
        rows = [row for row in rows if row.get("gt_label") == reference and row.get("pred_label") == prediction]
        defaults.extend(["gt_label", "pred_label"])
    columns = [column["id"] for column in display.get("columns", [])] or list(dict.fromkeys(defaults))
    physical = {name: project.source(name).field for name in fields if name in project.sources}
    if "ground_truth" in identifiers:
        physical[identifiers["ground_truth"]] = "gt_label"
    prepared = [{name: row.get(physical.get(name, name)) for name in fields} for row in rows]
    prepared.sort(key=lambda row: row["accession"] or "")
    _sort(prepared, display.get("sort"))
    result_rows = [{name: row[name] for name in columns} for row in prepared]
    return {"n": len(result_rows)}, {"rows": result_rows,
        "chart": {"result_set": {"fields": [fields[name] for name in columns]}}}
