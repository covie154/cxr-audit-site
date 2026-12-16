"""Field catalogue adapter and embedded card semantics; legacy cards use their original catalogue."""
from copy import deepcopy
from dataclasses import replace
from .projects.prime import get_project_definition
from .projects.base import Source, Dimension, ProjectCatalogError
from .thresholds import source_id as binding_source, widget_policy, composite_fields


def configured_project(settings):
    from upload.configuration import validate_settings
    from upload.contract import VIRTUAL_FIELDS
    base = get_project_definition()
    sources, dimensions = dict(base.sources), dict(base.dimensions)
    for field_id, raw in settings.items():
        if field_id in VIRTUAL_FIELDS:
            continue
        if not isinstance(raw, dict):
            raise ValueError('Invalid field semantics.')
        config = validate_settings(field_id, {k:v for k,v in raw.items() if k != 'revision'})
        meaning = config['interpretation']
        kind = {'identifier':'record_id', 'integer':'score', 'measurement':'score', 'age':'score',
                'binary':'label', 'nominal':'label', 'ordered':'label', 'date_time':'timestamp',
                'duration':'duration', 'free_text':'text'}[meaning]
        if field_id.endswith('_seconds') and config['unit'] == 'seconds':
            kind = 'duration'
        matches = [s for s in sources.values() if s.field == field_id]
        for source in matches:
            label = source.label if source.source_id == "lunit_findings" or source.valid_range else config["label"]
            sources[source.source_id] = replace(source, label=label, unit=config['unit'], kind=kind)
        if not matches:
            name = 'field_' + field_id
            sources[name] = Source(name, kind, field_id, unit=config['unit'], label=config['label'])
        if meaning in {'nominal','ordered'} or config['bins']:
            names = [d.dimension_id for d in dimensions.values() if d.field == field_id] or ['field_' + field_id]
            for name in names:
                dimensions[name] = Dimension(name, field_id, label=config['label'],
                    allowed_values=tuple(config['categories']) if config['closed'] else None,
                    bands=tuple(tuple(b) for b in config['bins']))
    return replace(base, sources=sources, dimensions=dimensions)


def current_settings():
    from upload.configuration import field_catalog
    return {name:{k:v for k,v in value.items() if k not in {'storage_type','upload_allowed'}}
            for name,value in field_catalog('prime').items()}


def widget_project(widget):
    settings = widget.get('query', {}).get('field_semantics')
    return configured_project(settings) if settings is not None else get_project_definition()


def referenced_fields(widget, project, *, include_policy=True):
    query = widget["query"]
    sources = [binding_source(binding) for binding in query.get("inputs", {}).values()]
    fields = {project.source(source).field for source in sources if source != "llm_findings"}
    fields.update(composite_fields(query, project))
    controls = widget.get("controls", {})
    fields.update(project.dimension(d).field for d in controls.get("filters", []) + controls.get("compare_by", []))
    dimensions = [*query.get("group_by", []), *query.get("fixed_filters", {})]
    from .measurements.tabular import DATE_DIMENSIONS
    fields.update(project.dimension(key).field for key in dimensions if key not in DATE_DIMENSIONS)
    if any(key in DATE_DIMENSIONS for key in dimensions):
        fields.add(project.source("procedure_date").field)
    fields.update(project.source(measure["source"]).field for measure in query.get("measures", []) if "source" in measure)
    if include_policy and "lunit_findings" in sources:
        fields.update(widget_policy(query, project).findings)
    return fields


def reconcile(widget, original, settings):
    if widget.get("type") in {"text", "divider", "heading"}:
        return widget
    query = widget.get("query")
    if not isinstance(query, dict):
        raise ValueError("query: provide card query settings.")
    pinned = (original or {}).get("query", {}).get("field_semantics", {})
    current = {**settings, **pinned}
    project = configured_project(current)
    try:
        fields = referenced_fields(widget, project)
    except (ValueError, KeyError, ProjectCatalogError) as exc:
        raise ValueError(f"query: {exc}") from exc
    query["field_semantics"] = {field: deepcopy(current[field]) for field in sorted(fields) if field in current}
    return widget


def pin(widget, settings):
    if "field_semantics" in widget.get("query", {}):
        widget_project(widget)
        return widget
    return reconcile(widget, None, settings)


def validate_bindings(widget, project):
    query = widget.get('query', {})
    settings = query.get('field_semantics', {})
    if 'field_semantics' in query:
        required = referenced_fields(widget, project)
        legacy = referenced_fields(widget, project, include_policy=False)
        if set(settings) not in (required, legacy):
            raise ValueError('Field snapshot must cover exactly the referenced sources and dimensions.')
    gt_fields = composite_fields(query, project)
    roles = query.get('inputs', {})
    for role, source_id in roles.items():
        source = project.source(binding_source(source_id))
        if role == 'value' and source.kind in {'record_id','identifier','text','timestamp'} and query.get('measurement') != 'record_count':
            raise ValueError('Identifiers and text cannot be aggregated numerically.')
    for role in query.get("positive_classes", {}):
        binding = roles.get(role)
        if not isinstance(binding, str) or binding == "lunit_findings" or project.source(binding).kind != "label":
            raise ValueError(f"query.positive_classes.{role}: choose a stored binary label.")
    binary = [project.source(binding_source(roles[r])) for r in ('ground_truth','prediction','alternative_reference') if r in roles]
    binary.extend(project.source(field) for field in gt_fields)
    meanings = []
    for source in binary:
        config = settings.get(source.field)
        if config:
            if source.kind == 'label' and config['interpretation'] != 'binary':
                raise ValueError('Classification requires binary outcome sources.')
            if source.kind == 'score' and config['unit'] != '0-100':
                raise ValueError('Score scale is incompatible with the threshold policy.')
            if source.kind == 'label':
                meanings.append((tuple(config['categories']), config['positive_class']))
    if len(set(meanings)) > 1:
        raise ValueError('Outcome meanings and positive classes must match.')
    if query.get('measurement') == 'duration_summary':
        if any(project.source(binding_source(s)).unit != 'seconds' for s in roles.values()):
            raise ValueError('Duration summaries require seconds.')
