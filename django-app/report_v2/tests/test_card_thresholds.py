# PRIMER - LLM-based Chest X-Ray Audit Tool
# Copyright (C) 2026 Goh Shu Wen
# Licensed under AGPL-3.0-or-later. See LICENSE at the repository root.
"""Synthetic coverage for independent report cutoffs; no deployment data or inference."""
from copy import deepcopy
from datetime import datetime, timezone
from unittest.mock import patch

import yaml
from django.test import SimpleTestCase, TestCase, RequestFactory
from types import SimpleNamespace
from django.template.loader import render_to_string

from report_v2 import data, views, exports
from report_v2.definitions import visual
from report_v2.definitions.loader import DefinitionError, load_report_definition
from report_v2.definitions.validation import DisplayValidationError, validate_display
from report_v2.measurements.predictions import classify_prediction, InvalidPolicyConfigurationError
from report_v2.projects.prime import get_project_definition
from report_v2.seed import report_seed_text
from report_v2.thresholds import configure_policy
from upload.models import CXRStudy


def cards():
    layout = load_report_definition(report_seed_text())
    card = deepcopy(views._layout_widgets(layout)["accuracy"])
    card["query"]["lunit_thresholds"] = {"default": 10}
    single = deepcopy(card)
    single["id"] = "pneumothorax95"
    single["query"]["inputs"]["ground_truth"] = "pneumothorax_llm"
    single["query"]["lunit_thresholds"] = {"findings": ["pneumothorax"], "default": 95}
    layout["sections"] = [{"id": "canvas", "title": "Synthetic thresholds", "widgets": [card, single]}]
    return layout, card, single


class CardThresholdDefinitionTests(SimpleTestCase):
    def test_roundtrip_independent_cards_and_reset(self):
        layout, card, single = cards()
        single["type"] = "bar"
        text = yaml.safe_dump(layout)
        validate_display(load_report_definition(text))
        single["query"]["lunit_thresholds"]["overrides"] = {"pneumothorax": 96}
        text, result = visual.transform(text, {"action": "edit", "section_id": "canvas",
                                              "widget_id": single["id"], "card": single})
        self.assertEqual(views._layout_widgets(result)[card["id"]]["query"], card["query"])
        self.assertEqual(load_report_definition(text), result)
        del single["query"]["lunit_thresholds"]
        _, result = visual.transform(text, {"action": "edit", "section_id": "canvas",
                                            "widget_id": single["id"], "card": single})
        self.assertNotIn("lunit_thresholds", views._layout_widgets(result)[single["id"]]["query"])

    def test_invalid_settings_rejected(self):
        for settings in ({}, {"default": True}, {"default": -1}, {"default": 101},
                         {"default": float("nan")}, {"default": "10"}, {"findings": []},
                         {"findings": ["made_up"]}, {"findings": ["nodule", "nodule"]},
                         {"findings": ["pneumothorax"], "overrides": {"nodule": 12}},
                         {"unknown": 10}):
            with self.subTest(settings=settings):
                layout, card, _ = cards()
                card["query"]["lunit_thresholds"] = settings
                with self.assertRaises((DefinitionError, DisplayValidationError)):
                    validate_display(load_report_definition(yaml.safe_dump(layout)))
        layout, card, _ = cards()
        card["query"]["inputs"]["prediction"] = "lunit_binarised"
        with self.assertRaises(DisplayValidationError):
            validate_display(layout)
        with patch.object(CXRStudy.objects, "all", side_effect=AssertionError("must validate before DB read")):
            with self.assertRaises(data.AdapterError):
                data.fetch_project_rows(layout_widget=card)

    def test_policy_defaults_unchanged_and_override_precedence(self):
        base = get_project_definition().policy("lunit-defaults@1")
        self.assertIs(configure_policy(base), base)
        policy = configure_policy(base, {"default": 10, "overrides": {"pneumothorax": 95}})
        self.assertEqual(policy.findings["nodule"], 10)
        self.assertEqual(policy.findings["pneumothorax"], 95)
        self.assertEqual(base.findings["nodule"], 15)
        self.assertEqual(base.findings["pneumothorax"], 10)

    def test_strict_equality_and_missing_selected_scores(self):
        settings = {"findings": ["pneumothorax"], "default": 95}
        for score, expected in ((95, False), (95.1, True), (None, None)):
            prediction = classify_prediction({"pneumothorax": score}, project_id="prime",
                                             policy_ref="lunit-defaults@1", threshold_settings=settings)
            self.assertIs(prediction.positive, expected)
            self.assertEqual(set(prediction.findings), {"pneumothorax"})
        with self.assertRaises(InvalidPolicyConfigurationError):
            classify_prediction({}, project_id="prime", policy_ref="lunit-defaults@1",
                                threshold_settings={"default": False})

    def test_editor_catalog_exposes_cutoffs_and_fixed_references(self):
        catalog = visual.catalog()
        policy = next(p for p in catalog["policies"] if p["id"] == "lunit-defaults@1")
        self.assertEqual(policy["findings"]["nodule"], 15)
        self.assertEqual(policy["score_scale"], [0, 100])
        self.assertIn("pneumothorax_llm", {s["id"] for s in catalog["sources"]})


