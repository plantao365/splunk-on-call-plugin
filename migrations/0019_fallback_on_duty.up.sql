-- Fallback de plantão no turno: quem recebe a 2ª chamada no lugar dele (próximo fallback da lista ou gestor).
alter table team_config
  add column if not exists fallback_on_duty_strategy text not null default 'next_fallback'
    check (fallback_on_duty_strategy in ('next_fallback', 'manager')),
  add column if not exists fallback_manager_id uuid;
