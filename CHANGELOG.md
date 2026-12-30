# [v2.6.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v2.5.0...v2.6.0) (2026-12-30)

## ✨ New Features
- [`17192be`](https://github.com/plantao365/splunk-on-call-plugin/commit/17192be)  feat(server): expurga histórico de sincronizações antigo (retenção) (Issues: [`#102`](https://github.com/plantao365/splunk-on-call-plugin/issues/102))

## 🐛 Bug Fixes
- [`c8122c6`](https://github.com/plantao365/splunk-on-call-plugin/commit/c8122c6)  fix(server): limita resposta e bloqueia SSRF por DNS no provider Splunk (Issues: [`#98`](https://github.com/plantao365/splunk-on-call-plugin/issues/98) [`#99`](https://github.com/plantao365/splunk-on-call-plugin/issues/99))
- [`f86f5cd`](https://github.com/plantao365/splunk-on-call-plugin/commit/f86f5cd)  fix(server): não devolver a routing key em claro em /policy (Issues: [`#100`](https://github.com/plantao365/splunk-on-call-plugin/issues/100))
- [`4608302`](https://github.com/plantao365/splunk-on-call-plugin/commit/4608302)  fix(server): não persistir o corpo cru do Splunk em error_message (Issues: [`#103`](https://github.com/plantao365/splunk-on-call-plugin/issues/103))

# [v2.5.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v2.4.0...v2.5.0) (2026-12-28)

## ✨ New Features
- [`fcb93d3`](https://github.com/plantao365/splunk-on-call-plugin/commit/fcb93d3)  feat: ferramentas de alteração para assistentes de IA (MCP)

# [v2.4.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v2.3.1...v2.4.0) (2026-12-27)

## ✨ New Features
- [`a3b5faa`](https://github.com/plantao365/splunk-on-call-plugin/commit/a3b5faa)  feat: ferramentas de consulta para assistentes de IA (MCP)

# [v2.3.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v2.3.0...v2.3.1) (2026-12-23)

## 🐛 Bug Fixes
- [`34c8c71`](https://github.com/plantao365/splunk-on-call-plugin/commit/34c8c71)  fix(rotation): criação da rotação com as pessoas não esbarra na própria trava

# [v2.3.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v2.2.3...v2.3.0) (2026-12-23)

## ✨ New Features
- [`319b749`](https://github.com/plantao365/splunk-on-call-plugin/commit/319b749)  feat(web): configuração vira assistente com revisão e ativação em um clique

# [v2.2.3](https://github.com/plantao365/splunk-on-call-plugin/compare/v2.2.2...v2.2.3) (2026-12-23)

## 🐛 Bug Fixes
- [`21333f4`](https://github.com/plantao365/splunk-on-call-plugin/commit/21333f4)  fix(web): status da rotação igual na Configuração e na Visão geral

# [v2.2.2](https://github.com/plantao365/splunk-on-call-plugin/compare/v2.2.1...v2.2.2) (2026-12-23)

## 🐛 Bug Fixes
- [`b0f6b29`](https://github.com/plantao365/splunk-on-call-plugin/commit/b0f6b29)  fix(config): pede confirmação quando a política adotada tem passos manuais

# [v2.2.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v2.2.0...v2.2.1) (2026-12-22)

## 🐛 Bug Fixes
- [`c845fe1`](https://github.com/plantao365/splunk-on-call-plugin/commit/c845fe1)  fix(config): salva a conexão no primeiro uso e marca a etapa após o teste

# [v2.2.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v2.1.0...v2.2.0) (2026-12-22)

## ✨ New Features
- [`d50604a`](https://github.com/plantao365/splunk-on-call-plugin/commit/d50604a)  feat(core): acesso ao core só pelo contrato público do app 2.8

# [v2.1.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v2.0.0...v2.1.0) (2026-12-10)

## ✨ New Features
- [`4e90f66`](https://github.com/plantao365/splunk-on-call-plugin/commit/4e90f66)  feat(crypto): declara acessos crypto:encrypt e crypto:decrypt do core

# [v2.0.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.29.1...v2.0.0) (2026-12-10)

## 💥 Breaking Changes
- [`26f21ce`](https://github.com/plantao365/splunk-on-call-plugin/commit/26f21ce)  feat(crypto): usa a criptografia do core (ctx.crypto) e remove SPLUNK_PLUGIN_KEK

# [v1.29.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.29.0...v1.29.1) (2026-12-08)

## 🐛 Bug Fixes
- [`30dace2`](https://github.com/plantao365/splunk-on-call-plugin/commit/30dace2)  fix(web): datas sempre em dd/MM/yyyy no histórico de sincronizações

# [v1.29.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.28.0...v1.29.0) (2026-12-08)

## ✨ New Features
- [`5ca5c4b`](https://github.com/plantao365/splunk-on-call-plugin/commit/5ca5c4b)  feat(sync): 2ª chamada quando o fallback está de plantão no turno (Issues: [`#74`](https://github.com/plantao365/splunk-on-call-plugin/issues/74))

# [v1.28.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.27.0...v1.28.0) (2026-12-08)

## ✨ New Features
- [`cb0e5f7`](https://github.com/plantao365/splunk-on-call-plugin/commit/cb0e5f7)  feat(web): fallback lista só membros do rodízio, com foto e e-mail

# [v1.27.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.26.1...v1.27.0) (2026-12-08)

## ✨ New Features
- [`f534f84`](https://github.com/plantao365/splunk-on-call-plugin/commit/f534f84)  feat(sync): horizonte acima de 90 dias com lotes e agendamento do que passa do limite

# [v1.26.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.26.0...v1.26.1) (2026-12-08)

## 🐛 Bug Fixes
- [`eb5eb76`](https://github.com/plantao365/splunk-on-call-plugin/commit/eb5eb76)  fix(web): frequência da sincronização em etapa própria e leiaute corrigido

# [v1.26.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.25.2...v1.26.0) (2026-12-08)

## ✨ New Features
- [`5c5d30d`](https://github.com/plantao365/splunk-on-call-plugin/commit/5c5d30d)  feat(sync): frequência da sincronização configurável por equipe

# [v1.25.2](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.25.1...v1.25.2) (2026-12-08)

## 🐛 Bug Fixes
- [`154254e`](https://github.com/plantao365/splunk-on-call-plugin/commit/154254e)  fix(policy): reaplica a política no Splunk ao salvar fallback ou atraso 
- [`4eb301a`](https://github.com/plantao365/splunk-on-call-plugin/commit/4eb301a)  fix(web): avisa na configuração quando a política do Splunk não foi reaplicada

# [v1.25.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.25.0...v1.25.1) (2026-12-08)

## 🐛 Bug Fixes
- [`dfbee28`](https://github.com/plantao365/splunk-on-call-plugin/commit/dfbee28)  fix(web): fila da Visão geral mostra só pendente e em processamento

# [v1.25.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.24.3...v1.25.0) (2026-12-08)

## ✨ New Features
- [`9dd032b`](https://github.com/plantao365/splunk-on-call-plugin/commit/9dd032b)  feat(web): fila de sincronização das últimas 24 h na Visão geral

# [v1.24.3](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.24.2...v1.24.3) (2026-12-07)

## 🐛 Bug Fixes
- [`5899479`](https://github.com/plantao365/splunk-on-call-plugin/commit/5899479)  fix(sync): 5xx na atribuição falha só o turno 
- [`3991836`](https://github.com/plantao365/splunk-on-call-plugin/commit/3991836)  fix(rotation): turnos da rotação partem do mesmo start (hoje 00:00)

# [v1.24.2](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.24.1...v1.24.2) (2026-12-07)

## 🐛 Bug Fixes
- [`9b1ff18`](https://github.com/plantao365/splunk-on-call-plugin/commit/9b1ff18)  fix(rotation): compara rotação aplicada sem depender da ordem das chaves 
- [`325c92e`](https://github.com/plantao365/splunk-on-call-plugin/commit/325c92e)  fix(deps): atualiza plugin-sdk vendorizado com ctx.core

# [v1.24.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.24.0...v1.24.1) (2026-12-07)

## 🐛 Bug Fixes
- [`2bae859`](https://github.com/plantao365/splunk-on-call-plugin/commit/2bae859)  fix(sync): erro 5xx do Splunk informa endpoint e motivo

# [v1.24.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.23.0...v1.24.0) (2026-12-05)

## ✨ New Features
- [`12d68ce`](https://github.com/plantao365/splunk-on-call-plugin/commit/12d68ce)  feat(web): destaca aviso de sem plantão ativo hoje

# [v1.23.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.22.0...v1.23.0) (2026-12-05)

## ✨ New Features
- [`4ab137d`](https://github.com/plantao365/splunk-on-call-plugin/commit/4ab137d)  feat(web): Time e política e Rotação seguem o mockup aprovado

# [v1.22.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.21.2...v1.22.0) (2026-12-05)

## ✨ New Features
- [`08b61ea`](https://github.com/plantao365/splunk-on-call-plugin/commit/08b61ea)  feat(web): nova etapa Rotação com modo de chamada único e prévia da semana

# [v1.21.2](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.21.1...v1.21.2) (2026-12-05)

## 🐛 Bug Fixes
- [`fc08bf7`](https://github.com/plantao365/splunk-on-call-plugin/commit/fc08bf7)  fix(sync): registra início da sincronização e recria rotação desatualizada

# [v1.21.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.21.0...v1.21.1) (2026-12-05)

## 🐛 Bug Fixes
- [`6cab700`](https://github.com/plantao365/splunk-on-call-plugin/commit/6cab700)  fix(policy): policy única apaga a policy do horário comercial e não duplica o usuário base

# [v1.21.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.20.0...v1.21.0) (2026-12-04)

## ✨ New Features
- [`c545670`](https://github.com/plantao365/splunk-on-call-plugin/commit/c545670)  feat(policy): policy única com horário comercial na rotation e overrides de exceção e férias 

## 🐛 Bug Fixes
- [`75aeb89`](https://github.com/plantao365/splunk-on-call-plugin/commit/75aeb89)  fix(policy): policy única falha sem alterar o Splunk quando não consegue atualizar a rotação

# [v1.20.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.19.1...v1.20.0) (2026-12-04)

## ✨ New Features
- [`fef85fc`](https://github.com/plantao365/splunk-on-call-plugin/commit/fef85fc)  feat(rotation): rotação com as pessoas reais do plantão (opcional por equipe)

# [v1.19.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.19.0...v1.19.1) (2026-12-04)

## 🐛 Bug Fixes
- [`fcfb17b`](https://github.com/plantao365/splunk-on-call-plugin/commit/fcfb17b)  fix(workhours): jornada respeita includePendingMembers da equipe 
- [`e9b54a8`](https://github.com/plantao365/splunk-on-call-plugin/commit/e9b54a8)  fix(members): chamada do Splunk só para quem participa do rodízio e já ingressou 
- [`14f09ea`](https://github.com/plantao365/splunk-on-call-plugin/commit/14f09ea)  fix(routing): modo do horário respeita exceção de data e horário de feriado

# [v1.19.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.18.0...v1.19.0) (2026-12-04)

## ✨ New Features
- [`920a6b9`](https://github.com/plantao365/splunk-on-call-plugin/commit/920a6b9)  feat(status): alerta de sem plantão hoje e apagar rotation em melhor esforço 

## 🐛 Bug Fixes
- [`a21bf06`](https://github.com/plantao365/splunk-on-call-plugin/commit/a21bf06)  fix(rotation): lê o id do grupo em groupId e repete a exclusão da rotation órfã 
- [`4ddbcee`](https://github.com/plantao365/splunk-on-call-plugin/commit/4ddbcee)  fix(rotation): esvazia só quem já teve turno e confere turnos da rotation pela listagem

# [v1.18.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.17.2...v1.18.0) (2026-12-04)

## ✨ New Features
- [`b1f5069`](https://github.com/plantao365/splunk-on-call-plugin/commit/b1f5069)  feat(sync): esvazia a cobertura do Splunk quando a equipe fica sem escala

# [v1.17.2](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.17.1...v1.17.2) (2026-12-04)

## 🐛 Bug Fixes
- [`b5f583f`](https://github.com/plantao365/splunk-on-call-plugin/commit/b5f583f)  fix(rotation): recria a rotation existente sem turnos ao reaplicar a política

# [v1.17.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.17.0...v1.17.1) (2026-12-04)

## 🐛 Bug Fixes
- [`b033c72`](https://github.com/plantao365/splunk-on-call-plugin/commit/b033c72)  fix(rotation): divide plantão que cruza a meia-noite e detecta rotation sem turnos

# [v1.17.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.16.0...v1.17.0) (2026-12-04)

## ✨ New Features
- [`480d082`](https://github.com/plantao365/splunk-on-call-plugin/commit/480d082)  feat(rotation): rotação do plugin criada automaticamente ao aplicar a política (Issues: [`#43`](https://github.com/plantao365/splunk-on-call-plugin/issues/43))

# [v1.16.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.15.0...v1.16.0) (2026-12-04)

## ✨ New Features
- [`110b243`](https://github.com/plantao365/splunk-on-call-plugin/commit/110b243)  feat(business-hours): time todo no expediente e plantonista + fallback fora dele

# [v1.15.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.14.0...v1.15.0) (2026-12-04)

## ✨ New Features
- [`97a7c23`](https://github.com/plantao365/splunk-on-call-plugin/commit/97a7c23)  feat(status): marca a routing key como ligada e simplifica o passo Time e política 
- [`dc9ed91`](https://github.com/plantao365/splunk-on-call-plugin/commit/dc9ed91)  feat(status): mostra o nome do time do Splunk na Visão geral

# [v1.14.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.13.1...v1.14.0) (2026-12-04)

## ✨ New Features
- [`3a72a3c`](https://github.com/plantao365/splunk-on-call-plugin/commit/3a72a3c)  feat(sync): horizonte de sincronização configurável por equipe

# [v1.13.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.13.0...v1.13.1) (2026-12-03)

## 🐛 Bug Fixes
- [`6aa49b3`](https://github.com/plantao365/splunk-on-call-plugin/commit/6aa49b3)  fix(provider): inclui o motivo devolvido pelo Splunk no erro 4xx

# [v1.13.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.12.1...v1.13.0) (2026-12-03)

## ✨ New Features
- [`6558a8c`](https://github.com/plantao365/splunk-on-call-plugin/commit/6558a8c)  feat(events): plugin ouve só os eventos da escala (Issues: [`#35`](https://github.com/plantao365/splunk-on-call-plugin/issues/35))

# [v1.12.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.12.0...v1.12.1) (2026-12-03)

## 🐛 Bug Fixes
- [`1f58308`](https://github.com/plantao365/splunk-on-call-plugin/commit/1f58308)  fix(events): ressincroniza o Splunk quando escala publicada é excluída

# [v1.12.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.11.0...v1.12.0) (2026-12-03)

## ✨ New Features
- [`21d7141`](https://github.com/plantao365/splunk-on-call-plugin/commit/21d7141)  feat(policy): cria e liga a routing key ao criar a policy

# [v1.11.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.10.0...v1.11.0) (2026-12-03)

## ✨ New Features
- [`980627e`](https://github.com/plantao365/splunk-on-call-plugin/commit/980627e)  feat(events): ressincroniza ao mudar férias, folga e horário de trabalho 
- [`7909755`](https://github.com/plantao365/splunk-on-call-plugin/commit/7909755)  feat(workhours): chama todos os membros disponíveis na jornada de trabalho

# [v1.10.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.9.1...v1.10.0) (2026-12-03)

## ✨ New Features
- [`314293d`](https://github.com/plantao365/splunk-on-call-plugin/commit/314293d)  feat(web): move avisos enviados para tela própria com paginação 

## 🐛 Bug Fixes
- [`7fac3bd`](https://github.com/plantao365/splunk-on-call-plugin/commit/7fac3bd)  fix(web): spinner sem cor fixa para passar no lint de estilo

# [v1.9.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.9.0...v1.9.1) (2026-12-03)

## 🐛 Bug Fixes
- [`52c3868`](https://github.com/plantao365/splunk-on-call-plugin/commit/52c3868)  fix(web): prefixa variável da badge com --plg- para passar no lint de estilo

# [v1.9.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.8.0...v1.9.0) (2026-12-03)

## ✨ New Features
- [`a60e4e7`](https://github.com/plantao365/splunk-on-call-plugin/commit/a60e4e7)  feat(routing-key): cria ou atualiza a routing key de forma idempotente

# [v1.8.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.7.0...v1.8.0) (2026-12-03)

## ✨ New Features
- [`ca1b5c7`](https://github.com/plantao365/splunk-on-call-plugin/commit/ca1b5c7)  feat(sync): alertas de sync defasado, poda de deriva, frescor na tela e métricas (Issues: [`#22`](https://github.com/plantao365/splunk-on-call-plugin/issues/22))

# [v1.7.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.6.0...v1.7.0) (2026-12-03)

## ✨ New Features
- [`ae62380`](https://github.com/plantao365/splunk-on-call-plugin/commit/ae62380)  feat(provider): circuit breaker, jitter, Retry-After e orçamento de tempo no sync (Issues: [`#21`](https://github.com/plantao365/splunk-on-call-plugin/issues/21))

# [v1.6.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.5.1...v1.6.0) (2026-12-03)

## ✨ New Features
- [`380516d`](https://github.com/plantao365/splunk-on-call-plugin/commit/380516d)  feat(sync): torna idempotente o fluxo de integração com o Splunk (Issues: [`#17`](https://github.com/plantao365/splunk-on-call-plugin/issues/17))

# [v1.5.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.5.0...v1.5.1) (2026-12-02)

## 🐛 Bug Fixes
- [`cf29c65`](https://github.com/plantao365/splunk-on-call-plugin/commit/cf29c65)  fix(config): resultado de Testar conexão da configuração em toast (#14) (Issues: [`#14`](https://github.com/plantao365/splunk-on-call-plugin/issues/14))

# [v1.5.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.4.0...v1.5.0) (2026-12-02)

## ✨ New Features
- [`440de63`](https://github.com/plantao365/splunk-on-call-plugin/commit/440de63)  feat(plugin): vincula membros, cria rotação e envia avisos de plantão 
- [`9471b5f`](https://github.com/plantao365/splunk-on-call-plugin/commit/9471b5f)  feat(config): usuário base em lista do time, routing key na Rotação e ajuda de credenciais 
- [`0d34e9c`](https://github.com/plantao365/splunk-on-call-plugin/commit/0d34e9c)  feat(config): botão Testar conexão e orientação sobre a criação da política 
- [`ab6bf03`](https://github.com/plantao365/splunk-on-call-plugin/commit/ab6bf03)  feat(reminders): aviso N minutos depois do fim do plantão 
- [`aa77561`](https://github.com/plantao365/splunk-on-call-plugin/commit/aa77561)  feat(reminders): avisos em listagem e cadastro dentro da configuração 

## 🐛 Bug Fixes
- [`768c883`](https://github.com/plantao365/splunk-on-call-plugin/commit/768c883)  fix(web): evita que FormSection apague a cor e o tamanho dos textos 
- [`8448f7e`](https://github.com/plantao365/splunk-on-call-plugin/commit/8448f7e)  fix(config): torna a routing key opcional 
- [`03e6ecc`](https://github.com/plantao365/splunk-on-call-plugin/commit/03e6ecc)  fix(migrations): torna a 0006 idempotente e adiciona teste de guarda 
- [`3cc29e4`](https://github.com/plantao365/splunk-on-call-plugin/commit/3cc29e4)  fix(config): usa token de cor na borda das abas 
- [`8d84e35`](https://github.com/plantao365/splunk-on-call-plugin/commit/8d84e35)  fix(rotation): avisa rotação desatualizada, trata username em uso e cacheia consulta de membros

# [v1.4.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.3.1...v1.4.0) (2026-12-02)

## ✨ New Features
- [`fe80804`](https://github.com/plantao365/splunk-on-call-plugin/commit/fe80804)  feat(sync): troca da chamada antes ou depois do início do plantão

# [v1.3.1](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.3.0...v1.3.1) (2026-12-02)

## 🐛 Bug Fixes
- [`86f9fbf`](https://github.com/plantao365/splunk-on-call-plugin/commit/86f9fbf)  fix(sync): grava assignments do histórico como array jsonb

# [v1.3.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.2.0...v1.3.0) (2026-12-02)

## ✨ New Features
- [`963e831`](https://github.com/plantao365/splunk-on-call-plugin/commit/963e831)  feat(web): declara a seção Integrações no manifesto (Issues: [`plantao365/app#130`](https://github.com/plantao365/app/issues/130))

# [v1.2.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.1.0...v1.2.0) (2026-12-02)

## ✨ New Features
- [`6dae991`](https://github.com/plantao365/splunk-on-call-plugin/commit/6dae991)  feat(policy): cria e mantém a policy dedicada no Splunk

# [v1.1.0](https://github.com/plantao365/splunk-on-call-plugin/compare/v1.0.0...v1.1.0) (2026-12-02)

## ✨ New Features
- [`68cc97c`](https://github.com/plantao365/splunk-on-call-plugin/commit/68cc97c)  feat(sync): provider Splunk On-Call, job de cadência e histórico 
- [`2ff67dc`](https://github.com/plantao365/splunk-on-call-plugin/commit/2ff67dc)  feat(sync): ressincroniza ao mudar a escala (eventos do kernel)

# v1.0.0 (2026-12-02)

## ✨ New Features
- [`545a30c`](https://github.com/plantao365/splunk-on-call-plugin/commit/545a30c)  feat(config): aba de configuração com credenciais cifradas