class CardThresholdAdapterTests(TestCase):
    def setUp(self):
        self.layout, self.all_findings, self.single = cards()
        scores = {f: 5 for f in get_project_definition().policy("lunit-defaults@1").findings}
        scores.update(pneumothorax=95, nodule=11)
        self.study = CXRStudy.objects.create(accession_no=990000001, gt_llm=1,
            pneumothorax_llm=0, lunit_binarised=0,
            procedure_start_date=datetime(2026, 10, 1, tzinfo=timezone.utc), **scores)

    def test_independent_classification_and_unchanged_stored_labels(self):
        first = data.fetch_project_rows(layout_widget=self.all_findings)[0]
        second = data.fetch_project_rows(layout_widget=self.single)[0]
        self.assertEqual((first["gt_label"], first["pred_label"]), (1, 1))
        self.assertEqual((second["gt_label"], second["pred_label"]), (0, 0))
        self.study.refresh_from_db()
        self.assertEqual((self.study.gt_llm, self.study.pneumothorax_llm, self.study.lunit_binarised), (1, 0, 0))
        self.study.nodule = None
        self.study.save(update_fields=["nodule"])
        self.assertIsNone(data.fetch_project_rows(layout_widget=self.all_findings)[0]["pred_label"])
        self.assertEqual(data.fetch_project_rows(layout_widget=self.single)[0]["pred_label"], 0)

    def test_evaluation_and_frozen_exports_carry_effective_thresholds(self):
        payload = views._evaluate(self.layout, self.single)
        self.assertNotIn("error", payload)
        self.assertEqual(payload["aggregates"]["accuracy"], 1)
        self.assertEqual(payload["lunit_thresholds"]["findings"], {"pneumothorax": 95})
        self.assertIn("pneumothorax > 95", payload["caption"])
        document = {"widgets": [{"widget_id": self.single["id"], "title": "Pneumothorax",
                                 "type": "bar", "payload": payload}]}
        vm = exports._print_view_model(document)
        self.assertIn("pneumothorax > 95", vm["widgets"][0]["policy"])
        self.assertIn("pneumothorax &gt; 95", render_to_string("report_v2/print.html", {"print": vm}))
        self.assertNotIn("pneumothorax &gt; 95", render_to_string(
            "report_v2/email.html", {"email": exports._email_view_model(document, {})}))

    def test_csv_uses_same_predictions_and_records_cutoffs(self):
        token = views._widget_context_token("synthetic_thresholds", "v1", self.single["id"])
        request = RequestFactory().get("/report/synthetic_thresholds/csv/full/",
                                      {"widget": self.single["id"], "context": token})
        request.user = SimpleNamespace(is_authenticated=True)
        with patch.object(data, "load_published_layout", return_value=("v1", self.layout)):
            response = views.report_csv(request, "synthetic_thresholds", "full")
        self.assertEqual(response.status_code, 200)
        content = response.content.decode()
        self.assertIn("# lunit_thresholds=", content)
        self.assertIn('pneumothorax"": 95', content)
        self.assertIn("990000001", content)


