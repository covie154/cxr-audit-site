"""Synthetic regression fixtures for the card editor and typed results."""
from copy import deepcopy

import yaml
from django.test import SimpleTestCase

from report_v2 import exports, views
from report_v2.definitions import visual
from report_v2.definitions.validation import DisplayValidationError
from report_v2.field_semantics import reconcile
from report_v2.tests.test_editor import VALID_YAML


def setup_card(measurement, inputs=None, display_type="table", **query):
    card = {"id": "audit", "title": "Test card", "type": display_type,
            "layout": {"width": 12, "height": 5},
            "query": {"measurement": measurement, "inputs": inputs or {}, **query},
            "window": {"start": "2026-01-01", "end": "2026-06-30"},
            "controls": {"date_range": True, "filters": [], "compare_by": []},
            "ci": {"enabled": False}, "export": "summary"}
    doc = yaml.safe_load(VALID_YAML)
    doc.pop("sections", None)
    doc["widgets"] = [card]
    return card, doc


class CardAuthoringTests(SimpleTestCase):
    def scalar(self, operator="gte"):
        return {"ground_truth": "consolidation_llm", "prediction": {
            "source": "score_consolidation", "transform": {"type": "threshold", "operator": operator, "value": 80},
        }}

    def test_score_equality_and_missing_pairs(self):
        for operator, counts in [("gte", (2, 1, 1, 1)), ("gt", (1, 2, 0, 2))]:
            card, doc = setup_card("classification_summary", self.scalar(operator))
            card["columns"] = ["n", "sensitivity", "specificity", "tp", "fp", "tn", "fn"]
            layout = visual.project_document(yaml.safe_dump(doc))
            rows = [{"event_date": "2026-06-30", "consolidation": score, "gt_label": ref}
                    for score, ref in [(79.9, 0), (80, 1), (80, 0), (81, 1), (65, 1), (None, 1), (90, None)]]
            result = views._evaluate(layout, card, rows=rows)
            self.assertEqual(result["pair_counts"], {"eligible": 7, "evaluated": 5, "excluded": 2})
            summary = result["rows"][0]
            self.assertEqual(tuple(summary[k] for k in ("tp", "tn", "fp", "fn")), counts)
            self.assertEqual(result["prediction_rule"]["operator"], operator)
            if operator == "gte":
                self.assertAlmostEqual(summary["sensitivity"], 2/3)
                self.assertAlmostEqual(summary["specificity"], 1/2)
            snapshot = {"slug": "test", "version": "r1", "title": "Test", "widgets": [
                {"widget_id": "audit", "title": "Test", "type": "table", "payload": result},
            ]}
            print_model = exports._print_view_model(snapshot)
            self.assertIn(result["caption"], print_model["widgets"][0]["policy"])
            email = exports._email_view_model(snapshot, {})
            self.assertNotIn(result["caption"], exports._email_text(email, ""))

    def test_saved_label_table_columns_control_grouped_rows(self):
        card, doc = setup_card("classification_summary", {
            "ground_truth": "llm_abnormal", "prediction": "manual_abnormal",
        })
        card["controls"]["compare_by"] = ["site"]
        card["default_compare_by"] = "site"
        changed = {**card, "columns": ["specificity", "n"]}
        serialized, layout = visual.transform(yaml.safe_dump(doc), {
            "action": "edit", "section_id": "canvas", "widget_id": card["id"], "card": changed,
        })
        saved = views._layout_widgets(visual.project_document(serialized))[card["id"]]
        rows = [{"event_date": "2026-06-30", "site": name, "gt_label": 0, "pred_label": 0}
                for name in ("A", "B")]
        default_rows = views._evaluate(layout, card, rows=rows)["rows"]
        self.assertIn("predicted_negative_fraction", default_rows[0])
        selected_rows = views._evaluate(layout, saved, rows=rows)["rows"]
        self.assertEqual(list(selected_rows[0]), ["site", "specificity", "n"])
        self.assertEqual(selected_rows[-1], {"site": "Overall", "specificity": 1, "n": 2})

    def test_relative_windows_are_canonicalized_in_report_and_card_yaml(self):
        card, doc = setup_card("classification_summary", self.scalar())
        card["window"] = {"start": "m-6", "end": "d"}
        expected = {"start": "M-6", "end": "D"}
        report = visual.project_document(yaml.safe_dump(doc))
        self.assertEqual(views._layout_widgets(report)[card["id"]]["window"], expected)
        self.assertEqual(visual.load_card_yaml(yaml.safe_dump(card), card["id"])["window"], expected)

    def test_rejects_incompatible_scalar_settings(self):
        for transform in ({"value": 101}, {"unit": "0-1"}):
            card, doc = setup_card("classification_summary", self.scalar())
            card["query"]["inputs"]["prediction"]["transform"].update(transform)
            with self.assertRaisesRegex(DisplayValidationError, r"query.inputs.prediction"):
                visual.project_document(yaml.safe_dump(doc))

    def test_card_yaml_round_trip_changes_only_selected_mapping(self):
        card, doc = setup_card("classification_summary", self.scalar())
        doc["widgets"].insert(0, {"id": "start", "type": "text", "title": "Start", "text": "Unsaved edit", "layout": {"width": 5, "height": 2}})
        doc["widgets"].append({"id": "tail", "type": "divider", "title": "End", "layout": {"width": 12, "height": 1}})
        operation = {"action": "edit", "section_id": "canvas", "widget_id": "audit", "preserve_document": True}
        before = yaml.safe_dump(doc)
        draft = {**card, "title": "Temporary title"}
        after, _ = visual.transform(before, {**operation, "card_yaml": yaml.safe_dump(draft)})
        self.assertEqual(yaml.safe_load(after), {**doc, "widgets": [doc["widgets"][0], draft, doc["widgets"][2]]})
        for invalid in ("[]", yaml.safe_dump(doc), yaml.safe_dump({**draft, "id": "other"})):
            with self.assertRaises(ValueError):
                visual.transform(before, {**operation, "card_yaml": invalid})

    def test_reconcile_preserves_only_referenced_settings(self):
        from upload.contract import default_settings
        settings = {name: default_settings(name) for name in ("consolidation", "consolidation_llm", "lunit_binarised")}
        card, _ = setup_card("classification_summary", self.scalar())
        original = deepcopy(card)
        original["query"]["field_semantics"] = {
            **settings, "consolidation": {**settings["consolidation"], "label": "Pinned label"},
        }
        self.assertNotIn("field_semantics", visual.editable_card(original)["query"])
        reconcile(card, original, settings)
        self.assertEqual(set(card["query"]["field_semantics"]), {"consolidation", "consolidation_llm"})
        self.assertEqual(card["query"]["field_semantics"]["consolidation"]["label"], "Pinned label")
        next_card = deepcopy(card)
        next_card["query"]["inputs"]["prediction"] = "lunit_binarised"
        reconcile(next_card, card, settings)
        self.assertEqual(set(next_card["query"]["field_semantics"]), {"lunit_binarised", "consolidation_llm"})

    def test_typed_summary_keeps_denominator_and_output_ids(self):
        card, doc = setup_card("grouped_summary", group_by=["site"], measures=[
            {"id": "n", "label": "Studies", "op": "count", "missing": "exclude"},
            {"id": "median", "label": "Time", "op": "median", "source": "time_end_to_end", "missing": "exclude"},
            {"id": "within_24h", "label": "Time", "op": "percent", "source": "time_end_to_end", "missing": "exclude",
             "condition": {"operator": "lte", "value": 86400, "denominator": "recorded"}},
        ])
        rows = [{"event_date": "2026-06-30", "site": site, "time_end_to_end_seconds": elapsed}
                for site, elapsed in [("A", 3600), ("A", 172800), ("A", None), ("B", None)]]
        payload = views._evaluate(visual.project_document(yaml.safe_dump(doc)), card, rows=rows)
        self.assertEqual(payload["rows"], [{"site": "A", "n": 3, "median": 88200, "within_24h": .5},
                                          {"site": "B", "n": 1, "median": None, "within_24h": None}])
        self.assertEqual([field["id"] for field in payload["result_set"]["fields"]], ["site", "n", "median", "within_24h"])
        self.assertIn("studies with a recorded value", payload["caption"])

    def test_cross_tab_normalizes_by_selected_margin(self):
        for mode, expected in [("count", 2), ("row", 2/3), ("column", 1)]:
            card, doc = setup_card("cross_tab", group_by=["site", "month"], cross_tab={"normalization": mode},
                                   measures=[{"id": "n", "label": "Studies", "op": "count", "missing": "exclude"}])
            rows = [{"event_date": when, "site": site} for when, site in [
                ("2026-05-01", "A"), ("2026-05-02", "A"), ("2026-06-01", "A"), ("2026-06-02", "B"),
            ]]
            result = views._evaluate(visual.project_document(yaml.safe_dump(doc)), card, rows=rows)
            self.assertEqual(result["rows"][0]["cell_0"], expected)

    def test_study_list_only_returns_permitted_fields_and_matches_scalar(self):
        card, doc = setup_card("study_list", self.scalar(), study_list="false_positives")
        rows = [{"event_date": "2026-06-30", "accession": str(index), "gt_label": 0, "consolidation": score,
                 "text_report": "Synthetic private text"} for index, score in enumerate([79.9, 80, 90])]
        result = views._evaluate(visual.project_document(yaml.safe_dump(doc)), card, rows=rows, page=1)
        self.assertEqual([row["accession"] for row in result["rows"]], ["1", "2"])
        self.assertEqual(result["rows"][0]["score_consolidation"], 80)
        self.assertTrue(all("text_report" not in row for row in result["rows"]))

    def test_summary_export_removes_study_list_identifiers(self):
        card, doc = setup_card("study_list")
        rows = [{"event_date": "2026-06-30", "accession": "synthetic-record", "site": "A"}]
        layout = visual.project_document(yaml.safe_dump(doc))
        from unittest.mock import patch
        with patch.object(views.data, "fetch_project_rows", return_value=rows):
            summary = exports._freeze_widgets(layout, [(card, {}, None, {}, None, None, 1)], "prime")[0]["payload"]
            self.assertEqual(summary["rows"], [{"n": 1}])
            self.assertNotIn("synthetic-record", str(summary))
            card["export"] = "full"
            full = exports._freeze_widgets(layout, [(card, {}, None, {}, None, None, 1)], "prime")[0]["payload"]
            self.assertEqual(full["rows"][0]["accession"], "synthetic-record")

    def test_csv_uses_aggregate_scalar_counts_and_caption(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        from django.test import RequestFactory
        card, doc = setup_card("classification_summary", self.scalar())
        layout = visual.project_document(yaml.safe_dump(doc))
        token = views._widget_context_token("synthetic", "v1", card["id"])
        request = RequestFactory().get("/report/synthetic/csv/full/", {"widget": card["id"], "context": token})
        request.user = SimpleNamespace(is_authenticated=True)
        rows = [{"event_date": "2026-06-30", "accession": "synthetic-record", "gt_label": 1, "consolidation": 80}]
        with patch.object(views.data, "load_published_layout", return_value=("v1", layout)), \
             patch.object(views.data, "fetch_project_rows", return_value=rows):
            response = views.report_csv(request, "synthetic", "full")
        self.assertEqual(response.status_code, 200)
        content = response.content.decode()
        self.assertIn("\u2265 80", content)
        self.assertIn("1 eligible, 1 evaluated, 0 excluded", content)
        self.assertNotIn("synthetic-record", content)

    def test_numeric_boxplot_and_column_normalized_matrix(self):
        card, doc = setup_card("numeric_distribution", {"value": "score_consolidation"}, "boxplot", group_by=["site"])
        rows = [{"event_date": "2026-06-30", "duration_seconds": value, "site": "A"} for value in [20, 30, 80]]
        box = views._evaluate(visual.project_document(yaml.safe_dump(doc)), card, rows=rows)
        self.assertEqual(box["summaries"][0]["unit"], "0-100")
        self.assertEqual(box["summaries"][0]["summary"]["median"], 30)
        card, doc = setup_card("classification_summary", self.scalar(), "confusion_matrix")
        card["options"] = {"normalization": "column_percent"}
        rows = [{"event_date": "2026-06-30", "gt_label": ref, "consolidation": score}
                for ref, score in [(0, 70), (0, 80), (1, 82)]]
        matrix = views._evaluate(visual.project_document(yaml.safe_dump(doc)), card, rows=rows)
        self.assertEqual(matrix["matrix_display"]["classes"], ["Negative", "Positive"])
        self.assertEqual(matrix["matrix_display"]["cells"], [[1.0, 0.5], [0.0, 0.5]])

    def test_chart_rejects_mixed_units(self):
        card, doc = setup_card("grouped_summary", {}, "bar", group_by=["site"], measures=[
            {"id": "n", "label": "Count", "op": "count", "missing": "exclude"},
            {"id": "t", "label": "Time", "op": "mean", "source": "time_end_to_end", "missing": "exclude"},
        ])
        card["display"] = {"chart": {"x": "site", "y": ["n", "t"]}}
        with self.assertRaisesRegex(DisplayValidationError, "same unit"):
            visual.project_document(yaml.safe_dump(doc))

    def test_two_measure_line_outputs_ordered_dimensions(self):
        card, doc = setup_card("grouped_summary", self.scalar(), "line", group_by=["month"], measures=[
            {"id": "sens", "label": "Sensitivity", "op": "sensitivity", "missing": "exclude"},
            {"id": "spec", "label": "Specificity", "op": "specificity", "missing": "exclude"},
        ])
        card["display"] = {"chart": {"x": "month", "y": ["sens", "spec"]}}
        rows = [{"event_date": "2026-06-30", "gt_label": 1, "consolidation": 80}]
        payload = views._evaluate(visual.project_document(yaml.safe_dump(doc)), card, rows=rows)
        self.assertEqual(payload["encoding"], card["display"]["chart"])
        self.assertEqual(payload["result_set"]["rows"], [{"month": "2026-06", "sens": 1.0, "spec": None}])
