-- Pedido de ressincronização por mudança na escala; o job aplica depois de um intervalo (debounce).
alter table team_config add column sync_requested_at timestamptz;
