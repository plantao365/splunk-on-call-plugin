# Contribuindo

## Fluxo

1. Todo o trabalho entra na branch `main` por pull request.
2. Antes de abrir PR ou fazer push, rode:
   ```bash
   npm run typecheck && npm test && npm run build
   ```
3. Mantenha mudanças pequenas e com testes (`*.test.ts(x)` ao lado do código).
4. Mudanças de banco: novo par `NNNN_nome.up.sql` / `.down.sql` em `migrations/`; nunca edite uma migração já publicada. Da 0006 em diante o SQL deve ser idempotente (`if not exists` / `if exists` em tabela, índice e coluna); `server/migrations.test.ts` confere. As tabelas ficam no schema `plugin_splunk_on_call`.
5. Faça o merge do PR com **merge commit**, sem squash: o semantic-release lê o tipo de cada commit.

## Convenções

- Código (identificadores, arquivos, rotas, chaves JSON) em inglês; texto para o usuário, comentários, nomes de teste, commits e docs em pt-BR.
- Mantenha o `root` absoluto em `web/vite.config.ts`.

## Commits

Cada commit segue **Gitmoji + Conventional Commits**:

```
<gitmoji> tipo(escopo): descrição curta no imperativo
```

- O gitmoji vem **primeiro** na linha de assunto e define a versão publicada.
- Assunto com no máximo 100 caracteres.
- `tipo`: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`, `build`, `perf`.
- `escopo`: `server`, `web`, `db`, `ci`, etc.

Exemplos:

```
✨ feat(server): sincroniza a escala com o Splunk
🐛 fix(web): corrige cálculo do ciclo semanal
📝 docs: atualiza instruções de instalação
```

## Versionamento e release

| Gitmoji                                   | Versão      |
| ----------------------------------------- | ----------- |
| 💥 `:boom:` (breaking change)             | major       |
| ✨ `:sparkles:` (funcionalidade)          | minor       |
| 🐛 `:bug:`, 🚑️ `:ambulance:`, 🔒️ `:lock:` | patch       |
| demais (📝 ♻️ ✅ 🔧 …)                    | sem release |

A cada push em `main`, o workflow [ci](.github/workflows/ci.yml) valida (tipos, testes, build) e roda o semantic-release, que:

1. grava a nova versão em `package.json` e `plantao365.plugin.json`;
2. atualiza o `CHANGELOG.md`, gera o `.p365` e o assina (`.p365.sig`);
3. publica os dois no GitHub Packages, como `@plantao365/plugin-splunk-on-call`;
4. cria a tag `vX.Y.Z` e publica o GitHub Release com os mesmos arquivos anexados.

### Release candidate (mudança de grande impacto)

Para os usuários testarem antes de a mudança chegar na `main`, crie uma branch `rc-<nome>` (só letras minúsculas, dígitos e hífen, por exemplo `rc-permissoes`) e dê push. O [ci](.github/workflows/ci.yml) valida e publica um pré-release `X.Y.Z-rc-<nome>.N`: tag, GitHub Release marcado como pré-release com o `.p365` e o `.p365.sig`, e pacote npm na dist-tag `rc-<nome>` (`latest` só muda pela `main`). A RC não gera commit de release nem altera o `CHANGELOG.md`; a versão final sai no merge para a `main`. Quem quiser testar baixa o `.p365` do pré-release e instala (CLI ou "Instalar de arquivo"). Anuncie a RC em Discussions › Announcements e apague a branch depois do merge. As releases do repositório são imutáveis: a tag `vX.Y.Z-rc-<nome>.N` não pode ser recriada, nem apagando o release. Um nome de branch `rc-*` gera cada versão uma única vez (novos pushes na mesma branch seguem em `.2`, `.3`...); para repetir um teste, use outro nome.

### Chave de assinatura

O release usa o secret `PLUGIN_SIGNING_KEY` do repositório (chave privada Ed25519 em PEM); sem ele o job falha antes de publicar. Para criar ou trocar:

```sh
npx plantao-plugin keygen --out ~/.plantao365-publisher   # imprime a chave pública
gh secret set PLUGIN_SIGNING_KEY --repo plantao365/splunk-on-call-plugin < ~/.plantao365-publisher/plugin-signing.pem
```

Guarde a chave privada em um cofre. O Plantão365 2.0 não verifica a assinatura de pacote, mas o release segue assinando para quando a verificação voltar; nessa hora, a chave pública é a que cada instância cadastra. Rodar o `keygen` na mesma pasta sobrescreve a chave, e trocá-la obriga as instâncias a cadastrar a nova.

Não edite a versão, o `CHANGELOG.md` nem os commits `🔖 chore(release)` à mão. Mudou a faixa de `kernelApi` no manifesto de forma incompatível? Use 💥.

Nunca commite `.env`, chaves (`.pem`) ou pacotes gerados.
