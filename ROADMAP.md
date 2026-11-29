# Roadmap Axurion OpenCode

## M7 — Fork visual e integração com Gateway CLI

**Em andamento; ainda não concluído.**

- Logo Axurion Braille aprovada e implementada sobre o upstream estável v2.4.2; tamanho preferido 44 colunas e variantes responsivas.
- Fork compilado e instalado localmente sem substituir `opencode`; Gateway CLI atualizado localmente seleciona `axurion-opencode`, com fallback ao original.
- Testados localmente abertura da TUI pelos dois comandos do Gateway, retomada de uma sessão existente, catálogo de modelos e uma inferência curta `axurion-flash` pelo gateway existente.
- TUI e CLI do fork passaram nas suítes locais; Gateway CLI passou nos testes locais e no CI multiplataforma. Alterações anteriores de retomada no checkout do Gateway permanecem fora dos commits desta integração.
- Publicação da primeira release estável do fork está em execução. Após sua conclusão, validar instalação e atualização usando a release publicada.
- Publicação da versão beta atualizada do Gateway CLI, validação final das releases e sincronização futura ainda pendentes.
- Sincronização agendada seleciona versões estáveis upstream 2.x, reconstrói e testa a partir do upstream e exige aprovação no ambiente `axurion-release` antes de publicar; incompatibilidade de patch ou falha de CI bloqueia a release.
