# Splunk On-Call: plugin do Plantão365

Troca quem recebe a chamada no Splunk On-Call conforme a escala de plantão publicada, numa cadência diária, semanal ou mensal, com fallback para notificar usuários extras.

> **Status: em desenvolvimento.** Configuração por equipe, sincronização por cadência e por mudança na escala, status e histórico.

## Requisitos

- Plantão365 com o kernel de plugins (contrato `^2.0.0`, ainda na branch `feat/microkernel-plugins`).
- Node 22 ou mais novo.
- `SPLUNK_PLUGIN_KEK` no ambiente do host (veja abaixo). Sem ela o plugin sobe, mas a integração fica indisponível.

## Como funciona

O Splunk On-Call não tem "definir quem está de plantão". O plugin usa **overrides agendados** numa **policy dedicada**:

1. No Splunk, crie uma escalation policy só para o Plantão365, com um **usuário base** (ex.: `plantao365-base`) como único alvo do primeiro passo. Os alertas que devem seguir a escala roteiam para essa policy.
2. Em **Splunk > Configurar**, informe o slug da policy (`pol-...`), o username do usuário base, API ID e API key (a chave precisa de escrita; só admins do Splunk criam) e a cadência.
3. A cada ciclo (diário, semanal ou mensal, na hora configurada, fuso `America/Sao_Paulo`) o plugin lê os turnos publicados até o fim da **próxima** unidade (amanhã, semana ou mês seguinte) e, para cada turno, cria um override do usuário base atribuído ao plantonista na policy. O plantonista é achado no Splunk pelo **e-mail** (precisa existir e estar verificado).
4. É idempotente: mantém o que já está certo, cria o que falta e remove só o que o próprio plugin criou e deixou de valer (`managed_overrides`).

Limites do Splunk: 2 chamadas por segundo (o plugin espera 550 ms entre chamadas e refaz 429/5xx) e override só com mais de 30 minutos de antecedência (turno que já começou sem cobertura vira "ignorado" e a execução, "parcial").

**Mudanças na escala:** publicar uma escala, editar um plantão, aprovar uma troca, recalcular por feriado ou férias e qualquer impacto em escala publicada (`schedule.published`, `shift.changed`, `swap.approved`, `shifts.recalculated`, `schedule.impact`) marcam a equipe para ressincronizar. O job (a cada 1 minuto) espera 2 minutos depois do último evento, para juntar várias edições, e sincroniza só as equipes com a integração ativa. Se essa execução falhar ou ficar parcial, tenta de novo em cerca de 1 hora.

**Fallback:** quando a sincronização falha ou fica parcial, os membros escolhidos como fallback recebem e-mail (uma vez por dia por pessoa). Para o fallback de chamada no próprio Splunk, adicione os usuários extras como passos seguintes da policy (o atraso em minutos é do Splunk). O plugin não edita a policy.

**Histórico:** cada execução (agendada, manual) fica registrada com resultado, período e o que foi feito em cada turno, em **Splunk > Histórico**.

## Credenciais e criptografia

A configuração fica em **Splunk > Configurar** (permissão `splunk-on-call.config:manage`, por equipe). API ID, API key e routing key são configuradas na tela do plugin e guardadas cifradas (AES-256-GCM, envelope DEK/KEK, AAD por equipe e campo). A API nunca devolve o valor; a tela mostra só os últimos 4 caracteres.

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

Os SDKs `@plantao365/plugin-sdk` e `@plantao365/web-sdk` vêm de `vendor/` (mesmo molde do plugin-emergency-contacts).

## Licença

AGPL-3.0-only.
