<p align="center"><img src="docs/splunk-on-call-icon.png" width="96" alt="Plantão365 + Splunk On-Call" /></p>

# Splunk On-Call: plugin do Plantão365

Troca quem recebe a chamada no Splunk On-Call conforme a escala de plantão publicada, no início de cada plantão (com deslocamento antes ou depois, configurável), com fallback para notificar usuários extras e avisos por e-mail.

> **Status: em desenvolvimento.** Configuração por equipe, leitura periódica da escala e por mudança nela, status e histórico.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-visao-geral-dark.png">
  <img alt="Visão geral do plugin" src="docs/images/tela-visao-geral.png">
</picture>

## Requisitos

- Plantão365 **2.8.0 ou mais novo**, com o kernel de plugins **2.9.0** (`kernelApi` `^2.9.0`). Em kernel anterior o plugin não instala.
- Node 22 ou mais novo.
- Seis acessos ao core, declarados em `requires` no manifesto e autorizados pelo administrador na instalação: `schedule:read` (plantões publicados), `members:read` (quem participa do rodízio e pode ser fallback) `members:email` (casar o membro com o usuário do Splunk e enviar os avisos), `teams:read` (nome da equipe na rotação, na routing key e nos avisos), `crypto:encrypt` e `crypto:decrypt` (cifrar e decifrar as credenciais com a chave do core). Sem eles o `setup` falha com mensagem clara. O plugin lê esses dados pelo `ctx.core`, não direto das tabelas.
- `ENCRYPTION_KEY` configurada no servidor do Plantão365 (veja [Credenciais e criptografia](#credenciais-e-criptografia)). Sem ela o plugin sobe, mas a integração fica indisponível.
- No Splunk: API ID e API key **com escrita** (só admins do Splunk criam, em Integrations > API).

## Como funciona

O Splunk On-Call não tem "definir quem está de plantão". O plugin usa **overrides agendados** numa **policy dedicada**:

1. O plugin cria a **escalation policy** num time do Splunk à sua escolha: passo 1 (imediato) com o usuário base e, se houver fallback, passo 2 com os usuários de fallback depois do atraso configurado. Cria também a rotation do plantão e a routing key `plantao365-<equipe>`.
2. A cada sincronização lê os turnos publicados dos próximos N dias (padrão 14, de 1 a 365; o Splunk só agenda 90 à frente, ver abaixo) e, para cada turno, cria um override do usuário base atribuído ao plantonista, achado no Splunk pelo **e-mail** (precisa existir e estar verificado).
3. É idempotente: mantém o que já está certo, cria o que falta e remove só o que o próprio plugin criou e deixou de valer.
4. Sincroniza quando a escala é publicada, alterada ou excluída (`schedule.published`, `schedule.changed`, `schedule.deleted`), na releitura periódica (padrão 6 h, configurável por equipe) e sob demanda, em **Sincronizar agora**.

**Horizonte além de 90 dias:** o Splunk só aceita agendar até 90 dias à frente. Com horizonte maior (até 365), o plugin envia só os 90 primeiros dias, em lotes (padrão 30 dias, de 7 a 90, por equipe), do plantão mais próximo para o mais distante. Os plantões além disso ficam pendentes (a Visão geral mostra quantos) e o job sincroniza sozinho no dia em que o primeiro deles passa a caber na janela, mesmo com a releitura periódica desligada.

Limites do Splunk: 2 chamadas por segundo (o plugin espera 550 ms entre chamadas e refaz 429/5xx) e override só com mais de 30 minutos de antecedência (turno que já começou sem cobertura vira "ignorado" e a execução, "parcial").

## Configuração

Em **Integrações > Splunk > Configuração** (permissão `splunk-on-call.config:manage`), por equipe. É um assistente de cinco etapas, todas com **Voltar**, **Sair** e **Salvar e continuar**; a **Visão geral** mostra o que falta em cada uma.

**1. Conexão:** endereço da API, API ID e API key, com **Testar conexão**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-config-conexao-dark.png">
  <img alt="Etapa Conexão" src="docs/images/tela-config-conexao.png">
</picture>

**2. Time e pessoas:** time do Splunk, usuário base (use uma conta de serviço) e quem da equipe já tem conta no Splunk, com o convite ali mesmo.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-config-time-dark.png">
  <img alt="Etapa Time e pessoas" src="docs/images/tela-config-time.png">
</picture>

**3. Escalonamento:** atraso do fallback (0 a 1440 min), membros do fallback e, para o turno em que o fallback é o próprio plantonista, quem recebe a segunda chamada no lugar dele: o próximo membro da lista de fallback ou o gestor. O plugin troca o fallback só naquele turno, por override.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-config-escalonamento-dark.png">
  <img alt="Etapa Escalonamento" src="docs/images/tela-config-escalonamento.png">
</picture>

**4. Modo de chamada:** horários do plantão (lidos da escala), modo (só plantão, plantão e horário comercial, ou policy única), rotação com as pessoas e prévia da semana. Antes da primeira ativação a tela sugere a policy única.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-config-modo-dark.png">
  <img alt="Etapa Modo de chamada" src="docs/images/tela-config-modo.png">
</picture>

**5. Revisar e ativar:** resumo das etapas e o botão **Ativar integração** (depois de ativa, **Aplicar no Splunk**). Ele cria ou atualiza a rotação e a política, aplica o modo de chamada, ativa a integração, liga a routing key e sincroniza, com o resultado de cada item.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-config-revisao-dark.png">
  <img alt="Etapa Revisar e ativar" src="docs/images/tela-config-revisao.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-config-ativacao-dark.png">
  <img alt="Resultado da ativação, item a item" src="docs/images/tela-config-ativacao.png">
</picture>

**Ajustes avançados** (no menu das etapas): janela de leitura (até 365 dias), lotes de agendamento, releitura periódica (15 a 1440 min, padrão 360), nova tentativa após falha (5 a 1440 min, padrão 60), espera de equipe sem turnos publicados (15 a 1440 min, padrão 360) e horário da troca no Splunk. Com a releitura desligada, só mudança na escala e **Sincronizar agora** atualizam o Splunk, e o alerta de sincronização parada fica desligado para a equipe. Os padrões servem para começar.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-config-ajustes-dark.png">
  <img alt="Ajustes avançados" src="docs/images/tela-config-ajustes.png">
</picture>

A aba **Membros** mostra o vínculo de cada membro com o Splunk, pelo e-mail, e os convites.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-membros-dark.png">
  <img alt="Membros no Splunk" src="docs/images/tela-membros.png">
</picture>

Quando a sincronização falha ou fica parcial, os membros de fallback recebem e-mail (uma vez por dia por pessoa). Quando não há nenhum turno publicado, o plugin esvazia a cobertura no Splunk, para não acionar ninguém sem escala. Cada execução fica em **Histórico**.

A **Visão geral** mostra a **Fila de sincronização**: só o que ainda não terminou, com o pedido **Pendente** (mudança na escala aguardando o intervalo de 2 minutos; mostra quando foi criado e o início previsto) e a execução **Processando**. Quando a execução termina, a linha sai da fila e o resultado vai para o Histórico.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-fila-sincronizacao-dark.png">
  <img alt="Fila de sincronização" src="docs/images/tela-fila-sincronizacao.png">
</picture>

Sem pedido nem execução em andamento, a fila mostra "Nada aguardando". Detalhes na [wiki](https://github.com/plantao365/splunk-on-call-plugin/wiki/Telas-e-permissoes#fila-de-sincronização).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tela-historico-dark.png">
  <img alt="Histórico de sincronizações" src="docs/images/tela-historico.png">
</picture>

### Opcionais

Por equipe, desligados por padrão. Detalhes e limites na wiki.

- **[Modos de chamada](https://github.com/plantao365/splunk-on-call-plugin/wiki/Modos-de-chamada):** horário comercial (time todo no expediente), rotação com as pessoas e policy única. Rotação com as pessoas e policy única **ainda não foram validadas no Splunk real**: ligue primeiro numa equipe de teste.
- **[Jornada de trabalho](https://github.com/plantao365/splunk-on-call-plugin/wiki/Jornada-de-trabalho):** durante a jornada da equipe todos os membros disponíveis são chamados.
- **[Avisos por e-mail](https://github.com/plantao365/splunk-on-call-plugin/wiki/Avisos-por-email):** regras antes, no início e depois do plantão, para o plantonista e o fallback.

## Credenciais e criptografia

API ID e API key (e a routing key, opcional) são configuradas na tela do plugin e guardadas cifradas (AES-256-GCM, envelope DEK/KEK, AAD por equipe e campo). A API nunca devolve o valor; a tela mostra só os últimos 4 caracteres.

A criptografia é a do core (`ctx.crypto`, kernel 2.6): o plugin **não tem chave própria**. Autorize `crypto:encrypt` e `crypto:decrypt` na instalação. A chave é a env `ENCRYPTION_KEY` do servidor do Plantão365, compartilhada com os demais plugins (formato, geração e rotação na [documentação de plugins do core](https://github.com/plantao365/app/blob/main/docs/plugins.md#criptografia-de-segredos-ctxcrypto)). Sem ela a integração fica indisponível (503 `encryption_unavailable`).

### Migração da 1.x para a 2.0

A 2.0 remove a variável `SPLUNK_PLUGIN_KEK` e exige o Plantão365 com kernel `^2.6.0` (2.1 exige `^2.7.0`; 2.2 em diante, `^2.9.0`).

1. Atualize o Plantão365 para uma versão com `ctx.crypto`.
2. Defina `ENCRYPTION_KEY` no servidor com **o mesmo valor** que `SPLUNK_PLUGIN_KEK` tinha (`1:<base64>[,2:<...>]`). O formato do blob e o contexto autenticado não mudaram: as credenciais já gravadas continuam legíveis, sem regravar.
3. Instale a 2.0 e remova `SPLUNK_PLUGIN_KEK` do ambiente.

Com uma chave nova em vez da antiga, as credenciais gravadas deixam de abrir: informe API ID e API key de novo na tela de cada equipe.

## Assistentes de IA (MCP)

Consultas e alterações para ChatGPT, Claude Code e outros assistentes, pelo servidor MCP do Plantão365 com `MCP_ENABLED=true`. Consultas a partir da versão 2.19.0; alterações a partir da 2.23.0, com `MCP_WRITE_ENABLED=true`. Versões anteriores do app ignoram os campos.

| Ferramenta | O que consulta | Permissão |
| --- | --- | --- |
| `splunk-on-call_status` | Situação da integração com o Splunk On-Call na equipe: quem está de plantão hoje, última e próxima sincronização. | Ver status e histórico do Splunk |
| `splunk-on-call_list_runs` | Histórico de sincronizações com o Splunk On-Call. | Ver status e histórico do Splunk |
| `splunk-on-call_get_run` | Detalhe de uma sincronização, pelo id obtido em list_runs. | Ver status e histórico do Splunk |
| `splunk-on-call_get_settings` | Configuração atual, sem credenciais. | Configurar integração Splunk |
| `splunk-on-call_list_splunk_teams` | Times do Splunk On-Call. | Configurar integração Splunk |
| `splunk-on-call_list_splunk_users` | Usuários do time do Splunk escolhido. | Configurar integração Splunk |
| `splunk-on-call_list_members` | Situação de cada membro da equipe no Splunk. | Configurar integração Splunk |

| Ferramenta de alteração | O que faz | Permissão |
| --- | --- | --- |
| `splunk-on-call_sync_now` | Sincroniza agora a escala publicada. | Sincronizar e testar conexão |
| `splunk-on-call_test_connection` | Testa a conexão com a configuração salva. | Sincronizar e testar conexão |
| `splunk-on-call_set_splunk_team` | Escolhe o time do Splunk. | Configurar integração Splunk |
| `splunk-on-call_set_base_user` | Define o usuário base. | Configurar integração Splunk |
| `splunk-on-call_invite_member` | Põe um membro no time do Splunk, convidando por e-mail quem não tem conta. | Configurar integração Splunk |
| `splunk-on-call_create_rotation` | Cria a rotação da equipe no Splunk. | Configurar integração Splunk |
| `splunk-on-call_apply_policy` | Cria ou atualiza a política de escalonamento e a rotação dela. | Configurar integração Splunk |
| `splunk-on-call_link_routing_key` | Liga à política a routing key já salva. | Configurar integração Splunk |
| `splunk-on-call_set_business_hours` | Liga ou desliga o horário comercial. | Configurar integração Splunk |
| `splunk-on-call_set_people_rotation` | Liga ou desliga a rotação com as pessoas. | Configurar integração Splunk |
| `splunk-on-call_set_unified_policy` | Liga ou desliga a política única. | Configurar integração Splunk |

As de alteração nascem desligadas, e o assistente é orientado a pedir confirmação à pessoa antes de cada uma. Elas mudam quem é chamado em um incidente: ligue só as que a equipe vai usar.

Só pela tela: credenciais, endereço da API, ativar a integração, fallback, avisos e substituir passos da política que o plugin não criou.

O administrador escolhe o que publicar na revisão do plugin ou em **Plugins → Editar**. Como instalar e usar: [wiki do MCP](https://github.com/plantao365/app/wiki/MCP-Guia-de-Uso).

## Desenvolvimento

```sh
npm ci
npm run typecheck
npm test
npm run build   # compila server e web, roda o lint de estilo e gera o .p365
```

`server/db.integration.test.ts` roda o SQL contra um Postgres real e só executa com `TEST_DATABASE_URL`. O banco precisa ter as migrações do app aplicadas (tabelas `shifts`, `schedules`, `users`, `team_members`, `teams`, `roles`); o teste cria e remove o schema `plugin_splunk_on_call` e os dados que semeia.

```sh
TEST_DATABASE_URL=postgres://usuario@localhost:5432/plantao_test npx vitest run server/db.integration
```

Os SDKs `@plantao365/plugin-sdk` e `@plantao365/web-sdk` vêm de `vendor/` (mesmo molde do plugin-emergency-contacts).

## Documentação

A [wiki](https://github.com/plantao365/splunk-on-call-plugin/wiki) tem o detalhe de cada parte: [Como funciona](https://github.com/plantao365/splunk-on-call-plugin/wiki/Como-funciona), [Gatilhos de sincronização](https://github.com/plantao365/splunk-on-call-plugin/wiki/Gatilhos-de-sincronizacao), [Política de escalonamento](https://github.com/plantao365/splunk-on-call-plugin/wiki/Politica-de-escalonamento), [Configuração](https://github.com/plantao365/splunk-on-call-plugin/wiki/Configuracao), [API e modelo de dados](https://github.com/plantao365/splunk-on-call-plugin/wiki/API-e-modelo-de-dados) e [Operação e solução de problemas](https://github.com/plantao365/splunk-on-call-plugin/wiki/Operacao-e-solucao-de-problemas).

## Licença

AGPL-3.0-only.
