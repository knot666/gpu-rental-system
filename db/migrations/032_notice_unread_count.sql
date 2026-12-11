CREATE INDEX notice_inbox_unread_owner ON notice_inbox(recipient_id, event_id) WHERE read_at IS NULL;

CREATE FUNCTION notice_unread_count(p_actor uuid, p_audience text) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND ar.role=p_audience) THEN
  RAISE EXCEPTION '通知无权限' USING ERRCODE='42501';
 END IF;

 -- Match notice_read visibility, without its ordering or page limit.
 RETURN (SELECT count(*) FROM notice_inbox i JOIN notice_events e ON e.id=i.event_id
  WHERE i.recipient_id=p_actor AND i.read_at IS NULL AND e.audience=p_audience
   AND (e.object_kind NOT IN ('rental','instance') OR
    (e.object_kind='rental' AND EXISTS(SELECT 1 FROM hourly_rentals r WHERE r.id=e.object_id::uuid AND r.user_id=p_actor)) OR
    (e.object_kind='instance' AND EXISTS(SELECT 1 FROM rental_instances ri WHERE ri.id=e.object_id::uuid AND ri.user_id=p_actor))));
END $$;

REVOKE ALL ON FUNCTION notice_unread_count(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notice_unread_count(uuid,text) TO gridline_runtime;
