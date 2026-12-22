-- SPDX-License-Identifier: AGPL-3.0-only
-- The owner edit transaction locks the rule before changing future evaluations.
ALTER TABLE automation_rules ADD COLUMN telegram_enabled boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION automation_rule_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.rule_id IS DISTINCT FROM OLD.rule_id OR NEW.owner_namespace IS DISTINCT FROM OLD.owner_namespace
     OR NEW.owner_account IS DISTINCT FROM OLD.owner_account OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.execution_mode IS DISTINCT FROM OLD.execution_mode
     OR NEW.authorization_id IS DISTINCT FROM OLD.authorization_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.definition->'proposal') IS DISTINCT FROM (OLD.definition->'proposal')
     OR ((NEW.timezone IS DISTINCT FROM OLD.timezone OR NEW.definition IS DISTINCT FROM OLD.definition OR NEW.telegram_enabled IS DISTINCT FROM OLD.telegram_enabled)
         AND (OLD.execution_mode <> 'CONFIRM_EACH_TIME' OR OLD.state NOT IN ('ACTIVE','PAUSED') OR NEW.state <> OLD.state
              OR NEW.version <> OLD.version + 1 OR current_setting('flofi.edit_rule', true) IS DISTINCT FROM OLD.rule_id))
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'AUTOMATION_RULE_IMMUTABLE' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.action_strategy, NEW.action_workflow_hash, NEW.engine_version, NEW.source_workflow_id, NEW.source_workflow_hash, NEW.source_workflow_version)
       IS DISTINCT FROM (OLD.action_strategy, OLD.action_workflow_hash, OLD.engine_version, OLD.source_workflow_id, OLD.source_workflow_hash, OLD.source_workflow_version)
     AND NEW.version <= OLD.version THEN
    RAISE EXCEPTION 'AUTOMATION_RULE_VERSION_INVALID' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.state = 'ARCHIVED' THEN
    RAISE EXCEPTION 'AUTOMATION_RULE_ARCHIVED' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
       (OLD.state = 'ACTIVE' AND NEW.state IN ('PAUSED', 'EXPIRED', 'ARCHIVED'))
    OR (OLD.state = 'PAUSED' AND NEW.state IN ('ACTIVE', 'EXPIRED', 'ARCHIVED'))
    OR (OLD.state = 'EXPIRED' AND NEW.state = 'ARCHIVED')) THEN
    RAISE EXCEPTION 'AUTOMATION_RULE_TRANSITION_INVALID' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.version < OLD.version THEN
    RAISE EXCEPTION 'AUTOMATION_RULE_VERSION_INVALID' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;
