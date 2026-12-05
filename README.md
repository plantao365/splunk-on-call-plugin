<p align="center"><img src="docs/splunk-on-call-icon.png" width="96" alt="Plantão365 + Splunk On-Call" /></p>

# Splunk On-Call: plugin do Plantão365

Troca quem recebe a chamada no Splunk On-Call conforme a escala de plantão publicada, trocando a chamada no início de cada plantão (com deslocamento antes ou depois, configurável), com fallback para notificar usuários extras.

> **Status: em desenvolvimento.** Configuração por equipe, leitura periódica da escala e por mudança nela, status e histórico.

## Requisitos

- Plantão365 com o kernel de plugins **2.5.0 ou mais novo** (`kernelApi` `^2.5.0`): o menu **Integrações > Splunk** vem de `navGroups` (kernel 2.1.0, PR [plantao365/app#130](https://github.com/plantao365/app/pull/130)) e a ressincronização usa os eventos de escala `schedule.published`, `schedule.changed` (kernel 2.5.0) e `schedule.deleted` (com `teamId`, kernel 2.4.0). Em kernel anterior o plugin não instala.
- Node 22 ou mais novo.
- `SPLUNK_PLUGIN_KEK` no ambiente do host (veja abaixo). Sem ela o plugin sobe, mas a integração fica indisponível.

## Como funciona

O Splunk On-Call não tem "definir quem está de plantão". O plugin usa **overrides agendados** numa **policy dedicada**:

1. Em **Splunk > Configurar**, informe o endereço da API, API ID e API key (botão ⓘ explica como gerar em Integrations > API; só admins do Splunk criam) e salve.
2. Ainda na tela, em **Time e política no Splunk**, escolha o time e o **usuário base** (lista dos usuários do time; salvo na hora). O plugin **cria a escalation policy dedicada** num time do Splunk à sua escolha: passo 1 (imediato) com o usuário base e, se houver fallback, passo 2 com os usuários de fallback depois do atraso configurado. Depois pode **aplicar de novo** quando o fallback mudar. Se preferir, crie a policy à mão e informe o slug (`pol-...`); os alertas que devem seguir a escala roteiam para essa policy.
3. A cada ciclo (diário, semanal ou mensal, na hora configurada, fuso `America/Sao_Paulo`) o plugin lê os turnos publicados até o fim da **próxima** unidade (amanhã, semana ou mês seguinte) e, para cada turno, cria um override do usuário base atribuído ao plantonista na policy. O plantonista é achado no Splunk pelo **e-mail** (precisa existir e estar verificado).
4. É idempotente: mantém o que já está certo, cria o que falta e remove só o que o próprio plugin criou e deixou de valer (`managed_overrides`).

Limites do Splunk: 2 chamadas por segundo (o plugin espera 550 ms entre chamadas e refaz 429/5xx) e override só com mais de 30 minutos de antecedência (turno que já começou sem cobertura vira "ignorado" e a execução, "parcial").

**Janela de sincronização:** cada sincronização lê e agenda no Splunk só os turnos dos próximos N dias, configurável por equipe em **Splunk > Configurar > Escalonamento** (sugerido: 14; de 1 a 90). A Visão geral mostra o N em uso e a data final da janela. Escalas publicadas além dela aparecem como "Nenhum turno publicado no período" e só entram quando a janela as alcançar. A documentação do Splunk On-Call não define máximo de antecedência para override, então o teto de 90 dias é do plugin; janelas maiores fazem mais chamadas por sincronização (550 ms cada).

**Sem escala publicada:** quando a sincronização não encontra nenhum turno no período, o plugin esvazia a cobertura no Splunk: o passo 1 da policy passa a ser só o fallback (sem usuário base) e a rotation `Plantão365 - <equipe>` é apagada, para o Splunk não mostrar nem acionar alguém sem escala. Equipe que nunca teve turno processado (escala ainda sendo montada) também não é esvaziada. Sem fallback com conta no Splunk, ou com passos que o plugin não criou, nada é esvaziado e o histórico diz o motivo. Quando uma escala é publicada de novo, a sincronização reaplica a policy: recria a rotation e o passo do usuário base. Overrides que já começaram ou terminaram não são removidos (o Splunk não permite). Se o Splunk recusar apagar a rotation, ela fica órfã (fora da policy, sem efeito) e o slug é mantido para a restauração reaproveitá-la. A Visão geral mostra um alerta quando nenhum plantão publicado cobre o dia de hoje.

**Mudanças na escala:** o plugin ouve só os eventos da própria escala: publicada, alterada (edição de plantão, troca aprovada ou recálculo de feriado) e excluída (`schedule.published`, `schedule.changed`, `schedule.deleted`). Férias, exceções, feriados e horários não são ouvidos: o Plantão365 gera as críticas na escala e, quando ela muda, publica `schedule.changed`; a jornada do dia é reavaliada pelo job de 1 minuto. Cada evento marca a equipe para ressincronizar. O job (a cada 1 minuto) espera 2 minutos depois do último evento, para juntar várias edições, e sincroniza só as equipes com a integração ativa. Se essa execução falhar ou ficar parcial, tenta de novo em cerca de 1 hora. Desde a 1.13.0 o plugin não ouve mais os eventos de férias, folga, jornada, exceção de horário, troca, feriado e impacto; só os três da escala.

**Fallback:** quando a sincronização falha ou fica parcial, os membros escolhidos como fallback recebem e-mail (uma vez por dia por pessoa). O fallback de chamada no próprio Splunk é o passo 2 da policy gerenciada pelo plugin (cada usuário de fallback precisa ter conta no Splunk, achada pelo e-mail). Aplicar numa policy existente **substitui todos os passos**: a tela sempre pede confirmação antes e a API recusa (sem `confirmReplace`) quando a policy tem rotação, webhook, e-mail ou outra policy.

**Histórico:** cada execução (agendada, manual) fica registrada com resultado, período e o que foi feito em cada turno, em **Splunk > Histórico**.

## Fluxo completo de configuração

Num único item do menu (**Integrações > Splunk On-Call**), em abas (**Visão geral**, **Configuração**, **Membros**, **Avisos**, **Histórico**). A Visão geral mostra a *Preparação da integração*, com as etapas na ordem abaixo e um link para a tela de cada uma. Em ordem (nada precisa ser cadastrado à mão no Splunk On-Call):

1. **Configurar:** endereço da API, API ID e API key (obrigatórios; vêm de Integrations > API no Splunk) e escolha o time do Splunk e o usuário base (lista do time). Ao criar a política, o plugin cria também a routing key `plantao365-<equipe>` e a liga à política (a key salva na configuração, se houver, tem prioridade). A etapa permite conferir, trocar ou ligar de novo.
2. **Membros:** mostra cada membro da equipe como *Vinculado*, *Fora do time*, *Convite pendente* ou *Não encontrado* (sempre pelo e-mail). **Convidar** cria o usuário no Splunk (`POST /api-public/v1/user`, o Splunk envia o convite; o username vem do e-mail) e o adiciona ao time (`POST /api-public/v1/team/{team}/members`); quem já tem conta só é adicionado ao time.
3. **Escalonamento** (em Configurar): *Escalar para o fallback após (minutos)* é o tempo que a chamada toca para o plantonista antes de ir para o fallback (passo 2 da policy).
4. **Rotação:** mostra os horários do plantão da equipe (lidos do cadastro de escala, por dia da semana, sem edição aqui; dias com o mesmo horário viram um turno; plantão de 24 h termina um minuto antes do início; o plantão que cruza a meia-noite vai ao Splunk em dois turnos, até 00:00 e a partir de 00:00 no dia seguinte, porque o Splunk descarta em silêncio turno que atravessa a virada) e avisa se a rotation do Splunk ficou desatualizada. A rotation `Plantão365 - <equipe>` (`POST /api-public/v1/teams/{team}/rotations`, usuário base como único membro) é criada sozinha ao aplicar a política em Time e política, e o passo 1 passa a acioná-la; se a criação falhar, a política segue com o usuário base e a próxima aplicação tenta de novo. A routing key não fica mais nesta tela: vive em Configurar > Time e política. **Feriados** não cabem na máscara da rotation (só dia da semana e horário): quem cobre o feriado é o override gerado do plantão publicado, que já segue a escala do Plantão365.
5. **Overrides:** inalterado (seção acima); idempotente via `managed_overrides`.

A rotation só define a janela de cobertura; quem atende em cada plantão continua sendo decidido pelos overrides sobre o usuário base.

### Rotação com as pessoas (opcional)

Em **Configuração > Rotação > Rotação com as pessoas** (desligada por padrão, por equipe), as telas Rotations e On-Call Schedule do Splunk passam a mostrar quem está de plantão em cada dia:

- Cada janela regular do plantão (por dia da semana, dividida na meia-noite) vira um turno de um só dia da semana com `duration` de 7 dias, e a lista de membros traz o plantonista de cada semana, na ordem. As listas cobrem a janela de sincronização mais uma semana.
- O que foge da janela regular (feriado, exceção de data como 24/12 e 31/12, férias coletivas, troca de horário) não cabe na máscara: a posição daquela semana leva o usuário base e o plantão real continua como **override** sobre ele. Para o override ter quem substituir, turnos de **cobertura base** (usuário base) cobrem os intervalos fora das janelas regulares; nesses horários o horário comercial roteia para a policy do time todo.
- A API pública não atualiza rotation: quando a escala muda (plantonista, janela ou fim da cobertura das listas), o plugin cria uma rotation nova (`Plantão365 - <equipe> (data hora)`), liga o passo 1 da policy a ela e só então apaga a antiga. Se não conseguir criar a nova, os overrides cobrem todos os plantões, como com a opção desligada.
- Ao ligar, a próxima sincronização cria a rotation e passa a criar overrides só para o que foge do padrão; os overrides regulares antigos ainda não iniciados são removidos.
- **Não validado no Splunk real:** que a lista avança por semana de calendário com máscara de um dia e `duration = 7`, e que o override substitui o usuário base nos turnos de cobertura. Ligue primeiro numa equipe de teste e confira em Teams > Rotations e Scheduled Overrides.

### Policy única (opcional)

Em **Configuração > Rotação > Policy única** (desligada por padrão, por equipe; exige a política e o time do Splunk). Uma policy só carrega tudo, e a routing key fica sempre nela:

- A rotation com as pessoas (seção acima) ganha, nos intervalos fora do plantão, **um turno por membro** (`Comercial HH:MM-HH:MM (usuário)`); turnos de um membro só sobrepostos tocam todos. Membros seguem as regras do core: convite aceito (pendente só com a opção de incluir pendentes), participa do rodízio e já ingressou (`joined_at`); quem não tem conta no Splunk fica de fora. Mudar os membros recria a rotation.
- **Feriado, exceção de data (24/12, 31/12) e troca de horário** que caem no horário comercial viram override: cada membro é substituído pelo plantonista no trecho, então só ele (e o fallback) recebe. Já o trecho dentro da janela do plantão segue como no modo de rotação com as pessoas.
- **Férias, folga ou outra ausência** do membro viram override trocando-o por outro membro disponível no horário comercial do dia (onde o plantão de exceção já cobre, ele prevalece). Férias coletivas não geram override.
- A policy **"(horário comercial)"** criada pelo plugin é **apagada** ao ligar (e a sincronização tenta de novo se falhar), mas só depois de desligada e sem routing key apontando para ela. Policy que o plugin não criou não é tocada. Com a policy única ligada, o horário comercial por virada de key fica indisponível (a rota recusa com 409).
- Quando o usuário base também é membro, ele tem um único turno (de membro, sem `Cobertura base`) e o override do plantão sobre ele já cobre o horário comercial.
- Ao ligar, a routing key volta para a policy do plantão, o horário comercial por virada de key é desligado e a **jornada de trabalho** (troca do passo 1) e o job de virada deixam de rodar para a equipe; a sincronização religa o passo 1 à rotation. Ligar também liga a rotação com as pessoas. Desligar só devolve o controle aos jobs antigos (o horário comercial não volta sozinho).
- **Idempotência:** a sincronização repetida não muda nada (a rotation só é recriada quando o plano muda; overrides de membro são comparados por janela, substituto e usuário original). Se a lista de membros não carrega, a rotation não é atualizada ou a policy não pode ser religada (passo com webhook, e-mail ou outra policy), a execução **falha com a mensagem** e não altera mais nada: overrides já criados não são apagados e a próxima execução repete do mesmo ponto.
- O override do Splunk exige 30 minutos de antecedência: ausência ou exceção cadastrada em cima da hora só vale a partir do próximo horário.
- Os overrides de membro guardam o usuário substituído em `managed_overrides.base_username`. O usuário base continua nos turnos de cobertura para os overrides do plantão: use uma **conta de serviço dedicada**, não a de uma pessoa (ela também recebe chamada no horário comercial).
- **Não validado no Splunk real:** o mesmo da rotação com as pessoas, mais que um override de membro com o plantonista já de plantão no trecho não gera chamada duplicada. Teste primeiro numa equipe de teste.

**Limites conhecidos:** a rotation é criada uma vez, ao aplicar a política; não usamos endpoint de atualização (não o encontramos na API pública do Splunk On-Call). Se os horários da escala ou o usuário base mudarem depois, a tela Rotação avisa que o Splunk ficou com os antigos: ajuste os turnos em Teams > Rotations no Splunk, ou exclua a rotation lá e aplique a política de novo. Também não há rotation de feriado (a máscara só tem dia da semana e horário); feriados ficam por conta dos overrides gerados do plantão publicado. A lista de Membros faz uma consulta por membro (limite de 2 por segundo); usuários verificados ficam em cache por 5 minutos.

## Jornada de trabalho: todos são chamados

Durante a **jornada de trabalho** da equipe (Gestão > Escala, aba *Jornada de trabalho*, ex.: 08:00-12:00 e 13:30-18:00) o Splunk chama **todos os membros** (e não só o plantonista), exceto quem tem **férias, folga ou outro afastamento** no dia e, nas férias coletivas, ninguém é trocado (vale o plantão). Fora da jornada, vale o plantão de sempre.

- O Splunk não tem horário comercial na policy; o plugin troca os passos da policy dedicada: dentro da jornada o passo 1 lista os membros disponíveis (o fallback fica no passo 2, só para quem não está no passo 1); fora, volta à rotation com o usuário base e os overrides.
- A jornada do dia é a **exceção por data** da equipe (Escala > exceções), se ela tiver períodos; senão, a jornada padrão em **dia útil que não seja feriado**. Fim de semana e feriado só entram por exceção.
- O job de 1 minuto reavalia; só fala com o Splunk na entrada e na saída da jornada ou quando a lista de disponíveis muda (a assinatura do último estado fica em `team_config.workhours_applied`). Férias, folga e mudanças de jornada valem em até 1 minuto, sem depender de evento.
- Membro sem conta no Splunk (pelo e-mail) fica de fora e é registrado no log; se ninguém puder ser chamado, o passo normal é mantido. Se o Splunk falhar, tenta de novo no ciclo seguinte.
- Policy com passos que o plugin não criou (webhook, e-mail, outra policy) não é substituída; o log avisa. **Aplicar a política** em Configurar regrava o estado normal e a jornada reaplica no ciclo seguinte.
- Limite: alertas abertos antes da troca seguem o passo em que nasceram; só os novos usam a policy atual.

## Horário comercial (time todo) e plantão (plantonista + fallback)

Opcional, na aba **Configuração > Rotação > Horário comercial**. No expediente a chamada toca para **todos os membros vinculados da equipe ao mesmo tempo**; fora dele, em fins de semana e feriados, só o plantonista e o fallback (a policy de sempre).

- **Como:** duas policies e uma routing key. **Ligar horário comercial** cria a policy `Plantão365 - <equipe> (horário comercial)` (passo 1 com todos os membros vinculados, ver aba Membros; fallback no passo 2 só se não for do time) e aponta a routing key para a policy certa conforme o horário. Overrides não servem para isso: eles só trocam uma pessoa por outra, não mudam quem é acionado.
- **Quando é expediente:** vem do Plantão365, sem configuração nova. É o que sobra fora da janela do plantão da equipe (Gestão > Escala > Horário do plantão; padrão: dias úteis 8h às 18h). Segue a mesma precedência do core: **exceção de horário da data** (ex.: 24/12 com plantão a partir das 12h), **feriado** (horário de feriado de Gestão > Escala, 8h às 8h por padrão) e, por fim, o horário do dia da semana. Fuso `America/Sao_Paulo`.
- **A virada:** o job (a cada 1 minuto) compara o modo vigente com o último aplicado e só chama o Splunk quando muda (atualiza a routing key; falha tenta de novo em 5 minutos). Só troca as duas policies do plugin nos targets da key; outros targets são preservados.
- **Overrides** continuam sobre a policy do plantão e não mudam.
- **Desligar** devolve a routing key à policy do plantão antes de desativar (se falhar, continua ligado).
- **Limites:** a policy do horário comercial é reaplicada só ao clicar em **Atualizar membros** (quando alguém entra ou sai, ou é convidado). Se alguém mudar a routing key à mão no Splunk, a correção vem na próxima virada, não antes. O Rules Engine do Splunk não é usado (não está na API pública).

## Avisos por e-mail do plantão

Na aba **Avisos**, listagem de regras (até 10) por equipe, com cadastro em tela própria (**Novo aviso**): *antes de o plantão começar* (de 1 minuto a 7 dias), *no início* e *depois que termina* (0 = no fim, até 7 dias), cada uma para o **plantonista** e/ou o **fallback** (o mesmo definido na etapa Escalonamento da Configuração). Há uma sugestão (24 h e 1 h antes e no início). Sem regras, nada é enviado.

- Rodam no job de 1 minuto e dependem só da escala publicada, não do Splunk nem de credenciais.
- Cada aviso sai uma vez por turno, regra e pessoa (`reminder_log`, mais `dedupeKey` na outbox do kernel). Editar o turno ou o job rodar de novo não repete e-mail já enviado.
- Só envia o que venceu nas últimas 2 horas: ativar uma regra não dispara e-mail de plantão antigo; "antes" não sai depois de o turno começar.
- **Avisos enviados** (botão na aba Avisos) abre uma listagem própria, com busca, filtro por destinatário e paginação, dos 100 mais recentes.

## Credenciais e criptografia

A configuração fica na aba **Configuração** (etapas Conexão, Time e política, Rotação e Escalonamento) (permissão `splunk-on-call.config:manage`, por equipe). API ID e API key (e a routing key, opcional) são configuradas na tela do plugin e guardadas cifradas (AES-256-GCM, envelope DEK/KEK, AAD por equipe e campo). A API nunca devolve o valor; a tela mostra só os últimos 4 caracteres.

Gere a chave mestra e guarde-a como secret do host (nunca no repositório):

```sh
node -e "console.log('1:' + require('crypto').randomBytes(32).toString('base64'))"
```

Rotação: acrescente uma versão maior (`1:<antiga>,2:<nova>`). Novos valores usam a maior versão; os antigos continuam legíveis até serem regravados. Remova a versão antiga só depois de regravar tudo.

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

## Licença

AGPL-3.0-only.
