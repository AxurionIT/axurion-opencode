# Roadmap Axurion OpenCode

## M7 — Fork visual e integração com Gateway CLI

**Concluído**, com acompanhamento das futuras versões estáveis upstream.

- Logo Axurion Braille aprovada e implementada sobre o upstream estável v2.4.2; tamanho preferido 44 colunas e variantes responsivas.
- Fork compilado e instalado localmente sem substituir `opencode`; Gateway CLI atualizado localmente seleciona `axurion-opencode`, com fallback ao original.
- Testados localmente abertura da TUI pelos dois comandos do Gateway, retomada de uma sessão existente, catálogo de modelos e uma inferência curta `axurion-flash` pelo gateway existente.
- TUI e CLI do fork passaram nas suítes locais; Gateway CLI passou nos testes locais e no CI multiplataforma. Alterações anteriores de retomada no checkout do Gateway permanecem fora dos commits desta integração.
- Release estável `axurion-v2.4.2` publicada com 12 binários e checksums; `axurion install-opencode` validado com a release publicada após o limite temporário da API GitHub expirar.
- Gateway CLI `v1.2.0-beta.7` publicado após CI em Linux, macOS e Windows; pacote publicado instalado localmente após verificação SHA-256. A tag `v1.2.0-beta.6` não gerou release devido a falha intermitente de teste corrigida na beta.7.
- Sincronização agendada seleciona versões estáveis upstream 2.x, reconstrói e testa a partir do upstream e exige aprovação no ambiente `axurion-release` antes de publicar; incompatibilidade de patch ou falha de CI bloqueia a release. Uma execução após a publicação confirmou que a versão já existente não é republicada; uma futura versão nova ainda não foi exercitada ponta a ponta.
