---
"taste-lint": minor
---

Add `plugins` and `ruleStatus` to `taste-lint.config.json`. `plugins` loads code rules from modules in your own repository, so a team can keep house checks without forking the package. `ruleStatus` sets a rule to `active` or `review-only` for one project, so a review-only rule can fail a run (or an active one stop failing it). The package now exports `hit`, `none` and the `CodeRuleSpec` type for plugin authors.
