# Refresh the field snapshot when editing a report card

Pending for the current report editor round.

Changing a saved classification table from score_consolidation to lunit_findings can fail on Apply with "Field snapshot must cover exactly the referenced sources and dimensions."

Reconcile query.field_semantics with the fields used by the edited card. Preserve pinned definitions for retained fields, capture current definitions for newly referenced fields, and remove definitions whose final reference was dropped. Cover prediction, reference, filters and grouping. A cutoff-only edit should preserve the snapshot. Verify the edited card previews and saves, and sibling cards keep their snapshots.
