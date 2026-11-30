<p align="center">
  <a href="https://opencode.ai">
    <picture>
      <source srcset=".github/assets/logo-ornate-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset=".github/assets/logo-ornate-light.svg" media="(prefers-color-scheme: light)">
      <img src=".github/assets/logo-ornate-light.svg" alt="OpenCode logo">
    </picture>
  </a>
</p>
<p align="center">The open source AI coding agent.</p>

## Axurion OpenCode 2

Este é um fork mínimo de [anomalyco/opencode](https://github.com/anomalyco/opencode),
baseado na release estável `v2.4.2`. A única alteração no aplicativo é a marca
Axurion na tela inicial do terminal: o **A** atravessado por um traço diagonal
ascendente, desenhado com caracteres Unicode Braille a partir da referência
vetorial. A cor mistura 20% do texto com o fundo do tema; a marca se adapta ao
espaço disponível. O tamanho preferido é de 44 colunas: para usar 36, altere
`axurionPreferredWidth` em `packages/tui/src/component/logo.tsx` e regenere o
patch. As demais telas e o comportamento do OpenCode não mudam. O histórico, a
licença [MIT](LICENSE) e os créditos originais são preservados.

### Testar sem substituir a instalação atual

Use o Bun indicado em `package.json` e compile a partir deste fork:

```sh
bun install --frozen-lockfile
OPENCODE_CHANNEL=latest OPENCODE_VERSION="$(bun -p 'require("./package.json").version')" \
  bun run --cwd packages/cli build --single --skip-install
```

Execute `packages/cli/dist/cli-<plataforma>-<arquitetura>/bin/opencode`
(`opencode.exe` no Windows) pelo caminho completo. Para um teste isolado em
macOS ou Linux, use diretórios de dados temporários e um servidor privado:

```sh
binary="$PWD/packages/cli/dist/cli-darwin-arm64/bin/opencode" # ajuste à plataforma
preview=$(mktemp -d)
mkdir "$preview/project"
HOME="$preview" XDG_CONFIG_HOME="$preview/config" XDG_DATA_HOME="$preview/data" \
  XDG_STATE_HOME="$preview/state" XDG_CACHE_HOME="$preview/cache" \
  OPENCODE_DISABLE_AUTOUPDATE=1 "$binary" --standalone "$preview/project"
```

Quando houver uma [release Axurion](https://github.com/AxurionIT/axurion-opencode/releases),
baixe o arquivo correspondente à sua plataforma, confira o `SHA256SUMS` e
extraia-o em um diretório separado, fora do `PATH`. Use `OPENCODE_DISABLE_AUTOUPDATE=1`
para evitar que o atualizador original substitua a cópia Axurion por uma oficial.
Atualize a cópia baixando uma nova release **deste fork**; `opencode upgrade` e
os instaladores upstream abaixo continuam apontando para a distribuição original.

### Plugins

Use diretamente o executável Axurion para gerenciar plugins, escolhendo pacotes de fontes confiáveis. Plugins executam código e podem acessar o ambiente do processo.

```sh
axurion-opencode plugin add @upstash/context7-opencode
axurion-opencode plugin list
axurion-opencode plugin check @upstash/context7-opencode
axurion-opencode plugin update @upstash/context7-opencode
axurion-opencode plugin remove @upstash/context7-opencode
```

`add` aceita especificação npm ou Git compatível e registra o pacote na configuração global. Pacotes com entrada de servidor ou GUI usam `opencode.json(c)`; os exclusivamente TUI usam `cli.json`. `list` consulta o servidor selecionado e inclui entradas TUI locais; `--builtin` inclui plugins internos do servidor. `check` e `update` aceitam alvo opcional; sem alvo, examinam os pacotes configurados. Versões exatas e commits fixados são respeitados. `remove` usa a especificação configurada e remove a entrada global.

O carregamento e a recarga são assíncronos. Uma listagem imediatamente após iniciar ou alterar a configuração pode estar vazia ou desatualizada; aguarde e confirme a ativação. O OpenCode oficial pode compartilhar o perfil XDG padrão com o fork. Se usar o binário oficial, substitua `axurion-opencode` por `opencode`, verificando qual executável e perfil estão em uso.

No Gateway CLI `v1.2.0-beta.9`, o encaminhamento `axurion opencode plugin add` injeta `--standalone`, não aceito por `plugin add`. Use a CLI nativa diretamente, sem o fluxo de sessão do Gateway. `OPENCODE_DISABLE_AUTOUPDATE=1` impede a substituição do executável Axurion pelo atualizador upstream e não impede a atualização de plugins.

Para descoberta, consulte o diretório público [OpenDock](https://www.opendock.net/) e revise a origem antes de instalar pela CLI. Não há integração OpenDock neste fork; um diretório não constitui revisão de segurança.

A validação da release `axurion-v2.4.2` no Linux x64 cobriu o ciclo npm e a ativação de `@upstash/context7-opencode@0.2.2`. A autenticação e uma consulta real ao Context7 permanecem pendentes. macOS, Windows e Desktop não foram validados nesse ensaio; a fixture TUI local não comprova compatibilidade de plugins TUI de terceiros. Veja a matriz e os limites no [roadmap](ROADMAP.md).

#### Verificação manual: Context7 e TUI

Para isolar perfil e projeto em macOS ou Linux, escolha o caminho absoluto do binário Axurion e execute na mesma shell:

```sh
binary="/caminho/absoluto/para/axurion-opencode" # ajuste antes de executar
preview="$(mktemp -d)"
mkdir -p "$preview/project" "$preview/config" "$preview/data" "$preview/state" "$preview/cache"
export HOME="$preview" XDG_CONFIG_HOME="$preview/config" XDG_DATA_HOME="$preview/data"
export XDG_STATE_HOME="$preview/state" XDG_CACHE_HOME="$preview/cache"
export OPENCODE_DISABLE_AUTOUPDATE=1
cd "$preview/project"
"$binary" plugin add @upstash/context7-opencode@0.2.2
"$binary" plugin list --standalone
"$binary" --standalone "$preview/project"
```

Use uma shell separada: os `export` acima alteram o ambiente da shell atual. O perfil isolado também não contém as credenciais de modelo habituais; configure um provedor nele para o teste de consulta. Preserve o diretório `$preview` enquanto precisar dos dados. A listagem pode estar incompleta durante o carregamento assíncrono.

1. Confirme na listagem a ativação do plugin; inicie a TUI no mesmo perfil e projeto.
2. Na TUI, abra `/mcps`, selecione `context7` e, se estiver aguardando autenticação, inicie o login e conclua OAuth no navegador. Confirme que o servidor aparece conectado; `needs_auth` não é sucesso. Não compartilhe credenciais nem registre tokens em logs. Consulte a [documentação do plugin](https://github.com/upstash/context7/tree/master/packages/opencode) para alternativas de autenticação e detalhes atuais.
3. Em uma sessão com modelo configurado, peça documentação específica de uma biblioteca e versão e solicite explicitamente o uso do Context7. Confirme nos detalhes da sessão a resolução da biblioteca e a consulta de documentação, com resposta real; apenas listar o plugin ou conectar o MCP não demonstra uma consulta bem-sucedida.
4. Para um plugin TUI de terceiros confiável e compatível, instale-o no perfil isolado, abra a TUI, exercite a funcionalidade anunciada, reinicie a TUI e confira novamente; remova-o e confirme que a funcionalidade desapareceu. Registre versão, plataforma, comandos e evidências, sem dados sensíveis. A listagem ou uma fixture local não substituem esse ensaio.

O plugin Context7 documenta a adição de um MCP e de uma skill; configuração própria com o mesmo nome tem precedência. A suíte MCP do core cobre ciclo de conexão e skills anunciadas por servidores MCP, sem validar por si só o ciclo completo de instalação e recarga de um plugin externo. Consulte a matriz no roadmap para os limites da validação automatizada.

### Manutenção

O remoto `upstream` aponta para `https://github.com/anomalyco/opencode.git`.
Em novos clones, configure-o com `git remote add upstream https://github.com/anomalyco/opencode.git`.
O patch em [`axurion/branding.patch`](axurion/branding.patch) é a única
personalização reaplicada sobre as releases estáveis da série 2. Se ele deixar
de aplicar, revise o componente no upstream e regenere o patch com `git diff`
a partir de uma árvore limpa da tag alvo; não force a aplicação. Gere o diff
com `git -c diff.suppressBlankEmpty=true diff` para não gravar espaços em
linhas de contexto vazias.

O workflow [Axurion binary release](https://github.com/AxurionIT/axurion-opencode/actions/workflows/axurion-release.yml)
seleciona releases publicadas da série `v2.X.Y` de `anomalyco/opencode`,
ignorando pré-releases, rascunhos e outras séries. Ele fixa o commit da tag,
aplica o patch em um checkout limpo, roda as suítes da CLI e da TUI, compila
os binários Bun para macOS, Linux (glibc e musl) e Windows e executa testes
de fumaça no Linux x64. Os arquivos incluem a licença MIT e `SHA256SUMS`.
Não são publicados instaladores Desktop nem pacotes npm.

- **Validar sem publicar:** em Actions, execute o workflow em `axurion-v2`
  com `publish` desmarcado. Informe `version: v2.4.2` para testar a base inicial
  ou deixe a versão em branco para testar a estável mais recente. Os arquivos
  ficam disponíveis como artefatos da execução.
- **Ativar após aprovação visual:** defina a variável de repositório
  `AXURION_AUTO_RELEASE=1`. A execução agendada tenta publicar somente uma
  versão mais nova. Uma execução manual com `publish` marcado também exige
  essa variável e não aceita uma versão histórica. Restrinja o ambiente
  `axurion-release` à branch `axurion-v2` e configure revisores se quiser
  exigir aprovação em cada publicação.
- **Falhas:** a release pública anterior nunca é sobrescrita. Se a falha
  ocorrer após criar a tag `axurion-v2.X.Y` ou o rascunho, revise os logs e os
  artefatos antes de limpar esse estado incompleto e tentar de novo. As tags
  Axurion apontam para o commit compilado (tag upstream mais patch); a branch
  padrão mantém o workflow de controle e não é reescrita pela automação.

---

## Documentação original do OpenCode

<p align="center">
  <a href="https://opencode.ai/discord"><img alt="Discord" src="https://img.shields.io/discord/1391832426048651334?style=flat-square&label=discord" /></a>
  <a href="https://www.npmjs.com/package/@opencode/cli"><img alt="npm" src="https://img.shields.io/npm/v/@opencode/cli?style=flat-square" /></a>
  <a href="https://github.com/anomalyco/opencode/actions/workflows/release.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/anomalyco/opencode/release.yml?style=flat-square&branch=dev" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh.md">简体中文</a> |
  <a href="README.zht.md">繁體中文</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.it.md">Italiano</a> |
  <a href="README.da.md">Dansk</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.pl.md">Polski</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.bs.md">Bosanski</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.no.md">Norsk</a> |
  <a href="README.br.md">Português (Brasil)</a> |
  <a href="README.th.md">ไทย</a> |
  <a href="README.tr.md">Türkçe</a> |
  <a href="README.uk.md">Українська</a> |
  <a href="README.bn.md">বাংলা</a> |
  <a href="README.gr.md">Ελληνικά</a> |
  <a href="README.vi.md">Tiếng Việt</a>
</p>

[![OpenCode Terminal UI](services/site/public/v1/docs/assets/lander/screenshot.png)](https://opencode.ai)

---

### Installation

```bash
# YOLO
curl -fsSL https://opencode.ai/v2/install | bash

# Package managers
npm i -g @opencode/cli@latest      # or bun/pnpm/yarn
brew install anomalyco/tap/opencode-v2 # macOS and Linux (recommended, always up to date)
brew install opencode              # macOS and Linux (official brew formula, updated less)
sudo pacman -S opencode            # Arch Linux (Stable)
paru -S opencode-beta              # Arch Linux (Latest from AUR)
mise use -g opencode               # Any OS
nix run github:anomalyco/opencode  # Nix
```

> [!TIP]
> Remove versions older than 0.1.x before installing.

### Desktop App (BETA)

OpenCode is also available as a desktop application. Download it from [opencode.ai/download](https://opencode.ai/download).

| Platform              | Download                           |
| --------------------- | ---------------------------------- |
| macOS (Apple Silicon) | `opencode-desktop-mac-arm64.dmg`   |
| macOS (Intel)         | `opencode-desktop-mac-x64.dmg`     |
| Windows               | `opencode-desktop-win-x64.exe`     |
| Linux                 | `.deb`, `.rpm`, or `.AppImage`     |

```bash
# macOS (Homebrew)
brew install --cask opencode-desktop
```

#### Installation Directory

The install script installs OpenCode to `$HOME/.opencode/bin`.

### Agents

OpenCode includes two built-in agents you can switch between with the `Tab` key.

- **build** - Default, full-access agent for development work
- **plan** - Read-only agent for analysis and code exploration
  - Denies file edits by default
  - Asks permission before running bash commands
  - Ideal for exploring unfamiliar codebases or planning changes

Also included is a **general** subagent for complex searches and multistep tasks.
This is used internally and can be invoked using `@general` in messages.

Learn more about [agents](https://opencode.ai/docs/agents).

### Documentation

For more info on how to configure OpenCode, [**head over to our docs**](https://opencode.ai/docs).

### Contributing

If you're interested in contributing to OpenCode, please read our [contributing docs](./CONTRIBUTING.md) before submitting a pull request.

### Building on OpenCode

If you are working on a project that's related to OpenCode and is using "opencode" as part of its name, for example "opencode-dashboard" or "opencode-mobile", please add a note to your README to clarify that it is not built by the OpenCode team and is not affiliated with us in any way.

---

**Join our community** [Discord](https://discord.gg/opencode) | [X.com](https://x.com/opencode)
