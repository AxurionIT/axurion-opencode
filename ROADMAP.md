# Roadmap Axurion OpenCode

## Plugins — validação e próximos passos (Issue #1)

A avaliação de 29/11/2026 usa a release `axurion-v2.4.2` e compara amostras com o OpenCode oficial `v2.4.2`; não estabelece compatibilidade com todo o catálogo. O ciclo npm de instalação, listagem, detecção e aplicação de atualização e remoção foi verificado com registry local isolado. O Context7 `0.2.2` foi instalado e ativado; seu MCP retornou `needs_auth` no ambiente sem conta.

| Caso / superfície | Evidência existente | Limite / situação |
| --- | --- | --- |
| Linux x64, binário publicado | Ciclo npm com registry local; Context7 0.2.2 instalado e ativado. | OAuth e consulta real pendentes; não cobre todo plugin. |
| Git local, Linux x64 | Pacote pronto com SHA completo. | GitHub bem-sucedido, preparo e ciclo de release completos pendentes. |
| TUI, Linux x64 | Fixture local renderizou um slot. | Captura PTY repetida inconclusiva; plugin TUI de terceiros pendente. |
| macOS e Windows | Não validados nesse ensaio. | Pendentes. |
| Desktop / GUI | Release Axurion distribui apenas CLI. | Cliente Desktop compatível e plugin GUI pendentes. |

A suíte `packages/cli/test/axurion-plugin-cycle.test.ts` exercita registry npm em loopback e Git local, incluindo `list`, `check`, atualização de `@latest` e de branch Git, remoção e versão exata que permanece fixada. `plugin-config-lifecycle.test.ts` verifica preservação de comentários e chaves JSONC. O gate de release executa ambos contra a fonte reconstruída quando há build; `check-test` está desabilitado neste repositório. A execução remota desse gate para uma nova release ainda não foi verificada.

A suíte MCP do core cobre conexão, remoção, reconexão e recarga do serviço, eventos e exposição de skills anunciadas por um servidor MCP. Ela não demonstra, por si só, o ciclo completo de um plugin externo instalado que registra skill e MCP e é removido e readicionado no mesmo processo. OAuth, consulta real ao Context7 e renderização TUI de terceiros também exigem validação própria.

Passos manuais para autenticação, consulta real e TUI estão no [README](README.md#verificação-manual-context7-e-tui). Registre resultados por plataforma e versão somente após executar e verificar os ensaios.

Pendências de validação e investigação:

- Autenticar o Context7 e executar uma consulta real. Validar um plugin TUI de terceiros; a fixture local renderizou um slot, mas a repetição da captura PTY ficou inconclusiva. Validar GUI com cliente Desktop compatível; a release Axurion distribui apenas CLI.
- Reproduzir npm, Git sem preparo e Git com preparo no ciclo de release, incluindo atualização efetiva, preservação JSONC, recarga assíncrona, coexistência com OpenCode oficial e isolamento de credenciais. Git local com pacote pronto e SHA completo foi validado; instalação GitHub bem-sucedida permanece pendente.
- `github:lay-wang/opencode-plugin-market`, commit `c15458657487b167f9464aed9c298cf21bf04dff`, falhou na preparação Git tanto no Axurion quanto no oficial `v2.4.2` Linux x64. A preparação chamou o executável OpenCode com flags de npm, rejeitadas pela CLI. Investigar a seleção do executável e reavaliar na próxima versão upstream antes de propor qualquer patch; nenhum patch foi aplicado.
- A descoberta usa somente o link público do [OpenDock](https://www.opendock.net/), sem integração. Busca integrada é uma possibilidade futura, dependente de aprovação arquitetural e confirmação dos termos e da estabilidade do formato com o mantenedor; não há contrato de API versionada confirmado.
- Manter o ciclo de vida de plugins na CLI nativa. O Gateway CLI `v1.2.0-beta.9` injeta `--standalone` no encaminhamento de `plugin add`, que rejeita a flag; eventual despacho de manutenção depende de aprovação e validação multiplataforma.

## M7 — Fork visual e integração com Gateway CLI

**Concluído**, com acompanhamento das futuras versões estáveis upstream.

- Logo Axurion Braille aprovada e implementada sobre o upstream estável v2.4.2; tamanho preferido 44 colunas e variantes responsivas.
- Fork compilado e instalado localmente sem substituir `opencode`; Gateway CLI atualizado localmente seleciona `axurion-opencode`, com fallback ao original.
- Testados localmente abertura da TUI pelos dois comandos do Gateway, retomada de uma sessão existente, catálogo de modelos e uma inferência curta `axurion-flash` pelo gateway existente.
- TUI e CLI do fork passaram nas suítes locais; Gateway CLI passou nos testes locais e no CI multiplataforma. Alterações anteriores de retomada no checkout do Gateway permanecem fora dos commits desta integração.
- Release estável `axurion-v2.4.2` publicada com 12 binários e checksums; `axurion install-opencode` validado com a release publicada após o limite temporário da API GitHub expirar.
- Gateway CLI `v1.2.0-beta.7` publicado após CI em Linux, macOS e Windows; pacote publicado instalado localmente após verificação SHA-256. A tag `v1.2.0-beta.6` não gerou release devido a falha intermitente de teste corrigida na beta.7.
- Sincronização agendada seleciona versões estáveis upstream 2.x, reconstrói e testa a partir do upstream e exige aprovação no ambiente `axurion-release` antes de publicar; incompatibilidade de patch ou falha de CI bloqueia a release. Uma execução após a publicação confirmou que a versão já existente não é republicada; uma futura versão nova ainda não foi exercitada ponta a ponta.
