# CLAUDE.md

Convenções do plugin Splunk On-Call (Plantão365). Visão geral no [README](README.md); contribuição no [CONTRIBUTING](CONTRIBUTING.md).

## Idioma

- Código, rotas, chaves JSON e códigos de erro em inglês; texto para o usuário, comentários, testes e commits em pt-BR.

## Telas: seguir o design system do app

O plugin renderiza dentro do Plantão365 e deve seguir o padrão de telas do app (`@plantao365/web-sdk`: `PluginPage`, `PageHeader`, `FilterBar`, `Pagination`/`usePagination`, `EmptyState`, `FormPage`/`FormSection`/`FormActions`, `ConfirmDialog`; tabela `ui-table-wrap`/`ui-table`). Referência de implementação: `HistoryPage.tsx` (listagem) e `RemindersList.tsx` + `ReminderForm.tsx` (listagem + formulário).

### Checklist antes de declarar uma tela pronta

**Listagem**

- `PluginPage` com título, descrição de uma linha, breadcrumb e CTA no `action` (único botão `btn primary`).
- `FilterBar` com busca (`normalizeSearch`, sem acento/caixa) e os filtros que fizerem sentido; "Limpar filtros" só com filtro ativo. Sem registros: `EmptyState`, sem barra de filtro.
- Tabela `ui-table` com ações por linha em `btn sm`; coluna de ações com `<span className="sr-only">Ações</span>`.
- `Pagination` + `usePagination` no rodapé ("N de M registros", 10/25/50/100, padrão 25), com `resetKey` dos filtros. Filtro zerou a lista: "Nenhum registro encontrado para os filtros aplicados.".
- Texto auxiliar longo vai em `<p className="muted">` abaixo da tabela, nunca na descrição do cabeçalho.

**Formulário**: rota própria, `FormPage` + `FormSection` + `FormActions`; Excluir só com `ConfirmDialog`; validação inline (`role="alert"`) e `saveDisabled` quando bloqueante.

**Geral**

- Feedback de mutação é toast do host (`successMessage` em `api.post/put/delete`); sem mensagem inline de sucesso e sem `catch` que repita o erro.
- Só tokens semânticos no CSS (`var(--space)`, `var(--border)`, ...), escopado em `.plg-splunk-on-call`. Nada de largura/altura fixa em controle, nem botão esticado a 100% da linha.
- Controle de apoio (ex.: escolha do time do Splunk) é compacto: campo + `btn sm` em linha (`.splunk-inline`), nunca um botão largo competindo com o CTA da página.

### Falhas já ocorridas na criação de telas (não repetir)

Tela Membros (`MembersPage.tsx`) foi entregue fora do padrão e corrigida depois (#11). Erros do processo:

1. **Montou a tela "à mão" sem abrir uma tela de referência.** Só usou `PluginPage` e `ui-table`; faltaram `FilterBar`, `Pagination` e o filtro de situação. Antes de criar uma tela, abrir `HistoryPage.tsx`/`RemindersList.tsx` e copiar a estrutura.
2. **Sem contagem "N de M registros" nem paginação.** Tabela renderizava todos os membros; equipes grandes viravam rolagem sem fim.
3. **Ação em lote como botão solto sob a tabela** (`ui-actions`, a barra fixa de formulário). Ação principal da listagem vai no `action` do `PluginPage`, como `btn primary`; `ui-actions` é só de formulário.
4. **Seletor de time reaproveitado do formulário sem adaptar.** `SplunkTeamPicker` usava `ui-fields` (grade) e o botão "Usar este time" esticava na largura toda, parecendo um CTA concorrente. Componente compartilhado entre telas precisa ser conferido em cada contexto onde aparece.
5. **Revisão só por teste unitário.** Teste passa mesmo com layout fora do padrão. Rodar o checklist acima e conferir a tela renderizada (claro e escuro) antes de pedir revisão.
6. **Testes só do caminho feliz.** Sem cobertura de busca, filtro, contagem, "limpar filtros" e lista filtrada vazia. Toda listagem testa isso (ver `history.test.tsx` e `setup-pages.test.tsx`).

## Navegação: um único item de menu

- `nav` registra **um** item (grupo Integrações). Tudo o mais é aba de `SplunkPage` (`?tab=overview|config|members|reminders|history`); a Configuração é um assistente (`?step=conn|team|esc|rot|review`, mais `sync` para os ajustes avançados); o status de cada etapa vem só de `web/setup-status.ts`. Paths só em `web/paths.ts` (`tabPath()`); nunca monte URL à mão.
- Aba de listagem (Membros, Avisos, Histórico) não tem Salvar; formulário e detalhe têm rota própria (`reminders/new`, `reminders/:key`, `history/:id`) e voltam para a aba de origem. As etapas da Configuração têm a mesma barra: Voltar, Sair e Salvar e continuar; a última é Revisar e ativar.
- Dado de configuração única (ex.: time do Splunk) é escolhido em um só lugar; as outras telas leem e linkam para a etapa.
- Rota renomeada entra como redirect em `index.tsx` (`config`, `members`, `rotation`, `reminders`, `history` já redirecionam), por causa de links de e-mail e favoritos.
- O mockup aprovado está em `docs/mockups/navegacao-item-unico.html`.

## Testes e checks

- Vitest, arquivo `*.test.ts(x)` ao lado do código. Antes de PR: `npm run typecheck && npm test`.
- Em tela nova ou alterada, os testes cobrem o fluxo do padrão (listagem: busca, filtros, vazio; formulário: criar, editar, validar, excluir com confirmação).

## Git

- Commits Gitmoji + Conventional Commits (`✨ feat(web): ...`), assunto até 100 caracteres. Não edite `CHANGELOG.md` à mão. Nunca commite credenciais.

## Releases (semantic-release)

- O gitmoji do commit define a versão: `✨ feat` (minor) e `🐛 fix` (patch) publicam; `♻️ refactor` e `🔧 chore` não geram versão. Se o usuário espera versão nova ou atualização local, ao menos um commit do PR deve ser feat/fix.
- Depois do merge, acompanhe o workflow de release até o fim e confirme que a tag e o pacote `.p365` foram publicados antes de dar como concluído.

## Mapa de repositórios

- Telas do plugin (config, membros, badges, histórico de avisos, StatusPage) vivem aqui; o core (API, SDK, web, kernel) é o repo [`plantao365/app`](https://github.com/plantao365/app).
- Evento novo consumido pelo plugin (ex.: `schedule.*`) exige mudança no core também; atualize a lista de eventos em `server/events.test.ts` e a do core.
- Rode `npm run typecheck && npm test` antes do push.

## Regras do core: fonte única no `app`

Não copie regra do core para cá: a cópia envelhece quando o core muda. Antes de mexer em contrato (`ctx`, eventos, `kernelApi`), permissões, telas ou migrações, leia a versão atual no `app`:

- [`docs/plugins.md`](https://github.com/plantao365/app/blob/main/docs/plugins.md) (contrato, eventos, versionamento do `KERNEL_API_VERSION`) e o [`CLAUDE.md`](https://github.com/plantao365/app/blob/main/CLAUDE.md) do app (padrão de telas). Via CLI: `gh api repos/plantao365/app/contents/docs/plugins.md --jq .content | base64 -d`.
- Quebras de compatibilidade e datas previstas: Discussions › Announcements do `app` (vale dar Watch › Custom › Discussions).
- O workflow `compat` roda toda semana e abre issue se o plugin deixar de servir ao app mais recente.
