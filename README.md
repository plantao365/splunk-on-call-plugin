# Splunk On-Call: plugin do Plantão365

Troca quem recebe a chamada no Splunk On-Call conforme a escala de plantão publicada, numa cadência diária, semanal ou mensal, com fallback para notificar usuários extras.

> **Status: em desenvolvimento.** Já tem a tela de status e a configuração por equipe (conexão, credenciais cifradas, cadência e fallback). Sincronização com o Splunk, histórico e fallback efetivo ainda não existem.

## Requisitos

- Plantão365 com o kernel de plugins (contrato `^2.0.0`, ainda na branch `feat/microkernel-plugins`).
- Node 22 ou mais novo.
- `SPLUNK_PLUGIN_KEK` no ambiente do host (veja abaixo). Sem ela o plugin sobe, mas a integração fica indisponível.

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
