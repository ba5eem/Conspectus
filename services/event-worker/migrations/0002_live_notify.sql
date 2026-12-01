-- Live dashboard push (ADR 0010): announce changes that affect the map snapshot.
-- Statement-level triggers, and Postgres folds identical notifications within one
-- transaction, so a batch insert or a worker batch produces a single notification.
CREATE OR REPLACE FUNCTION cx_notify_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('cx_changed', TG_TABLE_NAME);
  RETURN NULL;
END $$;

CREATE TRIGGER cx_changed_devices AFTER INSERT OR UPDATE OR DELETE ON devices
  FOR EACH STATEMENT EXECUTE FUNCTION cx_notify_changed();
CREATE TRIGGER cx_changed_raw AFTER INSERT OR UPDATE ON telemetry_raw
  FOR EACH STATEMENT EXECUTE FUNCTION cx_notify_changed();
CREATE TRIGGER cx_changed_rejected AFTER INSERT ON telemetry_rejected
  FOR EACH STATEMENT EXECUTE FUNCTION cx_notify_changed();
CREATE TRIGGER cx_changed_alerts AFTER INSERT ON alerts
  FOR EACH STATEMENT EXECUTE FUNCTION cx_notify_changed();
