# Inventário de segurança — plugin Splunk On-Call (Plantão365)

**Data:** 2026-12-30 · **Versão auditada:** 2.5.0 · **Escopo:** inventário + plano. Nada implementado.

Plugin troca quem recebe a chamada no Splunk On-Call (VictorOps) conforme a escala publicada: lê a escala do core via contrato (`ctx.core`), guarda credenciais da API do Splunk cifradas e faz chamadas externas autenticadas para criar/remover overrides, rotations e políticas.

## Resumo

O plugin está **bem construído do ponto de vista de segurança**. Os riscos de maior impacto (vazamento de credencial, SQL injection, uso indevido do contrato do core, escopo além do necessário) **não foram encontrados**. Os achados são todos de severidade **baixa a média**, concentrados em: SSRF residual por DNS no endereço configurável, ausência de limite de tamanho na resposta externa, exposição em claro da routing key numa rota e CVEs no toolchain de build (não no artefato publicado).

| Severidade | Qtde |
|---|---|
| Crítica | 0 |
| Alta | 0 |
| Média | 2 |
| Baixa | 5 |
| Informativo | 2 |

### 3 piores

1. **SSRF residual via DNS no `apiUrl`** (Média) — `normalizeApiUrl` bloqueia localhost/IP/`.local`/`.internal`/host sem ponto, mas não resolve o DNS; um domínio público que aponte para IP privado (ex.: `169.254.169.254`) ainda é aceito. Requer ator autenticado com `config:manage`.
2. **Resposta externa sem limite de tamanho** (Média) — `json()`/`errorDetail()` no provider leem `res.json()`/`res.text()` sem cap; Splunk comprometido ou alvo de SSRF pode devolver corpo enorme e causar exaustão de memória.
3. **CVEs no toolchain de build** (Baixa) — `npm audit`: 31 (7 alta, 23 média, 1 baixa), mas `prod:1` dependência de runtime; praticamente todas em `semantic-release`, `@module-federation/vite`, `npm`/`glob`/`minimatch` (build/release), mais `hono` (low, só tipos). Impacto no `.p365` publicado: desprezível.

---

## Tabela de achados

