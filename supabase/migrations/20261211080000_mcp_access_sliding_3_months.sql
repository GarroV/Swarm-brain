-- Личные MCP-подключения живут 3 месяца и продлеваются при использовании (решение владельца
-- 11.12.2026, docs/decisions/2026-12-11-mcp-access-sliding-3-months.md). Команда массово ходит
-- в MCP раз в месяц, на отчёты, и 30-дневный срок протухал ровно к ним.
--
-- 1. OAuth (веб-ChatGPT, Claude Code): новое подключение — 90 дней; каждый обмен кода или
--    refresh сдвигает срок на 90 дней вперёд. Тело функции — как в 20261030150000, плюс UPDATE.
-- 2. Личные токены Claude Desktop и моста ChatGPT: продление делает код (_shared/mcp-token.ts).
--    Здесь — разово оживляем токены, истёкшие не раньше 90 дней назад и не отозванные (хэш есть):
--    установленные клиенты снова работают без переустановки.

ALTER TABLE public.mcp_oauth_connections ALTER COLUMN expires_at SET DEFAULT now() + interval '90 days';

CREATE OR REPLACE FUNCTION public.mcp_oauth_exchange(
  p_kind text,p_secret_hash text,p_client_id text,p_redirect_uri text,p_challenge text,p_resource text,
  p_access_hash text,p_refresh_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE code public.mcp_oauth_codes; tok public.mcp_oauth_tokens; c public.mcp_oauth_connections;
  cid uuid; already_used boolean; access_expiry timestamptz;
BEGIN
  IF p_kind IS NULL OR p_secret_hash IS NULL OR p_client_id IS NULL OR p_resource IS NULL
    OR p_access_hash IS NULL OR p_refresh_hash IS NULL OR p_access_hash !~ '^[0-9a-f]{64}$' OR p_refresh_hash !~ '^[0-9a-f]{64}$'
    THEN RETURN jsonb_build_object('error','invalid_request'); END IF;
  IF p_kind='authorization_code' THEN
    IF p_redirect_uri IS NULL OR p_challenge IS NULL THEN RETURN jsonb_build_object('error','invalid_grant'); END IF;
    SELECT * INTO code FROM public.mcp_oauth_codes WHERE code_hash=p_secret_hash FOR UPDATE;
    IF NOT FOUND OR code.expires_at<=now() OR code.client_id<>p_client_id OR code.redirect_uri<>p_redirect_uri
      OR code.challenge<>p_challenge OR code.resource<>p_resource THEN RETURN jsonb_build_object('error','invalid_grant'); END IF;
    cid:=code.connection_id; already_used:=code.consumed_at IS NOT NULL;
  ELSIF p_kind='refresh_token' THEN
    SELECT * INTO tok FROM public.mcp_oauth_tokens WHERE token_hash=p_secret_hash AND kind='refresh' FOR UPDATE;
    IF NOT FOUND OR tok.expires_at<=now() THEN RETURN jsonb_build_object('error','invalid_grant'); END IF;
    cid:=tok.connection_id; already_used:=tok.consumed_at IS NOT NULL;
  ELSE RETURN jsonb_build_object('error','unsupported_grant_type'); END IF;
  SELECT * INTO c FROM public.mcp_oauth_connections WHERE id=cid FOR UPDATE;
  IF NOT FOUND OR c.client_id<>p_client_id OR c.resource<>p_resource OR c.expires_at<=now() OR c.revoked_at IS NOT NULL
    THEN RETURN jsonb_build_object('error','invalid_grant'); END IF;
  PERFORM 1 FROM public.allowed_users WHERE telegram_id=c.telegram_id AND group_id=c.group_id;
  IF NOT FOUND THEN
    UPDATE public.mcp_oauth_connections SET revoked_at=now() WHERE id=cid;
    RETURN jsonb_build_object('error','invalid_grant');
  END IF;
  IF already_used THEN
    -- Replay revokes the entire grant, including the successor pair from a racing refresh.
    UPDATE public.mcp_oauth_connections SET revoked_at=now() WHERE id=cid;
    RETURN jsonb_build_object('error','invalid_grant');
  END IF;
  IF p_kind='authorization_code' THEN
    UPDATE public.mcp_oauth_codes SET consumed_at=now() WHERE code_hash=p_secret_hash;
  ELSE
    UPDATE public.mcp_oauth_tokens SET consumed_at=now() WHERE token_hash=p_secret_hash;
  END IF;
  -- Скользящий срок подключения: каждый обмен сдвигает его на 3 месяца вперёд (решение 11.12.2026).
  UPDATE public.mcp_oauth_connections SET expires_at=greatest(expires_at,now()+interval '90 days')
    WHERE id=cid RETURNING * INTO c;
  access_expiry:=least(now()+interval '1 hour',c.expires_at);
  INSERT INTO public.mcp_oauth_tokens(token_hash,connection_id,kind,expires_at) VALUES
    (p_access_hash,cid,'access',access_expiry),(p_refresh_hash,cid,'refresh',c.expires_at);
  RETURN jsonb_build_object('scope',c.scope,'expires_in',greatest(1,floor(extract(epoch FROM access_expiry-now()))),'connection_id',cid);
END; $$;

UPDATE public.allowed_users SET claude_mcp_token_expires_at = now() + interval '90 days'
  WHERE claude_mcp_token_hash IS NOT NULL
    AND claude_mcp_token_expires_at > now() - interval '90 days'
    AND claude_mcp_token_expires_at < now() + interval '90 days';

UPDATE public.allowed_users SET chatgpt_mcp_token_expires_at = now() + interval '90 days'
  WHERE chatgpt_mcp_token_hash IS NOT NULL
    AND chatgpt_mcp_token_expires_at > now() - interval '90 days'
    AND chatgpt_mcp_token_expires_at < now() + interval '90 days';

REVOKE ALL ON FUNCTION public.mcp_oauth_exchange(text,text,text,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_oauth_exchange(text,text,text,text,text,text,text,text) TO service_role;
