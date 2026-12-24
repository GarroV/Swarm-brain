-- Ротация ключа шифрования ключей пространств (GarroV/backlog#1524): версия ключа в строке.
-- Аддитивно: у всех существующих строк версия 1 (прежний WORKSPACE_SECRETS_KEY), поведение не меняется,
-- пока на сервере не задана WORKSPACE_SECRETS_KEY_ACTIVE. Процедура — docs/DEPLOY.md, «Ротация ключа шифрования».
alter table public.workspace_secrets
  add column if not exists key_version integer not null default 1;

alter table public.workspace_secrets
  drop constraint if exists workspace_secrets_key_version_positive;
alter table public.workspace_secrets
  add constraint workspace_secrets_key_version_positive check (key_version >= 1);

comment on column public.workspace_secrets.key_version is
  'Версия ключа шифрования (1 = WORKSPACE_SECRETS_KEY, N = WORKSPACE_SECRETS_KEY_VN). Старые версии перешифровываются при обращении. #1524.';