| # | Sev. | Local | Achado / impacto |
|---|------|-------|------------------|
| 1 | Média | [`server/config.ts:204-234`](../server/config.ts) `normalizeApiUrl`/`isIp` | **SSRF residual via DNS.** Valida só a string da URL (https, sem credenciais, sem path, sem host interno literal). Não resolve o nome: domínio público apontando para IP interno/metadata passa. Chamada server-side usa a URL salva; erro do destino volta refletido (até 200 chars, ver #4). Exige `config:manage` (admin da equipe), por isso Média e não Alta. |
| 2 | Média | [`server/provider/victorops.ts:197-216,233-239`](../server/provider/victorops.ts) `errorDetail`/`json` | **Sem limite de tamanho na resposta externa.** `res.text()`/`res.json()` lidos inteiros antes de truncar. Endpoint Splunk comprometido (ou alvo de SSRF #1) devolvendo corpo gigante → exaustão de memória. Há timeout (15s) e breaker, mas não cap de bytes. |
| 3 | Baixa | `package.json` / `npm audit` | **CVEs em dependências de build.** 31 avisos (7 alta/23 média/1 baixa) quase todos no toolchain `semantic-release`, `@module-federation/vite`, `npm`/`glob`/`minimatch`. Só 1 dependência de produção no total. `hono` (low, CVE do adaptador AWS Lambda — não usado aqui; só tipos `Context`). Não entram no `.p365`. |
| 4 | Baixa | [`server/provider/victorops.ts:211-212,225-228`](../server/provider/victorops.ts) | **Reflexão de mensagem de erro do Splunk.** Detalhe do corpo de erro (≤200 chars) vai para `ProviderError.message`, persiste em `sync_runs.error_message`/`assignments` e sai por `/runs`. Baixo: só visível a `history:view` da própria equipe; a query string (que leva e-mail) é removida antes de montar o `where`. Combinado com #1, permite alguma exfiltração às cegas de respostas internas. |
| 5 | Baixa | [`server/policy.ts:130`](../server/policy.ts) + [`server/index.ts:275`](../server/index.ts) | **Routing key devolvida em claro.** `/policy` retorna `routingKey` com o valor salvo (campo tratado como secret, guardado cifrado) ou o default gerado. As demais rotas só devolvem `hint` (últimos 4). Inconsistência: a routing key, embora pouco sensível (identificador de roteamento, não credencial), vaza em claro a quem tem `config:manage`. |
| 6 | Baixa | [`server/sync.ts:625-630,761-767`](../server/sync.ts) | **Retenção de PII em `sync_runs`.** `assignments` (JSONB) guarda `userId`/`userName` dos plantonistas indefinidamente no schema do plugin, sem TTL/expurgo. Dentro do tenant (schema próprio, filtro `team_id`), mas sem política de retenção. |
| 7 | Baixa | [`server/sync.ts:457`](../server/sync.ts) `provider.listOverrides()` | **Leitura de overrides sem paginação/cap.** `listOverrides`/`listRotations`/`listPolicies` materializam a resposta inteira do Splunk em memória para reconciliar; org grande → pico de memória. Relacionado a #2. |
| 8 | Info | [`server/index.ts`](../server/index.ts) (todas as rotas) | **Sem CSRF no nível do plugin.** Rotas POST/PUT mudam estado; proteção de CSRF/origem é responsabilidade do kernel (`auth.requirePermission` cobre autorização, não CSRF). Confirmar que o core aplica CSRF/SameSite nas rotas de plugin — fora do controle deste repositório. |
| 9 | Info | [`server/core.ts:10-17`](../server/core.ts) `requires` / `plantao365.plugin.json:171-196` | **Escopos `requires` mínimos e todos usados.** `schedule:read`, `members:read`, `members:email`, `teams:read`, `crypto:encrypt`, `crypto:decrypt` — cada um tem uso real (ver `core.ts`). `assertCoreAccess` falha cedo se faltar. Sem acesso a tabela do core; tudo via `core()`. **Nenhum excesso de escopo.** |

### Verificações que passaram (sem achado)

- **Credenciais em repouso:** cifradas via `ctx.crypto` do core (chave `ENCRYPTION_KEY`, AAD `[teamId, field]`), nunca com chave própria. Sem credencial hardcoded. [`server/crypto.ts`](../server/crypto.ts), [`server/config.ts:453-470`](../server/config.ts).
- **Credenciais em logs:** nenhum `logger.*` registra secret; só `teamId`, slugs, códigos e `err.message` do provider (que é sanitizado). `where` de erro remove a query string (e-mail). Grep confirmou.
- **Credenciais em respostas:** `/config` e `/settings` devolvem só `set`+`hint` (últimos 4); `readSecrets` (decifra) nunca sai por rota — só alimenta o provider. (Exceção menor: routing key, #5.)
- **SQL injection:** 100% das queries usam template tags parametrizados do `postgres.js`; nenhum `unsafe`/concatenação. Arrays via `::uuid[]`, locks com `scope` interno. Grep confirmou.
- **Isolamento de tenant:** `teamId` vem do contexto do kernel (`c.get('teamId')`), nunca do corpo; todas as queries filtram `team_id`; `withSchema` fixa o `search_path` no schema do plugin. `/runs/:id` valida UUID e filtra `team_id` → sem IDOR.
- **AuthZ:** toda rota tem `auth.requirePermission(...)` com a permissão correta do manifesto.
- **SSRF — casos cobertos:** https obrigatório, sem user/senha na URL, sem path/query, bloqueio de `localhost`/IP literal (v4/v6)/host sem ponto/`.local`/`.internal`/`.localhost`; IP decimal e metadata (`169.254.x`) caem na regra de IP; hex/single-label caem na regra "sem ponto". Resta só o DNS→IP interno (#1).
- **Chamada externa:** timeout 15s, retry com backoff+jitter, circuit breaker por credencial, throttle 550ms, POST não repetido quando ambíguo (evita duplicata). [`server/provider/victorops.ts`](../server/provider/victorops.ts).
- **XSS no front:** nenhum `dangerouslySetInnerHTML`/`innerHTML`/`eval`/`new Function` em `web/`. React escapa por padrão.
- **Dados enviados ao Splunk:** e-mail do membro (via `encodeURIComponent` na query), username, nome na rotation/convite — todos cobertos por `members:email`/`members:read` e necessários à função. Sem PII supérflua.

---

## Plano de ajustes priorizado

| Prioridade | Achado | Correção proposta | Esforço |
|---|---|---|---|
| 1 | #2, #7 | Envolver `res.text()`/`res.json()` do provider num leitor com limite de bytes (ex.: ler o `ReadableStream` e abortar acima de ~1 MB) e rejeitar `content-length` grande. Centralizar em `once`/`json`/`errorDetail`. | Baixo (~0,5 dia) |
| 2 | #1 | Após `normalizeApiUrl`, resolver o host (`dns.lookup`, todos os registros) e rejeitar faixas privadas/link-local/metadata (`10/8`, `172.16/12`, `192.168/16`, `127/8`, `169.254/16`, `::1`, `fc00::/7`, `fe80::/10`). Revalidar no uso, não só ao salvar, por causa de rebind. Alternativa de menor custo: documentar como risco aceito (ator já é admin) + allowlist de domínios Splunk conhecidos. | Médio (~1 dia) |
| 3 | #5 | `/policy` devolver só um booleano/hint da routing key, não o valor em claro — alinhar com `/config`. Se o front precisa exibir o default sugerido, mandar só o default gerado, nunca o salvo. | Baixo (~0,5 dia) |
| 4 | #3 | `npm audit fix` para o `hono` (não-breaking). Para o toolchain `semantic-release`/`module-federation`: avaliar bump na próxima manutenção; como é build-only e não entra no `.p365`, baixa urgência. Opcional: rodar `npm audit --omit=dev` no CI para focar só runtime. | Baixo (~0,5 dia) |
| 5 | #6 | Adicionar expurgo de `sync_runs` antigos (ex.: job que apaga runs > 90–180 dias) ou migração que define retenção. Confirmar com o core a política de retenção esperada de plugins. | Baixo (~0,5 dia) |
| 6 | #4 | Manter o detalhe do Splunk no log, mas não persistir o corpo bruto em `error_message` exposto por `/runs`; guardar código + mensagem genérica e deixar o detalhe só no log do servidor. Reavaliar após #1 (reduz a superfície de reflexão). | Baixo (~0,5 dia) |
| 7 | #8 | Confirmar com o time do core (`plantao365/app`, `docs/plugins.md`) que as rotas de plugin têm CSRF/SameSite. Nada a mudar aqui se o core cobre. | Baixo (verificação) |

**Total estimado:** ~3,5–4 dias se tudo for implementado; o essencial (prioridades 1–3) cabe em ~2 dias. Estimativas são chute (não li o core nem rodei em ambiente real).

🤖 Generated with [Claude Code](https://claude.com/claude-code)
