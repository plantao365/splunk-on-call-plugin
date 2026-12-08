-- Quando o pedido de sincronização nasceu (evento da escala); a execução só começa depois do debounce.
alter table sync_runs add column if not exists requested_at timestamptz;
