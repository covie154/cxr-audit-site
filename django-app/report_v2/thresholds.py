# PRIMER - LLM-based Chest X-Ray Audit Tool
# Copyright (C) 2026 Goh Shu Wen
# Licensed under AGPL-3.0-or-later. See LICENSE at the repository root.
"""Resolve card-local Lunit cutoffs without changing registered policies or stored labels."""
from dataclasses import replace
from math import isfinite
from collections.abc import Mapping


def source_id(binding):
    return binding["source"] if isinstance(binding, Mapping) else binding


def scalar_rule(query, project):
    binding = query.get("inputs", {}).get("prediction")
    if not isinstance(binding, Mapping):
        return None
    path = "query.inputs.prediction"
    if query.get("threshold_policy") or query.get("lunit_thresholds"):
        raise ValueError(f"{path}: a scalar rule cannot also use a threshold policy.")
    measurement = project.measurements.get(query.get("measurement"))
    if measurement is None or (measurement.inputs.get("prediction") or measurement.optional_inputs.get("prediction")) != "label":
        raise ValueError(f"{path}: this measurement does not accept a binary prediction.")
    for role in ("ground_truth", "alternative_reference"):
        reference = query.get("inputs", {}).get(role)
        if reference is None and role not in measurement.inputs:
            continue
        label = project.sources.get(reference)
        if label is None or label.kind != "label":
            raise ValueError(f"query.inputs.{role}: choose a registered label.")
    source = project.sources.get(binding["source"])
    if source is None or source.kind != "score" or source.valid_range is None:
        raise ValueError(f"{path}.source: choose a registered score with a valid range.")
    rule = binding["transform"]
    if source.unit != "0-100" or rule.get("unit", source.unit) != source.unit:
        raise ValueError(f"{path}.transform.unit: score units are incompatible with the threshold.")
    low, high = source.valid_range
    value = rule["value"]
    if type(value) not in (int, float) or not low <= value <= high:
        raise ValueError(f"{path}.transform.value: choose a finite cutoff from {low:g} to {high:g}.")
    return {"source": source.source_id, "label": source.label, "unit": source.unit,
            "operator": rule["operator"], "value": value}


def apply_scalar_rule(value, rule):
    if value is None or isinstance(value, bool):
        return None
    try:
        score = float(value)
    except (ValueError, TypeError, OverflowError):
        return None
    if not isfinite(score):
        return None
    cutoff = rule["value"]
    return int(score >= cutoff if rule["operator"] == "gte" else score > cutoff)


def configure_policy(policy, settings=None):
    if settings is None:
        return policy
    if not isinstance(settings, Mapping) or not settings or set(settings) - {"findings", "default", "overrides"}:
        raise ValueError("Choose valid Lunit threshold settings.")
    findings = settings.get("findings", list(policy.findings))
    if (not isinstance(findings, list) or not findings or any(not isinstance(f, str) for f in findings)
            or len(set(findings)) != len(findings) or set(findings) - set(policy.findings)):
        raise ValueError("Choose at least one registered Lunit finding, without duplicates.")
    overrides = settings.get("overrides", {})
    if not isinstance(overrides, Mapping) or set(overrides) - set(findings):
        raise ValueError("Threshold overrides must name included Lunit findings.")
    lo, hi = policy.score_scale
    for value in ([settings["default"]] if "default" in settings else []) + list(overrides.values()):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not isfinite(value) or not lo <= value <= hi:
            raise ValueError(f"Lunit cutoffs must be finite numbers from {lo:g} to {hi:g}.")
    return replace(policy, findings={f: overrides.get(f, settings.get("default", policy.findings[f])) for f in findings})


def widget_policy(query, project):
    settings = query.get("lunit_thresholds")
    if settings is not None and "lunit_findings" not in query.get("inputs", {}).values():
        raise ValueError("Custom cutoffs require the Lunit findings (policy-derived) data source.")
    ref = query.get("threshold_policy")
    if not ref:
        raise ValueError("Choose a threshold policy for Lunit findings.")
    return configure_policy(project.policy(ref), settings)


def threshold_metadata(query, project):
    rule = scalar_rule(query, project)
    if rule is not None:
        return rule
    if "lunit_findings" not in query.get("inputs", {}).values():
        return None
    policy = widget_policy(query, project)
    return {"policy": policy.ref, "operator": ">", "aggregate": policy.aggregate,
            "require_all_scores": policy.require_all_scores, "findings": dict(policy.findings)}


def threshold_caption(metadata):
    if "source" in metadata:
        operator = "\u2265" if metadata["operator"] == "gte" else ">"
        return f"Prediction positive when {metadata['label']} {operator} {metadata['value']:g} ({metadata['unit']})."
    return "Lunit positive if any included finding exceeds its cutoff: " + "; ".join(
        f"{finding.replace('_', ' ')} > {value:g}" for finding, value in metadata["findings"].items()) + "."


def composite_fields(query, project):
    """Resolve the card's GT only to registered binary findings, never arbitrary fields."""
    inputs = query.get("inputs", {})
    rule = query.get("llm_ground_truth")
    if any(source_id(v) == "llm_findings" for k, v in inputs.items() if k != "ground_truth") or any(
        measure.get("source") == "llm_findings" for measure in query.get("measures", [])
    ):
        raise ValueError("Composite LLM findings are only available as GT.")
    if inputs.get("ground_truth") != "llm_findings":
        if rule is not None:
            raise ValueError("Choose LLM findings as GT to use a composite rule.")
        return ()
    signature = project.measurements.get(query.get("measurement"))
    if not signature or "ground_truth" not in {**signature.inputs, **signature.optional_inputs}:
        raise ValueError("This measurement does not support composite GT.")
    if not isinstance(rule, Mapping) or rule.get("operator") not in ("any", "all"):
        raise ValueError("Choose Any or All for LLM findings.")
    findings = rule.get("findings")
    if not isinstance(findings, list) or not findings or not all(isinstance(f, str) for f in findings) or len(set(findings)) != len(findings):
        raise ValueError("Select one or more distinct LLM findings.")
    if rule.get("match_prediction"):
        if inputs.get("prediction") != "lunit_findings" or set(widget_policy(query, project).findings) != set(findings):
            raise ValueError("Linked GT and Lunit prediction must use the same findings.")
    registered = {name for policy in project.policies.values() for name in policy.findings}
    fields = []
    for finding in findings:
        source = project.sources.get(finding + "_llm")
        if finding not in registered or not source or source.kind != "label" or source.field != finding + "_llm":
            raise ValueError("Choose registered binary LLM findings.")
        fields.append(source.field)
    return tuple(fields)


def composite_label(values, operator):
    """Require complete binary labels even when the OR/AND outcome is already known."""
    if any(value not in (0, 1) for value in values):
        return None
    return int(any(values) if operator == "any" else all(values))


def composite_caption(query):
    rule = query["llm_ground_truth"]
    joiner = " OR " if rule["operator"] == "any" else " AND "
    positive = query.get("positive_classes", {}).get("ground_truth", 1)
    expression = joiner.join(f"{name.replace('_', ' ')} = 1" for name in rule["findings"])
    return f"LLM GT positive when ({expression}) is {'true' if positive else 'false'}. All selected labels must be recorded as 0 or 1."