class CompositeGTTests(TestCase):
    def setUp(self):
        self.layout, _, self.card = cards()
        self.query = self.card["query"]
        self.query["inputs"]["ground_truth"] = "llm_findings"
        self.findings = ["consolidation", "nodule", "pleural_effusion"]
        self.query["llm_ground_truth"] = {"operator": "any", "findings": self.findings, "match_prediction": True}
        self.query["lunit_thresholds"] = {"findings": list(self.findings), "overrides": {"nodule": 60}}
        for i, (a, b, c, score) in enumerate([(1,0,0,61), (0,0,0,60), (1,1,1,75), (1,None,0,90), (0,2,0,80)]):
            CXRStudy.objects.create(accession_no=990001000+i, gt_llm=0,
                consolidation_llm=a, nodule_llm=b, pleural_effusion_llm=c,
                consolidation=0, nodule=score, pleural_effusion=0,
                procedure_start_date=datetime(2026, 10, 1, tzinfo=timezone.utc))

    def test_complete_cases_and_separate_study_level_predictions(self):
        validate_display(load_report_definition(yaml.safe_dump(self.layout)))
        for operator, expected, accuracy in [("any", [1,0,1,None,None], 1), ("all", [0,0,1,None,None], 2/3)]:
            self.query["llm_ground_truth"]["operator"] = operator
            rows = data.fetch_project_rows(layout_widget=self.card)
            self.assertEqual([r["gt_label"] for r in rows], expected)
            self.assertEqual([r["pred_label"] for r in rows], [1,0,1,1,1])
            result = views._evaluate(self.layout, self.card)
            self.assertAlmostEqual(result["aggregates"]["accuracy"], accuracy)
            self.assertEqual(result["pair_counts"], {"eligible": 5, "evaluated": 3, "excluded": 2})
        self.assertFalse(CXRStudy.objects.exclude(gt_llm=0).exists())

    def test_same_pairs_across_table_charts_and_matrix(self):
        for kind, metric in [("table", "classification_summary"), ("confusion_matrix", "confusion_matrix"),
                             ("line", "sensitivity"), ("bar", "specificity")]:
            with self.subTest(kind=kind):
                self.card["type"] = kind
                self.query["measurement"] = metric
                if kind == "line":
                    self.card["bucket"] = "month"
                else:
                    self.card.pop("bucket", None)
                result = views._evaluate(self.layout, self.card)
                self.assertEqual(result["pair_counts"]["evaluated"], 3)
                if kind == "table":
                    self.assertEqual(result["rows"][0]["tp"], 2)
                if kind == "confusion_matrix":
                    self.assertEqual(sum(map(sum, result["cells"])), 3)

    def test_snapshot_and_exports(self):
        from report_v2.field_semantics import current_settings, reconcile, validate_bindings, widget_project
        reconcile(self.card, None, current_settings())
        validate_bindings(self.card, widget_project(self.card))
        self.assertTrue({f + "_llm" for f in self.findings} <= set(self.query["field_semantics"]))
        result = views._evaluate(self.layout, self.card)
        rule = "consolidation = 1 OR nodule = 1 OR pleural effusion = 1"
        self.assertIn(rule, result["caption"])
        document = {"title": "GT", "widgets": [{"widget_id": self.card["id"], "title": "GT",
                    "type": "value", "payload": result}]}
        for kind, model in [("print", exports._print_view_model(document)),
                            ("email", exports._email_view_model(document, {}))]:
            self.assertIn(rule, render_to_string("report_v2/" + kind + ".html", {kind: model}))
        token = views._widget_context_token("synthetic_thresholds", "v1", self.card["id"])
        request = RequestFactory().get("/", {"widget": self.card["id"], "context": token})
        request.user = SimpleNamespace(is_authenticated=True)
        with patch.object(data, "load_published_layout", return_value=("v1", self.layout)):
            response = views.report_csv(request, "synthetic_thresholds", "full")
        self.assertContains(response, rule)

    def test_invalid_bindings_and_unlinked_rules(self):
        rule = self.query["llm_ground_truth"]
        for names in [[], ["nodule", "nodule"], ["unknown"], ["nodule"]]:
            rule["findings"] = names
            with self.assertRaises(DisplayValidationError):
                validate_display(self.layout)
        rule["match_prediction"] = False
        validate_display(self.layout)
        rule["findings"] = ["unknown"]
        with self.assertRaises(data.AdapterError):
            data.fetch_project_rows(layout_widget=self.card)
        del self.query["llm_ground_truth"]
        with self.assertRaises(DisplayValidationError):
            validate_display(self.layout)
