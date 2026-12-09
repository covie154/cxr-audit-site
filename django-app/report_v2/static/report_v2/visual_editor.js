/* Copyright (C) 2026 Goh Shu Wen. AGPL-3.0-or-later. See LICENSE. */
/* Visual layout editor: the canvas is a projection of the current YAML textarea. */
(function () {
  "use strict";
  var TYPES = { heading: ["Heading", "H"], value: ["Value", "#"], text: ["Static text", "T"], divider: ["Divider", "—"],
    table: ["Table", "▦"], line: ["Line chart", "⌁"], bar: ["Bar chart", "▥"], pie: ["Pie chart", "◔"],
    confusion_matrix: ["Confusion matrix", "⊞"], boxplot: ["Box plot", "⊟"] };
  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }

  window.PrimerVisualEditor = function (root, api) {
    var canvas = root.querySelector('[data-role="visual-canvas"]');
    var textarea = root.querySelector('[data-role="yaml-textarea"]');
    if (!canvas || !textarea) { return; }
    var status = root.querySelector('[data-role="visual-status"]');
    var dialog = root.querySelector('[data-role="card-options"]');
    var form = root.querySelector('[data-role="card-options-form"]');
    var tabs = form.querySelector('[data-role="card-tabs"]');
    var visualTab = tabs.querySelector("#card-visual-tab"), yamlTab = tabs.querySelector("#card-yaml-tab");
    var activeTab = "visual";
    var currentCard;
    var addCard = root.querySelector('[data-visual-action="add-card"]');
    var undo = root.querySelector('[data-visual-action="undo"]');
    var formError = root.querySelector('[data-role="card-form-error"]');
    var layout, catalog, selected, history = [], historyText = textarea.value, typingTimer, syncTimer;
    var sequence = 0, busy = false, valid = false, writing = false, gesture;
    function field(name) { return form.elements.namedItem(name); }
    function part(name) { return form.querySelector('[data-role="' + name + '"]'); }
    function el(tag, text, cls) {
      var node = document.createElement(tag);
      if (text !== undefined) { node.textContent = text; }
      if (cls) { node.className = cls; }
      return node;
    }
    function button(text, action, cls) {
      var node = el("button", text, cls || "btn btn-outline");
      node.type = "button"; node.dataset.visualAction = action; return node;
    }
    function remember(text) {
      if (history[history.length - 1] !== text) { history.push(text); }
      if (history.length > 50) { history.shift(); }
      undo.disabled = !history.length || busy;
    }
    function finishTyping() {
      clearTimeout(typingTimer);
      if (textarea.value !== historyText) { remember(historyText); historyText = textarea.value; }
    }
    function state(message) {
      status.textContent = message || "";
      canvas.inert = busy || !valid;
      addCard.disabled = busy || !valid;
      form.inert = busy;
      canvas.classList.toggle("visual-paused", busy || !valid);
      undo.disabled = !history.length || busy;
    }
    function write(text) {
      textarea.value = text;
      historyText = text;
      writing = true;
      try { textarea.dispatchEvent(new Event("input", { bubbles: true })); }
      finally { writing = false; }
    }
    function sync() {
      var text = textarea.value, request = ++sequence;
      valid = false; state("Checking layout…");
      return api.post(root.dataset.visualUrl).then(function (result) {
        if (request !== sequence || text !== textarea.value) { return; }
        if (result.status >= 400) {
          state("Visual editing paused. Correct the YAML: " + (result.data.errors || ["Layout could not load."]).join(" "));
          return;
        }
        layout = result.data.layout; catalog = result.data.catalog; valid = true;
        render(); state();
      }).catch(function () { if (request === sequence) { state("Layout could not load. Try switching to Visual editor again."); } });
    }
    function mutate(operation, previewOnly) {
      if (busy || !valid) { return Promise.resolve(false); }
      finishTyping();
      var before = textarea.value, request = ++sequence, optionDraft = dialog.open ? selected : null;
      busy = true; state("Updating card…"); formError.textContent = "";
      return api.post(root.dataset.visualUrl, { operation: JSON.stringify(operation) }).then(function (result) {
        if (request !== sequence || before !== textarea.value || (optionDraft && (!dialog.open || optionDraft !== selected))) { return false; }
        if (result.status >= 400) {
          formError.textContent = (result.data.errors || ["Card could not be updated."]).join(" ");
          if (dialog.open) { formError.focus(); }
          state(formError.textContent); return false;
        }
        if (previewOnly) {
          var cards = result.data.layout.sections.find(function (s) { return s.id === operation.section_id; }).widgets;
          var previousIds = layout.sections.flatMap(function (section) { return section.widgets.map(function (card) { return card.id; }); });
          var id = operation.action === "add" ? cards.find(function (card) { return previousIds.indexOf(card.id) < 0; }).id : operation.widget_id;
          api.preview({ yaml_text: result.data.yaml_text, widget_id: id });
        } else {
          if (before !== result.data.yaml_text) { remember(before); write(result.data.yaml_text); }
          layout = result.data.layout; catalog = result.data.catalog; valid = true; render();
        }
        return true;
      }).catch(function () { formError.textContent = "Card could not be updated. Try again."; state(formError.textContent); return false; })
        .finally(function () { busy = false; state(formError.textContent); });
    }
    function render() {
      canvas.replaceChildren();
      layout.sections.forEach(function (section) {
        var container = el("section", undefined, "visual-section"); container.dataset.sectionId = section.id;
        var grid = el("div", undefined, "visual-grid");
        grid.style.setProperty("--visual-row-height", layout.grid.row_height_px + "px");
        section.widgets.forEach(function (card) {
          var node = el("article", undefined, "visual-card"); node.tabIndex = 0; node.dataset.widgetId = card.id; node.dataset.type = card.type;
          node.style.gridColumn = "span " + card.layout.width;
          node.style.gridRow = "span " + card.layout.height;
          var heading = el("header", undefined, "visual-card-header");
          var handle = button("⠿", "move", "visual-move"); handle.setAttribute("aria-label", "Move " + card.title);
          heading.append(handle, el("h4", card.title)); node.appendChild(heading);
          if (card.type === "text") { node.appendChild(el("p", card.text, "visual-text")); }
          else if (card.type === "divider") { node.appendChild(el("hr")); }
          else if (card.type !== "heading") { node.appendChild(el("span", TYPES[card.type][1], "visual-icon")); node.appendChild(el("p", TYPES[card.type][0], "editor-help")); }
          var actions = el("div", undefined, "visual-card-actions");
          actions.append(button("Edit", "edit"), button("Preview", "preview")); node.appendChild(actions);
          var resize = button("◢", "resize", "visual-resize"); resize.setAttribute("aria-label", "Resize " + card.title); node.appendChild(resize);
          node.addEventListener("click", function (event) {
            if (busy || !valid) { return; }
            currentCard = card.id;
            canvas.querySelectorAll(".visual-selected").forEach(function (item) { item.classList.remove("visual-selected"); });
            node.classList.toggle("visual-selected", true);
            var action = event.target.closest("[data-visual-action]");
            if (!action) { return; }
            if (action.dataset.visualAction === "edit") { openOptions(section, card); }
            if (action.dataset.visualAction === "preview") { api.preview({ widget_id: card.id }); }
          });
          handle.addEventListener("pointerdown", function (event) { startGesture(event, section, card, node, grid, "move"); });
          resize.addEventListener("pointerdown", function (event) { startGesture(event, section, card, node, grid, "resize"); });
          grid.appendChild(node);
        });
        container.appendChild(grid); canvas.appendChild(container);
      });
    }
    function choices(select, values, value, empty) {
      select.replaceChildren(); if (empty !== undefined) { select.appendChild(new Option(empty, "")); }
      values.forEach(function (item) { select.appendChild(new Option(item.label, item.id)); });
      select.value = value || "";
      if (select.selectedIndex < 0 && select.options.length) { select.selectedIndex = 0; }
    }
    function checks(role, values, chosen, prefix) {
      var box = form.querySelector('[data-role="' + role + '"]');
      box.querySelectorAll("label").forEach(function (label) { label.remove(); });
      values.forEach(function (item) {
        var label = el("label", undefined, "card-check"), input = el("input"); input.type = "checkbox";
        input.name = prefix; input.value = item.id; input.checked = chosen.indexOf(item.id) >= 0;
        label.append(input, document.createTextNode(item.label)); box.appendChild(label);
      });
    }
    function checked(name) { return Array.from(form.querySelectorAll('input[name="' + name + '"]:checked'), function (node) { return node.value; }); }
    function measurement() { return catalog.measurements.find(function (m) { return m.id === field("measurement").value; }); }
    function displayFields(selector, shown) { form.querySelectorAll(selector).forEach(function (node) { node.hidden = !shown; }); }
    function refreshGuide(reset) {
      var type = field("type").value, original = selected.card || {}, query = original.query || {}, m;
      var dynamic = type !== "text" && type !== "divider" && type !== "heading";
      part("table-picker").hidden = type !== "table";
      displayFields("[data-dynamic]", dynamic); displayFields("[data-text]", type === "text");
      displayFields("[data-line]", type === "line"); displayFields("[data-pie]", type === "pie");
      displayFields("[data-y-axis]", type === "line" || type === "bar");
      ["y_min", "y_max"].forEach(function (key) { field(key).disabled = type !== "line" && type !== "bar"; });
      displayFields("[data-box]", type === "boxplot"); displayFields("[data-matrix]", type === "confusion_matrix");
      form.querySelectorAll('[data-role="source-options"] select').forEach(function (node) { node.disabled = !dynamic; });
      if (!dynamic) { return; }
      if (reset) {
        choices(field("measurement"), catalog.measurements.filter(function (item) { return item.displays.indexOf(type) >= 0; }), query.measurement);
      }
      m = measurement();
      var preset = m && (m.id === "paired_reference_comparison" ? "reference_agreement" : m.id);
      choices(field("table_choice"), catalog.table_presets, preset, "Other table measurements");
      form.querySelector('[data-role="measure-description"]').textContent = m ? m.description : "No compatible measurement.";
      var sources = form.querySelector('[data-role="source-options"]');
      var previous = {}, polarities = {};
      sources.querySelectorAll("select[data-role]").forEach(function (node) { previous[node.dataset.role] = node.value; });
      sources.querySelectorAll("select[data-polarity]").forEach(function (node) { polarities[node.dataset.polarity] = node.value; });
      sources.replaceChildren();
      if (!m) { return; }
      Object.keys(Object.assign({}, m.inputs, m.optional_inputs)).forEach(function (role) {
        var kind = m.inputs[role] || m.optional_inputs[role], label = el("label", role.replace(/_/g, " "));
        var select = el("select"); select.dataset.role = role;
        var binary = ["ground_truth", "prediction", "alternative_reference"].includes(role);
        choices(select, catalog.sources.filter(function (source) {
          return (source.kind === kind && (!binary || source.binary)) ||
            (m.id === "numeric_distribution" && role === "value" && source.kind === "duration") ||
            (role === "prediction" && source.kind === "score" && source.range && source.unit === "0-100");
        }),
          Object.hasOwn(previous, role) ? previous[role] : sourceId((query.inputs || {})[role]), m.inputs[role] ? "Choose a data source" : "None");
        select.required = !!m.inputs[role]; label.appendChild(select); sources.appendChild(label);
        if (binary) {
          var positive = el("label", role.replace(/_/g, " ") + " positive class"), classes = el("select");
          classes.dataset.polarity = role;
          positive.appendChild(classes); sources.appendChild(positive);
          var stored = (query.positive_classes || {})[role];
          choices(classes, [{ id: "1", label: "Label 1" }, { id: "0", label: "Label 0" }],
            polarities[role] || (stored === undefined ? "" : String(stored)), "Project default (label 1)");
        }
      });
      var controls = original.controls || {};
      checks("filter-options", catalog.dimensions, controls.filters || [], "filters");
      checks("comparison-options", m.comparison ? catalog.dimensions : [], controls.compare_by || [], "comparison");
      choices(field("default_group"), catalog.dimensions.filter(function (d) { return checked("comparison").indexOf(d.id) >= 0; }), original.default_compare_by, "None");
      field("ci").disabled = ["accuracy", "sensitivity", "specificity"].indexOf(m.id) < 0;
      if (field("ci").disabled) { field("ci").checked = false; }
      var savedColumns = query.measurement === m.id && original.columns?.length ? original.columns : m.columns;
      checks("column-options", asOptions(m.columns), savedColumns, "columns");
      form.querySelector('[data-role="column-options"]').hidden = type !== "table";
      form.querySelector('[data-role="benchmark-options"]').hidden = ["value", "line", "bar", "boxplot"].indexOf(type) < 0;
    }
    function asOptions(ids) {
      return ids.map(function (id) { return { id: id, label: id.replace(/_/g, " ") }; });
    }
    function analysisInput(parent, key, title, current, items, empty) {
      var label = el("label", title);
      var control = el(items ? "select" : "input"); control.dataset.analysis = key;
      control.setAttribute("aria-label", title);
      if (items) { choices(control, items, current, empty); }
      else { control.value = current ?? ""; }
      label.appendChild(control); parent.appendChild(label);
      return control;
    }
    function analysisValue(parent, key) { return parent.querySelector('[data-analysis="' + key + '"]').value; }
    function analysisSection(parent, name, title) {
      var section = el("fieldset"); section.dataset.analysisGroup = name;
      section.appendChild(el("legend", title)); parent.appendChild(section);
      return section;
    }
    function analysisRow(parent, kind, removable) {
      var row = el("div", undefined, "card-analysis-row"); row.dataset.analysisRow = kind;
      parent.appendChild(row);
      if (removable) {
        var remove = button("Remove", "remove-analysis", "btn btn-outline");
        row.appendChild(remove); remove.addEventListener("click", function () { row.remove(); updateMapping(); });
      }
      return row;
    }
    function analysisRows(kind) { return Array.from(part("card-analysis").querySelectorAll('[data-analysis-row="' + kind + '"]')); }
    function analysisButton(parent, title, onClick) {
      var add = button(title, "add-analysis", "btn btn-outline");
      add.addEventListener("click", onClick); parent.appendChild(add);
    }
    function groupIds() {
      return analysisRows("group").map(function (row) { return analysisValue(row, "id"); }).filter(Boolean);
    }
    function resultIds() {
      if (measurement().id === "study_list") {
        var ids = ["accession", "event_date", "site", "gt_label", "pred_label"];
        part("source-options").querySelectorAll("select").forEach(function (select) {
          var source = catalog.sources.find(function (s) { return s.id === select.value; });
          if (source && (source.range || select.dataset.role === "ground_truth")) { ids.push(source.id); }
        });
        return [...new Set(ids)];
      }
      if (measurement().id === "cross_tab") { return groupIds().slice(0, 1); }
      return groupIds().concat(analysisRows("measure").map(function (row) { return analysisValue(row, "id"); }).filter(Boolean));
    }
    function updateMapping() {
      var parent = part("card-analysis");
      var current = measurement();
      if (!current || !["study_list", "grouped_summary", "cross_tab"].includes(current.id)) { return; }
      var groups = groupIds(), fields = resultIds();
      parent.querySelectorAll('[data-analysis="column"],[data-analysis="sort"]').forEach(function (control) {
        choices(control, asOptions(fields), control.value, "Default");
      });
      var x = parent.querySelector('[data-analysis="x"]');
      if (!x) { return; }
      var split = parent.querySelector('[data-analysis="split"]'), y = parent.querySelector('[data-analysis="y"]');
      var selected = Array.from(y.selectedOptions, function (option) { return option.value; });
      choices(x, asOptions(groups), x.value || groups[0], "Choose a dimension");
      choices(split, asOptions(groups.filter(function (group) { return group !== x.value; })), split.value, "None");
      choices(y, asOptions(fields.filter(function (id) { return !groups.includes(id); })));
      Array.from(y.options).forEach(function (option, index) {
        option.selected = selected.includes(option.value) || (!selected.length && index === 0);
      });
    }
    function measureRow(parent, measure, removable) {
      var row = analysisRow(parent, "measure", removable), condition = measure.condition || {};
      analysisInput(row, "id", "Output ID", measure.id);
      analysisInput(row, "label", "Measure label", measure.label);
      var op = analysisInput(row, "op", "Statistic", measure.op,
        asOptions(["count", "distinct_count", "mean", "median", "q1", "q3", "percent", "sensitivity", "specificity"]));
      var source = analysisInput(row, "source", "Measure source", measure.source, [], "Choose a source");
      var missing = analysisInput(row, "missing", "Missing values", measure.missing, asOptions(["exclude", "zero", "include"]));
      var comparator = analysisInput(row, "operator", "Condition operator", condition.operator || "lte", asOptions(["lte", "lt", "gte", "gt", "eq"]));
      var cutoff = analysisInput(row, "value", "Condition value", condition.value); cutoff.type = "number"; cutoff.step = "any";
      var denominator = analysisInput(row, "denominator", "Percent denominator", condition.denominator || "recorded",
        [{id:"recorded",label:"Studies with a recorded value"},{id:"eligible",label:"All eligible studies"}]);
      function update() {
        var numeric = ["mean", "median", "q1", "q3", "percent"].includes(op.value);
        var distinct = op.value === "distinct_count";
        source.parentNode.hidden = !numeric && !distinct;
        choices(source, catalog.sources.filter(function (s) {
          return numeric ? ["score", "duration"].includes(s.kind) : s.kind !== "text";
        }), source.value || measure.source, "Choose a source");
        missing.parentNode.hidden = !distinct && (!numeric || op.value === "percent");
        choices(missing, asOptions(["exclude", distinct ? "include" : "zero"]), missing.value || measure.missing || "exclude");
        [comparator, cutoff, denominator].forEach(function (control) { control.parentNode.hidden = op.value !== "percent"; });
      }
      op.addEventListener("change", update); update();
    }
    function populateAnalysis(card) {
      var mount = part("card-analysis"), m = measurement(), type = field("type").value;
      mount.replaceChildren();
      if (!m || ["text","heading","divider"].includes(type)) { return; }
      var q = card.query || {}, d = card.display || {};
      var list = m.id === "study_list", summary = m.id === "grouped_summary", cross = m.id === "cross_tab";
      if (list) {
        analysisInput(mount, "study_list", "Studies to show", q.study_list || "all", asOptions(["all", "false_positives", "false_negatives"]));
      }
      var distribution = m.id === "numeric_distribution";
      if (summary || cross || distribution) {
        var dimensions = analysisSection(mount, "dimensions", "Group by");
        var groups = q.group_by || (type === "line" ? ["month"] : (type !== "table" ? ["site"] : []));
        for (var index = 0; index < (distribution ? 1 : cross ? 2 : 4); index++) {
          var row = analysisRow(dimensions, "group");
          analysisInput(row, "id", cross ? (index ? "Columns" : "Rows") : "Grouping dimension " + (index + 1),
            groups[index], distribution ? catalog.dimensions : catalog.dimensions.concat(catalog.date_dimensions), "None");
        }
        if (cross) {
          analysisInput(mount, "normalization", "Cell normalization", (q.cross_tab || {}).normalization || "count",
            [{id:"count",label:"Raw values"},{id:"row",label:"Percent within row"},{id:"column",label:"Percent within column"}]);
        }
      }
      if (summary || cross) {
        var measures = analysisSection(mount, "measures", "Measures");
        (q.measures || [{id:"n",label:"Study volume",op:"count",missing:"exclude"}]).forEach(function (measure) {
          measureRow(measures, measure, !cross);
        });
        if (!cross) {
          function measureIds() {
            return new Set(analysisRows("measure").map(function (row) { return analysisValue(row,"id"); }));
          }
          analysisButton(measures, "Add turnaround measures", function () {
            var used = measureIds();
            var source = "time_end_to_end";
            if (!used.has("median_turnaround")) {
              measureRow(measures, {id:"median_turnaround",label:"Median end-to-end time",op:"median",source,missing:"exclude"}, true);
            }
            if (!used.has("within_24h")) {
              measureRow(measures, {id:"within_24h",label:"Within 24 hours",op:"percent",source,missing:"exclude",
                condition:{operator:"lte",value:86400,denominator:"recorded"}}, true);
            }
            updateMapping();
          });
          analysisButton(measures, "Add measure", function () {
            var used = measureIds();
            var next = 1;
            while (used.has("measure_" + next)) { next++; }
            measureRow(measures, {id:"measure_" + next,label:"Study count",op:"count",missing:"exclude"}, true); updateMapping();
          });
        }
      }
      if (summary && type !== "table") {
        var encoding = d.chart || {}, mapping = analysisSection(mount, "mapping", "Chart mapping");
        var groupOptions = asOptions(groupIds());
        analysisInput(mapping, "x", "X or category", encoding.x || groupIds()[0], groupOptions, "Choose a dimension");
        analysisInput(mapping, "split", "Split by", encoding.split, groupOptions, "None");
        var y = analysisInput(mapping, "y", "Y or value", "", asOptions(resultIds().filter(function (id) { return !groupIds().includes(id); })));
        y.multiple = type !== "pie"; y.size = type === "pie" ? 1 : 4;
        Array.from(y.options).forEach(function (option, index) {
          option.selected = encoding.y ? encoding.y.includes(option.value) : index === 0;
        });
        if (type === "bar") {
          var stacking = analysisInput(mapping, "stack", "Stack compatible bars", ""); stacking.type = "checkbox"; stacking.checked = !!encoding.stack;
        }
      }
      if ((summary || cross || list) && type === "table") {
        var columns = analysisSection(mount, "columns", "Table display");
        function addColumn(column) {
          var row = analysisRow(columns, "column", true);
          analysisInput(row, "column", "Output field", column.id, asOptions(resultIds()), "Choose a field");
          analysisInput(row, "label", "Display label", column.label);
          analysisInput(row, "unit", "Unit label", column.unit);
          var precision = analysisInput(row, "precision", "Decimal places", column.precision);
          precision.type = "number"; precision.min = 0; precision.max = 8;
          analysisButton(row, "Move up", function () {
            if (row.previousElementSibling?.dataset.analysisRow === "column") { row.previousElementSibling.before(row); }
          });
        }
        (d.columns || []).forEach(addColumn);
        if (!cross) { analysisButton(columns, "Add column", function () { addColumn({}); }); }
        analysisInput(columns, "sort", "Sort by", (d.sort || {}).id, asOptions(resultIds()), "Default");
        analysisInput(columns, "order", "Sort direction", (d.sort || {}).order || "asc",
          [{id:"asc",label:"Ascending"},{id:"desc",label:"Descending"}]);
      }
      var fixed = analysisSection(mount, "fixed", "Fixed population restrictions");
      function addFixed(key, values) {
        var row = analysisRow(fixed, "fixed", true);
        analysisInput(row, "key", "Dimension", key, catalog.dimensions, "Choose a dimension");
        analysisInput(row, "values", "Allowed values (comma separated)", values.join(", "));
      }
      Object.entries(q.fixed_filters || {}).forEach(function (entry) { addFixed(entry[0], entry[1]); });
      analysisButton(fixed, "Add restriction", function () { addFixed("", []); });
    }
    function saveAnalysis(card) {
      var mount = part("card-analysis"), q = card.query, type = card.type, id = q.measurement;
      var typed = ["grouped_summary", "cross_tab"].includes(id), list = id === "study_list";
      delete q.fixed_filters;
      var fixed = analysisRows("fixed").map(function (row) {
        return [analysisValue(row, "key"), analysisValue(row, "values").split(",").map(function (value) { return value.trim(); }).filter(Boolean)];
      });
      if (fixed.length) { q.fixed_filters = Object.fromEntries(fixed); }
      ["group_by", "measures", "cross_tab", "study_list", "named_discordance"].forEach(function (key) { delete q[key]; });
      if (id === "paired_reference_comparison") { q.named_discordance = true; }
      if (id === "numeric_distribution" && groupIds().length) { q.group_by = groupIds(); }
      if (!typed && !list) { return; }
      if (list) { q.study_list = analysisValue(mount, "study_list"); }
      if (typed) {
        q.group_by = groupIds();
        q.measures = analysisRows("measure").map(function (row) {
          var measure = {id:analysisValue(row,"id"),label:analysisValue(row,"label"),op:analysisValue(row,"op"),missing:analysisValue(row,"missing")};
          if (!["count","sensitivity","specificity"].includes(measure.op)) { measure.source = analysisValue(row, "source"); }
          if (measure.op === "percent") {
            var value = analysisValue(row,"value");
            measure.condition = {operator:analysisValue(row,"operator"),value:value === "" ? null : Number(value),denominator:analysisValue(row,"denominator")};
          }
          return measure;
        });
        if (id === "cross_tab") { q.cross_tab = {normalization: analysisValue(mount,"normalization")}; }
      }
      card.display = {};
      delete card.columns;
      if (type === "table") {
        var columns = analysisRows("column").map(function (row) {
          var column = {id:analysisValue(row,"column")};
          ["label","unit","precision"].forEach(function (key) {
            var value = analysisValue(row,key);
            if (value !== "") { column[key] = key === "precision" ? Number(value) : value; }
          });
          return column;
        });
        if (columns.length) { card.display.columns = columns; }
        if (analysisValue(mount,"sort")) { card.display.sort = {id:analysisValue(mount,"sort"),order:analysisValue(mount,"order")}; }
      } else {
        var mapping = {x:analysisValue(mount,"x"),y:Array.from(mount.querySelector('[data-analysis="y"]').selectedOptions, function (option) { return option.value; })};
        if (analysisValue(mount,"split")) { mapping.split = analysisValue(mount,"split"); }
        var stack = mount.querySelector('[data-analysis="stack"]');
        if (stack && stack.checked) { mapping.stack = true; }
        card.display.chart = mapping;
        delete card.bucket;
      }
      if (!Object.keys(card.display).length) { delete card.display; }
    }
    function sourceId(binding) { return binding && typeof binding === "object" ? binding.source : binding; }
    function scalarGuide() {
      var prediction = form.querySelector('select[data-role="prediction"]');
      var source = prediction && catalog.sources.find(function (item) { return item.id === prediction.value && item.range; });
      var panel = form.querySelector('[data-role="scalar-prediction"]');
      panel.hidden = !source || form.querySelector('[data-role="source-options"]').hidden;
      field("score_cutoff").disabled = panel.hidden;
      if (source) {
        field("score_cutoff").min = source.range[0]; field("score_cutoff").max = source.range[1];
        panel.querySelector('[data-role="score-unit"]').textContent = "(" + source.unit + ")";
      }
      field("policy").disabled = !panel.hidden;
    }
    function thresholdGuide(settings) {
      scalarGuide();
      part("source-options").querySelectorAll("select[data-polarity]").forEach(function (select) {
        var role = part("source-options").querySelector('select[data-role="' + select.dataset.polarity + '"]');
        select.disabled = !catalog.sources.some(function (source) {
          return source.id === role.value && source.binary && source.id !== "lunit_findings";
        });
        select.parentNode.hidden = select.disabled;
      });
      var box = form.querySelector('[data-role="lunit-threshold-options"]');
      var usesLunit = Array.from(form.querySelectorAll('[data-role="source-options"] select')).some(function (node) { return node.value === "lunit_findings"; });
      var policy = catalog.policies.find(function (p) { return p.id === field("policy").value; });
      box.hidden = !usesLunit || !policy;
      box.querySelectorAll("input").forEach(function (node) {
        node.disabled = box.hidden || (node.dataset.finding && checked("lunit_findings").indexOf(node.dataset.finding) < 0);
      });
      if (settings === undefined) { return; }
      settings = settings || {};
      field("lunit_default").value = settings.default === undefined ? "" : settings.default;
      var list = form.querySelector('[data-role="lunit-finding-options"]'); list.replaceChildren();
      if (!policy) { return; }
      Object.keys(policy.findings).forEach(function (finding) {
        var row = el("div", undefined, "card-size-fields"), label = el("label", undefined, "card-check");
        var include = el("input"); include.type = "checkbox"; include.name = "lunit_findings"; include.value = finding;
        include.checked = !settings.findings || settings.findings.indexOf(finding) >= 0;
        label.append(include, document.createTextNode(finding.replace(/_/g, " ")));
        var overrideLabel = el("label", "Cutoff override"), cutoff = el("input"); cutoff.type = "number";
        cutoff.min = policy.score_scale[0]; cutoff.max = policy.score_scale[1]; cutoff.step = "any";
        cutoff.dataset.finding = finding; cutoff.placeholder = "Use default cutoff or policy (" + policy.findings[finding] + ")";
        cutoff.value = (settings.overrides || {})[finding] === undefined ? "" : settings.overrides[finding];
        cutoff.disabled = box.hidden || !include.checked;
        include.addEventListener("change", function () { cutoff.disabled = !include.checked; });
        overrideLabel.appendChild(cutoff); row.append(label, overrideLabel); list.appendChild(row);
      });
    }
    function addTarget(target) {
      var row = el("div", undefined, "card-target-row");
      var label = el("input"), value = el("input"), remove = button("Remove", "remove-target");
      label.placeholder = "Target name"; label.setAttribute("aria-label", "Target name"); label.value = target.label || "";
      value.type = "number"; value.step = "any"; value.setAttribute("aria-label", "Target value"); value.value = target.value === undefined ? "" : target.value;
      row.append(label, value, remove); row.dataset.unit = target.unit || "";
      remove.addEventListener("click", function () { row.remove(); });
      form.querySelector('[data-role="benchmark-list"]').appendChild(row);
    }
    function openOptions(section, card, type) {
      selected = { section: section, card: card ? clone(card) : null, text: textarea.value };
      tabs.hidden = !card;
      setTab("visual");
      populate(card, type);
      root.querySelector("#cardOptionsTitle").textContent = card ? "Edit card" : "Add card";
      dialog.showModal();
    }
    function populate(card, type) {
      var yamlText = field("card_yaml").value;
      form.reset(); formError.textContent = "";
      field("card_yaml").value = yamlText;
      form.querySelector('[data-role="source-options"]').replaceChildren();
      var current = card || {}, query = current.query || {}, size = current.layout || { width: catalog.presets[type][0], height: catalog.presets[type][1] };
      choices(field("type"), Object.keys(TYPES).map(function (id) { return { id: id, label: TYPES[id][0] }; }), current.type || type);
      field("title").value = current.title || TYPES[type][0]; field("text").value = current.text || "";
      field("width").value = size.width; field("height").value = size.height;
      field("start").value = (current.window || {}).start || "M"; field("end").value = (current.window || {}).end || "D";
      field("bucket").value = current.bucket || "week"; field("export").value = current.export || "summary";
      field("ci").checked = !!(current.ci || {}).enabled;
      ["y_min", "y_max"].forEach(function (key) { field(key).value = (current.options || {})[key] ?? ""; });
      field("donut").checked = !!(current.options || {}).donut;
      field("whiskers").value = (current.options || {}).whiskers || "tukey";
      field("normalization").value = (current.options || {}).normalization || "count";
      choices(field("cohort"), catalog.cohorts, query.cohort, "All eligible records");
      choices(field("policy"), catalog.policies, query.threshold_policy, "None (label predictions)");
      var transform = ((query.inputs || {}).prediction || {}).transform || {};
      field("score_operator").value = transform.operator || "gte";
      field("score_cutoff").value = transform.value ?? "";
      refreshGuide(true);
      thresholdGuide(query.lunit_thresholds || {});
      populateAnalysis(current);
      form.querySelector('[data-role="benchmark-list"]').replaceChildren(); (current.benchmarks || []).forEach(addTarget);
      var deleting = form.querySelector('[data-visual-action="delete-card"]'); deleting.hidden = !card; deleting.disabled = selected.section.widgets.length === 1;
    }
    function candidate() {
      var card = clone(selected.card || {}), type = field("type").value;
      card.title = field("title").value.trim(); card.type = type;
      card.layout = { width: Number(field("width").value), height: Number(field("height").value) };
      if (type === "text" || type === "divider" || type === "heading") {
        Object.keys(card).forEach(function (key) { if (["id", "title", "type", "layout"].indexOf(key) < 0) { delete card[key]; } });
        if (type === "text") { card.text = field("text").value; }
        return card;
      }
      delete card.text;
      var m = measurement(), oldQuery = card.query || {};
      card.query = Object.assign({}, oldQuery, { measurement: m.id, inputs: {} });
      part("source-options").querySelectorAll("select[data-role]").forEach(function (node) {
        if (node.value) { card.query.inputs[node.dataset.role] = node.value; }
      });
      var positiveClasses = {};
      part("source-options").querySelectorAll("select[data-polarity]").forEach(function (node) {
        if (!node.disabled && node.value !== "") { positiveClasses[node.dataset.polarity] = Number(node.value); }
      });
      delete card.query.positive_classes;
      if (Object.keys(positiveClasses).length) { card.query.positive_classes = positiveClasses; }
      [ ["cohort", "cohort"], ["threshold_policy", "policy"] ].forEach(function (pair) { if (field(pair[1]).value) { card.query[pair[0]] = field(pair[1]).value; } else { delete card.query[pair[0]]; } });
      if (!field("score_cutoff").disabled) {
        var previousBinding = oldQuery.inputs && oldQuery.inputs.prediction;
        card.query.inputs.prediction = {
          source: card.query.inputs.prediction,
          transform: Object.assign({}, previousBinding && previousBinding.transform, {
            type: "threshold", operator: field("score_operator").value,
            value: field("score_cutoff").value === "" ? null : field("score_cutoff").valueAsNumber,
          }),
        };
        delete card.query.threshold_policy;
      }
      delete card.query.field_semantics;
      delete card.query.lunit_thresholds;
      if (!form.querySelector('[data-role="lunit-threshold-options"]').hidden) {
        var findings = checked("lunit_findings"), settings = {}, overrides = {};
        if (!findings.length) { throw new Error("Include at least one Lunit finding."); }
        var policy = catalog.policies.find(function (p) { return p.id === field("policy").value; });
        if (findings.length !== Object.keys(policy.findings).length) { settings.findings = findings; }
        if (field("lunit_default").value !== "") { settings.default = Number(field("lunit_default").value); }
        form.querySelectorAll('[data-finding]').forEach(function (node) {
          if (!node.disabled && node.value !== "") { overrides[node.dataset.finding] = Number(node.value); }
        });
        if (Object.keys(overrides).length) { settings.overrides = overrides; }
        if (Object.keys(settings).length) { card.query.lunit_thresholds = settings; }
      }
      card.window = { start: normalizeWindow(field("start")), end: normalizeWindow(field("end")) };
      card.controls = Object.assign({}, card.controls, { date_range: (card.controls || {}).date_range ?? true,
        filters: checked("filters"), compare_by: checked("comparison") });
      delete card.default_compare_by; if (field("default_group").value) { card.default_compare_by = field("default_group").value; }
      card.ci = field("ci").checked ? { enabled: true, method: "wilson" } : { enabled: false };
      card.export = field("export").value;
      delete card.bucket; if (type === "line") { card.bucket = field("bucket").value; }
      var columns = type === "table" ? checked("columns") : [];
      if (type === "table" && m.columns.length && !columns.length) { throw new Error("Include at least one table column."); }
      var kept = (card.columns || []).filter(function (column) { return columns.includes(column); });
      columns.forEach(function (column, index) {
        if (kept.includes(column)) { return; }
        // Insert before the next selected column in catalog order, preserving saved order.
        var next = columns.slice(index + 1).find(function (following) { return kept.includes(following); });
        kept.splice(next === undefined ? kept.length : kept.indexOf(next), 0, column);
      });
      delete card.columns;
      if (kept.length) { card.columns = kept; }
      delete card.options;
      if (type === "line" || type === "bar") {
        const bounds = {};
        for (const key of ["y_min", "y_max"]) {
          if (field(key).value !== "") { bounds[key] = field(key).valueAsNumber; }
        }
        if (bounds.y_min >= bounds.y_max) { throw new Error("The Y-axis minimum must be less than the maximum."); }
        if (Object.keys(bounds).length) { card.options = bounds; }
      }
      if (type === "pie") { card.options = { donut: field("donut").checked }; }
      if (type === "boxplot") { card.options = { whiskers: field("whiskers").value }; }
      if (type === "confusion_matrix") { card.options = { normalization: field("normalization").value }; }
      delete card.benchmarks;
      if (["value", "line", "bar", "boxplot"].indexOf(type) >= 0) {
        var targets = Array.from(form.querySelectorAll(".card-target-row"), function (row) {
          var inputs = row.querySelectorAll("input");
          if (!inputs[0].value.trim() || !inputs[1].value || !Number.isFinite(Number(inputs[1].value))) { throw new Error("Give each target a name and finite value."); }
          return { label: inputs[0].value.trim(), value: Number(inputs[1].value), unit: row.dataset.unit || Object.values(m.units)[0] };
        });
        if (targets.length) { card.benchmarks = targets; }
      }
      saveAnalysis(card);
      return card;
    }
    function setTab(tab) {
      activeTab = tab;
      [visualTab, yamlTab].forEach(function (button, index) {
        var active = tab === (index ? "yaml" : "visual");
        button.setAttribute("aria-selected", String(active));
        button.tabIndex = active ? 0 : -1;
        form.querySelector("#" + button.getAttribute("aria-controls")).hidden = !active;
      });
    }
    function cardOperation() {
      return { action: selected.card ? "edit" : "add", section_id: selected.section.id,
        widget_id: selected.card ? selected.card.id : "", index: selected.index,
        preserve_document: selected.preserveDocument || activeTab === "yaml" };
    }
    function changeTab(tab) {
      if (activeTab === tab || busy || !selected.card) { return; }
      var operation;
      try {
        operation = tab === "yaml" ? { action: "card_to_yaml", card: candidate() }
          : Object.assign(cardOperation(), { card_yaml: field("card_yaml").value, project_card: true });
      } catch (error) { formError.textContent = error.message; formError.focus(); return; }
      var draft = selected;
      busy = true; formError.textContent = "";
      return api.post(root.dataset.visualUrl, { operation: JSON.stringify(operation) }).then(function (result) {
        if (!dialog.open || draft !== selected) { return; }
        if (result.status >= 400) { throw new Error((result.data.errors || ["Unable to switch tabs."]).join(" ")); }
        if (tab === "yaml") { field("card_yaml").value = result.data.card_yaml; }
        else {
          selected.card = result.data.card;
          selected.preserveDocument = true;
          populate(selected.card, selected.card.type);
        }
        setTab(tab);
        (tab === "yaml" ? yamlTab : visualTab).focus();
      }).catch(function (error) {
        if (dialog.open && draft === selected) { formError.textContent = error.message; formError.focus(); }
      }).finally(function () { busy = false; state(formError.textContent); });
    }
    tabs.addEventListener("click", function (event) {
      if (event.target.role === "tab") { changeTab(event.target === yamlTab ? "yaml" : "visual"); }
    });
    tabs.addEventListener("keydown", function (event) {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { return; }
      event.preventDefault();
      changeTab(event.key === "Home" ? "visual" : event.key === "End" || activeTab === "visual" ? "yaml" : "visual");
    });
    function submit(previewOnly) {
      if (busy || !valid) { formError.textContent = "Wait for the layout to finish updating, then try again."; return; }
      if (activeTab === "visual" && !form.reportValidity()) { return; }
      if (selected.text !== textarea.value) { formError.textContent = "The draft changed. Cancel and reopen this card to use its latest settings."; return; }
      var operation = cardOperation();
      try {
        if (activeTab === "yaml") { operation.card_yaml = field("card_yaml").value; }
        else { operation.card = candidate(); }
      } catch (error) { formError.textContent = error.message; formError.focus(); return; }
      return mutate(operation, previewOnly).then(function (success) { if (success && !previewOnly) { dialog.close(); } });
    }
    function startGesture(event, section, card, node, grid, action) {
      if (event.button !== 0 || busy || !valid || window.matchMedia("(max-width: 700px)").matches) { return; }
      event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
      gesture = { section: section, card: card, node: node, grid: grid, action: action,
        x: event.clientX, y: event.clientY, index: section.widgets.indexOf(card), size: clone(card.layout), changed: false };
      node.classList.add("visual-dragging");
    }
    root.addEventListener("pointermove", function (event) {
      if (!gesture) { return; }
      var g = gesture;
      if (g.action === "resize") {
        var gap = parseFloat(window.getComputedStyle(g.grid).columnGap) || 12;
        var column = (g.grid.getBoundingClientRect().width + gap) / 12;
        g.size = { width: clamp(g.card.layout.width + Math.round((event.clientX - g.x) / column), 1, 12),
          height: clamp(g.card.layout.height + Math.round((event.clientY - g.y) / (layout.grid.row_height_px + gap)), 1, 30) };
        g.node.style.gridColumn = "span " + g.size.width; g.node.style.gridRow = "span " + g.size.height;
        g.changed = g.size.width !== g.card.layout.width || g.size.height !== g.card.layout.height;
      } else {
        var viewport = canvas.closest(".editor-visual"), bounds = viewport.getBoundingClientRect();
        if (event.clientY > bounds.bottom - 40) { viewport.scrollTop += 20; }
        else if (event.clientY < bounds.top + 40) { viewport.scrollTop -= 20; }
        g.grid.querySelectorAll(".visual-drop-before,.visual-drop-after").forEach(function (node) { node.classList.remove("visual-drop-before", "visual-drop-after"); });
        var target = document.elementFromPoint(event.clientX, event.clientY);
        target = target && target.closest(".visual-card");
        if (!target || target === g.node || target.parentNode !== g.grid) { g.index = g.section.widgets.indexOf(g.card); g.changed = false; return; }
        var box = target.getBoundingClientRect();
        var after = event.clientX >= box.left + box.width / 2;
        var ordered = g.section.widgets.filter(function (card) { return card.id !== g.card.id; });
        g.index = ordered.findIndex(function (card) { return card.id === target.dataset.widgetId; }) + (after ? 1 : 0);
        g.changed = g.index !== g.section.widgets.indexOf(g.card);
        target.classList.add(after ? "visual-drop-after" : "visual-drop-before");
      }
    });
    function endGesture(cancel) {
      if (!gesture) { return; }
      var g = gesture; gesture = null; render();
      if (!cancel && g.changed) { mutate({ action: g.action, section_id: g.section.id, widget_id: g.card.id, layout: g.size, index: g.index }); }
    }
    root.addEventListener("pointerup", function () { endGesture(false); });
    root.addEventListener("pointercancel", function () { endGesture(true); });
    root.addEventListener("keydown", function (event) { if (event.key === "Escape") { endGesture(true); } });
    root.addEventListener("click", function (event) {
      if (event.target.closest('[data-action="editor-tab"]')) { sync(); }
      var node = event.target.closest("[data-visual-action]"); if (!node) { return; }
      var action = node.dataset.visualAction;
      if (action === "undo" && !busy) { finishTyping(); if (history.length) { write(history.pop()); sync(); } }
      if (action === "add-card" && valid && !busy) {
        var nodes = Array.from(canvas.querySelectorAll(".visual-card"));
        var current = nodes.find(function (item) { return item.dataset.widgetId === currentCard; }) || nodes[nodes.length - 1];
        var section = current ? layout.sections.find(function (item) { return item.id === current.closest(".visual-section").dataset.sectionId; }) : layout.sections[0];
        var row = current ? Array.from(current.parentNode.children).filter(function (item) { return item.offsetTop === current.offsetTop; }) : [];
        var last = row[row.length - 1];
        var index = last ? section.widgets.findIndex(function (card) { return card.id === last.dataset.widgetId; }) + 1 : section.widgets.length;
        var used = row.reduce(function (sum, item) { return sum + section.widgets.find(function (card) { return card.id === item.dataset.widgetId; }).layout.width; }, 0);
        openOptions(section, null, "value");
        selected.index = index;
        field("width").value = used < 12 ? Math.min(catalog.presets.value[0], 12 - used) : catalog.presets.value[0];
      }
      if (action === "cancel") { dialog.close(); }
      if (action === "preset") { var preset = catalog.presets[field("type").value]; field("width").value = preset[0]; field("height").value = preset[1]; }
      if (action === "add-target") { addTarget({}); }
      if (action === "preview-options") { submit(true); }
      if (action === "delete-card" && selected.card && selected.text === textarea.value) {
        if (!window.confirm('Are you sure you want to delete "' + selected.card.title + '"?')) { return; }
        mutate({ action: "delete", section_id: selected.section.id, widget_id: selected.card.id }).then(function (success) { if (success) { dialog.close(); } });
      }

    });
    function normalizeWindow(input) {
      input.value = input.value.trim().toUpperCase();
      return input.value;
    }
    ["start", "end"].forEach(function (bound) {
      var input = field(bound);
      input.addEventListener("blur", function () { normalizeWindow(input); });
    });
    form.addEventListener("submit", function (event) { event.preventDefault(); submit(false); });
    field("type").addEventListener("change", function () {
      refreshGuide(true); thresholdGuide(); populateAnalysis({});
      if (!selected.card) {
        if (Object.values(TYPES).some(function (type) { return type[0] === field("title").value; })) { field("title").value = TYPES[field("type").value][0]; }
        var preset = catalog.presets[field("type").value];
        field("width").value = preset[0]; field("height").value = preset[1];
      }
    });
    function selectMeasurement() { refreshGuide(false); thresholdGuide(); populateAnalysis({}); }
    field("measurement").addEventListener("change", selectMeasurement);
    field("table_choice").addEventListener("change", function () {
      if (!field("table_choice").value) { return; }
      field("measurement").value = field("table_choice").value;
      selectMeasurement();
      if (field("measurement").value === "classification_summary") {
        checks("column-options", asOptions(measurement().columns), ["n", "sensitivity", "specificity", "tp", "fp", "tn", "fn"], "columns");
      }
    });
    part("card-analysis").addEventListener("change", updateMapping);
    field("policy").addEventListener("change", function () { thresholdGuide({}); });
    form.querySelector('[data-role="source-options"]').addEventListener("change", function () {
      if (!form.querySelector('[data-role="lunit-finding-options"]').children.length) { thresholdGuide({}); }
      else { thresholdGuide(); }
      updateMapping();
    });
    form.querySelector('[data-visual-action="reset-thresholds"]').addEventListener("click", function () { thresholdGuide({}); });
    form.querySelector('[data-role="comparison-options"]').addEventListener("change", function () {
      choices(field("default_group"), catalog.dimensions.filter(function (d) { return checked("comparison").indexOf(d.id) >= 0; }), field("default_group").value, "None");
    });
    textarea.addEventListener("input", function () {
      if (writing) { return; }
      ++sequence; valid = false; state("Checking layout…");
      clearTimeout(syncTimer); syncTimer = setTimeout(sync, 400);
      clearTimeout(typingTimer); typingTimer = setTimeout(finishTyping, 600);
    });
    sync();
  };
})();
