# Composite LLM ground truth

LLM findings (composite) combines stored binary labels with Any or All. Missing and nonbinary labels produce missing GT. Matching prediction links only the selected findings, leaving Lunit thresholds independent. Results are per study. The same finding need not trigger both sides.

Verified with 74 focused Django tests, 11 Chromium editor tests and 102 JavaScript tests. The [worked example](composite.png) uses synthetic data. No migration, inference or deployment. Local changes remain uncommitted under the repository boundary.
