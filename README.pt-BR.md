[English](./README.md) | Português (Brasil)

# Fanout

![CI](https://github.com/Giovani-fr/Fanout/actions/workflows/ci.yml/badge.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![Next.js 15](https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white)
![PostgreSQL & Prisma](https://img.shields.io/badge/PostgreSQL-Prisma-2D3748?logo=postgresql&logoColor=white)
![Redis & BullMQ](https://img.shields.io/badge/Redis-BullMQ-DC382D?logo=redis&logoColor=white)
![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-10B981)

Hub **self-hosted** de publicação de vídeos construído para criadores que querem enviar um vídeo **uma única vez**, adaptar títulos, legendas e hashtags para cada rede e publicar ou agendar no **YouTube**, **Instagram Reels**, **TikTok**, **Threads** e **Página do Facebook** a partir de uma única tela.

Publicar o mesmo vídeo curto em cinco redes normalmente exige repetir o upload cinco vezes, lidar manualmente com limites incompatíveis de caracteres e bytes ou entregar seus tokens OAuth a uma ferramenta SaaS paga e engessada. O **Fanout** elimina esse dilema: toda a stack roda na sua própria máquina ou VPS via Docker Compose, cifra todas as credenciais OAuth em repouso com **AES-256-GCM**, orquestra os protocolos de upload de cada API em filas assíncronas e garante **zero vendor lock-in**.

---

## Sumário

- [Como o Fanout Funciona de Ponta a Ponta](#como-o-fanout-funciona-de-ponta-a-ponta)
- [Arquitetura](#arquitetura)
- [Matriz das 5 Plataformas e Peculiaridades Reais de Produção](#matriz-das-5-plataformas-e-peculiaridades-reais-de-produção)
- [Integração com o TikTok e Aprovação em Duas Etapas](#integração-com-o-tiktok-e-aprovação-em-duas-etapas)
- [Guia Passo a Passo (do Zero até Rodar)](#guia-passo-a-passo-do-zero-até-rodar)
- [Segurança, Confiabilidade e Testes](#segurança-confiabilidade-e-testes)
- [Como Usei IA](#como-usei-ia)
- [Estrutura do Monorepo e Índice da Documentação](#estrutura-do-monorepo-e-índice-da-documentação)
- [Licença](#licença)

---

## Como o Fanout Funciona de Ponta a Ponta

Cada publicação percorre um pipeline de cinco etapas projetado para que arquivos grandes nunca fiquem carregados em memória RAM e para que uma falha temporária em uma rede nunca bloqueie as demais:

1. **Upload em chunks resumíveis do navegador (blocos de 5 MB):** O navegador envia o vídeo para `apps/web` em fatias de 5 MB com `Content-Range` (ficando abaixo do buffer de 10 MB do middleware do Next.js). O arquivo é gravado uma única vez no volume compartilhado `/data/uploads` e pode ser retomado a partir do último offset confirmado em caso de queda de conexão.
2. **Adaptação de texto por plataforma:** A partir de um único título, descrição e lista de hashtags base, o Fanout gera versões sob medida para cada rede usando templates determinísticos gratuitos por padrão — ou reescrita opcional via Claude API quando `ANTHROPIC_API_KEY` está configurada (com fallback automático para templates em qualquer erro). Toda saída passa por `clampVersions`, aplicando os limites reais de caracteres, hashtags e bytes UTF-8 de cada API (incluindo truncamento seguro por grafemas no teto de 500 bytes UTF-8 do Threads via `Intl.Segmenter`).
3. **Enfileiramento independente no BullMQ/Redis por destino:** Ao confirmar a publicação, o Fanout grava um registro de destino (*target*) por plataforma selecionada e enfileira um job independente no BullMQ para cada destino (imediato ou agendado com delay). Cada job faz *claim* atômico do destino no PostgreSQL (`UPLOADING`), impedindo publicações duplicadas mesmo com múltiplos workers ou retries.
4. **Execução específica de cada API pelo `worker` com retry e retomada:** O `apps/worker` faz streaming do vídeo direto do disco usando o protocolo nativo de cada rede (upload resumível em chunks no YouTube e no TikTok; pull via `video_url` pelo `apps/media` ou `rupload` binário nas APIs da Meta). Referências de container/sessão remota (`remoteRef`) são persistidas antes do polling para que retentativas continuem de onde pararam sem reenviar o arquivo; erros de rede/5xx aplicam backoff exponencial e erros de cota diária do YouTube adiam automaticamente o job até a meia-noite no fuso Pacific Time.
5. **Limpeza automática e segura de disco:** Assim que **todos** os destinos selecionados atingem `PUBLISHED`, o Fanout aplica `CLEANUP_POLICY` (`now`, `after_days` — padrão de 7 dias via varredura horária — ou `never`). Se algum destino falhar, o vídeo permanece em disco para permitir retry sem novo upload. Toda exclusão valida o caminho canônico dentro de `UPLOAD_DIR` para bloquear *path traversal*.

---

## Arquitetura

```mermaid
flowchart LR
    Client["Navegador / Criador"] --> Proxy["Reverse Proxy / HTTPS (Caddy ou proxy existente)"]
    Proxy --> Web["web (Next.js 15 UI e API)"]
    Proxy --> Media["media (servidor temporario read-only: /media/:token e /robots.txt)"]

    Web --> PG[("PostgreSQL 16 (Prisma + tokens AES-256-GCM)")]
    Web --> Redis[("Redis 7 (fila BullMQ e grants temporarios de midia)")]
    Web --> Vol[("volume uploads (/data/uploads)")]

    Media -. "montagem read-only" .-> Vol
    Media --> Redis

    Redis --> Worker["worker (processador Node.js / BullMQ)"]
    Worker --> PG
    Worker --> Vol

    Worker --> YT["YouTube Data API v3"]
    Worker --> IG["Instagram Graph API"]
    Worker --> TT["TikTok Content Posting API v2"]
    Worker --> TH["Meta Threads API"]
    Worker --> FB["Facebook Graph / Reels API"]
```

### Serviços e Responsabilidades

| Serviço | Runtime / Imagem | Exposição de Rede | Papel no Sistema |
|---|---|---|---|
| **`web`** | Next.js 15 (Node 22) | Local `WEB_PORT` (padrão `3000`); atrás do proxy em prod | Interface do criador, rotas públicas de compliance (`/`, `/terms`, `/privacy`), autenticação de sessão, callbacks OAuth, upload em chunks de 5 MB, migrations do Prisma no boot e APIs de posts/contas. |
| **`worker`** | Node.js 22 / BullMQ | Apenas rede interna Docker (sem portas no host) | Processa os jobs independentes de publicação, faz streaming do vídeo direto de `/data/uploads` para as APIs, rotaciona/renova tokens OAuth, verifica saúde dos tokens 2×/dia e executa a limpeza horária de disco. |
| **`media`** | Servidor HTTP mínimo Node.js 22 | Loopback `127.0.0.1:3100` localmente; `/media/*` e `/robots.txt` via proxy em prod | Serve links temporários e imprevisíveis `/media/<token>` (com suporte a HTTP `Range`) e `/robots.txt` para os fetchers assíncronos de vídeo da Meta. |
| **`postgres`** | `postgres:16-alpine` | Apenas rede interna Docker | Banco relacional principal via Prisma: posts, destinos por plataforma, estado de uploads, checkpoints `remoteRef` e tokens OAuth cifrados com AES-256-GCM. |
| **`redis`** | `redis:7-alpine` (`--appendonly yes`) | Apenas rede interna Docker | Fila BullMQ (jobs imediatos, agendados e retentativas) além dos grants temporários com TTL e limite de requisições do `apps/media`. |
| **Reverse Proxy** | `caddy:2-alpine` ou proxy existente | Portas públicas `80` / `443` em prod | Termina HTTPS, remove limite de corpo para uploads (`max_size 0`), roteia `/media/*` e `/robots.txt` direto para `media:3100` sem gzip e encaminha o restante para `web:3000`. |

### Por Que o `apps/media` Existe Isolado e Read-Only

A ingestão assíncrona de vídeo da Meta — obrigatória no **Threads** (`video_url`) e em **Vídeos de Página do Facebook > 90s** (`file_url`), e altamente recomendada no **Instagram Reels** (`video_url`) — exige que os servidores da Meta baixem o arquivo a partir de uma URL HTTPS pública. Em vez de expor a aplicação principal ou servir caminhos estáticos de arquivo, o Fanout isola essa superfície em um microserviço mínimo dedicado (`apps/media`):

- **Zero credenciais e zero acesso ao banco:** `apps/media` **não** recebe os segredos do `.env` nem `DATABASE_URL` — apenas `REDIS_URL` e `UPLOAD_DIR`.
- **Montagem somente leitura (`:ro`):** `/data/uploads` é montado como *read-only*, garantindo que o serviço não possa alterar nem apagar nenhum arquivo de vídeo.
- **Tokens temporários de capacidade limitada:** cada link `/media/<token>` usa um token aleatório URL-safe de 32 bytes gravado no Redis com TTL estrito (`MEDIA_TOKEN_TTL_MINUTES`, padrão `60`), teto de requisições (`MEDIA_TOKEN_MAX_REQUESTS`, padrão `30`, contabilizado atomicamente via Lua em `GET`, `HEAD` e `Range`) e revogação imediata assim que a Meta conclui o download ou ocorre falha terminal.
- **Túnel local seguro:** em ambiente local, `media` escuta exclusivamente em `127.0.0.1:3100`, permitindo apontar um túnel (ex.: `cloudflared tunnel --url http://localhost:3100`) apenas para os links temporários de vídeo sem jamais expor o painel administrativo da porta `3000`.

---

## Matriz das 5 Plataformas e Peculiaridades Reais de Produção

| Plataforma | OAuth e Ciclo de Vida do Token | Protocolo de Upload | Limites e Armadilhas Reais Resolvidas | Status de Validação |
|---|---|---|---|---|
| **YouTube** | Google OAuth 2.0 (`youtube.upload`, `youtube.readonly`). Refresh token duradouro após publicar a tela de consentimento em **Em produção** (evita expiração em 7 dias do modo Teste). | Upload direto resumível em chunks (blocos de 8 MB na YouTube Data API v3; consulta o intervalo de bytes já recebido na retomada). | Título `<= 100` caracteres; descrição `<= 5.000` bytes; cota padrão dedicada de `100` uploads/dia (reinicia à meia-noite Pacific Time, com ajuste de horário de verão); `privacyStatus` sempre explícito (`Public` padrão na UI, salvo em `localStorage`; fallback `YOUTUBE_DEFAULT_PRIVACY`). | Validado ponta a ponta |
| **Instagram Reels** | Meta Unified Login (`META_APP_ID`/`SECRET` + `INSTAGRAM_CONFIG_ID` → System-User Access Token sem expiração, checado 2×/dia). Requer conta IG Profissional + Portfólio Empresarial. | **`video_url` via `apps/media` por padrão** quando `MEDIA_PUBLIC_URL` está definida (`auto` e `rupload` como opt-in; fallback automático para `rupload` sem `MEDIA_PUBLIC_URL`), com retomada via `remoteRef`. | MP4/MOV `<= 300 MB`, 3s–15 min, legenda `<= 2.200` caracteres; pré-validação do átomo `moov` (*faststart*) + `ffprobe` opcional; contorna `HTTP 400 ProcessingFailedError` do `rupload` e o `subcode 2207065` no polling de containers `video_url`. | Validado ponta a ponta |
| **TikTok** | Login Kit v2 Web (`user.info.basic`, `video.publish`, `video.upload`). Access token de 24h + rotação **atômica** de `refresh_token` persistida imediatamente no PostgreSQL. | **`FILE_UPLOAD` direto em chunks** (`PUT` em `upload_url` com `Content-Range`, blocos de 5–64 MB, bloco final até 128 MB via `Math.floor`; sem túnel nem `apps/media`). Suporta **Direct Post** e **Inbox (Draft)**. | Legenda `<= 2.200` caracteres UTF-16; consulta `creator_info` em tempo real antes de publicar; todas as 6 UX Guidelines obrigatórias implementadas; Inbox limitado a 5 compartilhamentos pendentes/24h; Direct Post público em Produção exige 2 aprovações separadas (ver abaixo). | App Review em Produção aprovado; Inbox/Draft operando em contas públicas; Direct Post Audit em revisão |
| **Threads** | Meta Threads OAuth (`threads.net` / `graph.threads.net`, credenciais próprias `THREADS_APP_ID`/`SECRET`, escopos `threads_basic`, `threads_content_publish`). Token de 60 dias renovado automaticamente quando faltam `<= 7` dias. | `video_url` HTTPS público via `apps/media` → polling de status do container → `threads_publish` → leitura *best-effort* do `permalink`. | MP4/MOV `<= 1 GB`, `<= 5 min`, 250 posts/24h; **teto estrito de 500 bytes UTF-8 e 500 caracteres** no bloco completo (título + descrição + até 5 hashtags) com truncamento seguro por grafemas via `Intl.Segmenter` (sem cortar emojis ou acentos). | Validado ponta a ponta |
| **Página do Facebook** | Meta Graph API (`META_APP_ID`/`SECRET`, `FACEBOOK_CONFIG_ID` opcional para Login for Business, ou escopos padrão de Página). Gera Page Access Tokens sem expiração por Página, checados 2×/dia. | **Reels (3s–90s):** `rupload` binário por padrão (`FACEBOOK_UPLOAD_MODE=rupload`; `auto`/`url` opt-in para domínios próprios). **Vídeos de Página (> 90s):** `graph-video` `file_url` via `apps/media`. | Reels 3s–90s (30/24h), Vídeos de Página > 90s, legenda `<= 2.200` caracteres, título opcional `<= 255` caracteres; evita bloqueio da Meta `HTTP 422 / 403 Restricted by robots.txt` em domínios de túnel rápido (`*.trycloudflare.com`) usando `rupload` binário como padrão nos Reels. | Validado ponta a ponta (Reels) |

### Armadilhas Reais de Produção Resolvidas no Código

- **Instagram `video_url` padrão via `apps/media` vs `rupload`:** O endpoint síncrono `rupload.facebook.com` da Meta falha em Reels maiores (e intermitentemente até em vídeos menores) com `HTTP 400: Request processing failed` (`ProcessingFailedError`). Por isso, o Fanout adota `video_url` assíncrono via `apps/media` por padrão sempre que `MEDIA_PUBLIC_URL` está configurada, salvando `remoteRef` para retomar jobs interrompidos direto no polling ou em `media_publish` (e tratando `code 100 / subcode 2207065`, no qual a Meta rejeita o campo `video_status` em containers `video_url`).
- **Separação de erros Meta (`code 190` vs `code 100`):** No Instagram, Threads e Facebook, a Meta retorna `type: "OAuthException"` tanto para sessão expirada/revogada (`code 190`) quanto para erros comuns de parâmetro ou validação (`code 100`). Os três adapters Meta classificam **apenas** HTTP `401` ou `code 190` como `reauth_required`, evitando invalidar falsamente contas saudáveis diante de um erro `code 100`.
- **Threads com teto estrito de 500 bytes UTF-8 via `Intl.Segmenter`:** Caracteres acentuados consomem 2 bytes e emojis consomem 4 bytes em UTF-8. As funções `truncateBytes` e `withHashtagsBytes` medem o texto final completo (incluindo hashtags) exigindo `<= 500` bytes UTF-8 **e** `<= 500` caracteres, iterando clusters de grafemas via `Intl.Segmenter` e recuando para fronteiras de palavra para nunca corromper palavras nem emojis multi-byte.
- **Facebook Reels via `rupload` binário padrão vs Vídeos > 90s via `file_url`:** Em testes reais, o fetcher `file_url` do Facebook recusou URLs `*.trycloudflare.com` com `HTTP 422 / 403 Restricted by robots.txt.` antes mesmo da requisição alcançar o `apps/media`, mesmo com `GET /robots.txt -> 200 Allow: /media/`. Manter `FACEBOOK_UPLOAD_MODE=rupload` como padrão faz os Reels publicarem direto via upload binário sem depender de túnel, preservando `auto`/`url` para domínios próprios em VPS e mantendo `graph-video` + `file_url` para Vídeos de Página acima de 90s.
- **TikTok `FILE_UPLOAD` direto em chunks sem túnel:** O envio direto via `PUT` com `Content-Range` para a `upload_url` assinada do TikTok (sem cabeçalho `Authorization` nos chunks) dispensa `PULL_FROM_URL`, elimina verificação de domínio para mídia e mantém o TikTok 100% independente do `apps/media`.

---

## Integração com o TikTok e Aprovação em Duas Etapas

### Status Atual (Transparente)

| Etapa / Capacidade | Status Atual | Impacto Prático |
|---|---|---|
| **App Review (Production)** | **Aprovado** | `Login Kit` + `Content Posting API` ativos em Produção com os escopos `user.info.basic`, `video.publish` e `video.upload`. |
| **Modo Inbox (Draft / `video.upload`)** | **Funcionando em Produção** | Opera normalmente em **contas públicas** via `FILE_UPLOAD` direto (`/v2/post/publish/inbox/video/init/`), entregando o vídeo nos rascunhos do app TikTok junto ao botão **Copy TikTok caption**. |
| **Content Posting API — Direct Post Audit (`video.publish`)** | **Em revisão (`Under review`)** | Auditoria separada aguardando revisão do TikTok. Enquanto pendente, a API bloqueia Direct Post em contas públicas com `unaudited_client_can_only_post_to_private_accounts`. |

### O Que a Documentação Oficial Quase Não Deixa Claro: Duas Etapas Separadas

Liberar **Direct Post público** em Produção no TikTok exige concluir **duas aprovações independentes** no portal TikTok for Developers:

1. **Etapa 1 — App Review em Produção:**
   - Exige verificação de propriedade do domínio em **URL properties** (registro DNS TXT ou URL Prefix).
   - Exige uma **landing page pública na raiz `/`** (redirecionar `/` direto para a tela de login gera reprovação) e rotas públicas **`/terms`** e **`/privacy`** sobre HTTPS — já integradas no Fanout sem expor nenhum dado autenticado.
   - Em **Platforms**, deixe marcada **apenas `Web`** — marcar `Desktop` força `localhost` / `127.0.0.1` no Redirect URI e quebra o OAuth Web em domínio de produção.
   - Exige ícone 1024×1024, justificativa clara dos escopos e um **vídeo demo completo gravado em Sandbox** exibindo o fluxo de Login Kit e a interface de publicação.
2. **Etapa 2 — Auditoria Separada do Direct Post (`Products → Content Posting API → Direct Post → Apply`):**
   - Passar na Etapa 1 leva o app para Produção, mas **não** libera Direct Post público. É obrigatório acionar o botão **`Apply`** separadamente em **Products → Content Posting API → Direct Post**.
   - Enquanto essa segunda auditoria está em revisão, o servidor do TikTok bloqueia Direct Post em contas públicas retornando `unaudited_client_can_only_post_to_private_accounts` (permitindo apenas `SELF_ONLY` em conta privada), enquanto o modo **Inbox (Draft)** já opera normalmente em contas públicas em Produção.
   - **Ativação automática sem mexer no código:** assim que o TikTok aprovar essa auditoria, o Direct Post público (`PUBLIC_TO_EVERYONE`) passa a funcionar imediatamente **sem alterar uma linha de código nem trocar credenciais**.

### As 6 UX Guidelines Obrigatórias do TikTok Implementadas

O formulário de publicação (`/posts/new`) e o validador de backend (`apps/web/src/lib/tiktok-fields.ts`) aplicam integralmente as seis diretrizes obrigatórias do TikTok, mantendo os controles do TikTok totalmente isolados do seletor unificado de visibilidade do YouTube:

1. **Consulta em tempo real de `creator_info`:** Chama `/api/tiktok/creator-info` (`POST /v2/post/publish/creator_info/query/`) ao habilitar o TikTok, exibindo apelido/avatar do criador conectado, aplicando `max_video_post_duration_sec` e bloqueando envio caso o limite diário da conta tenha sido atingido.
2. **`Privacy` sem valor pré-selecionado:** O seletor de privacidade é preenchido dinamicamente a partir de `privacy_level_options` e sempre inicia vazio (`-- Select privacy --`), exigindo escolha explícita do criador.
3. **Interações desmarcadas por padrão e condicionadas à conta:** **Allow Comment**, **Allow Duet** e **Allow Stitch** iniciam sempre desmarcados e ficam desabilitados automaticamente quando `creator_info` indica restrição na conta do criador.
4. **Divulgação comercial com bloqueio de `Only me` para Branded Content:** Inicia desativada; ao ligar, exibe **Your brand** (`brand_organic_toggle`) e **Branded content** (`brand_content_toggle`), exige ao menos uma opção marcada e bloqueia/limpa automaticamente **Only me (private)** (`SELF_ONLY`) sempre que **Branded content** estiver ativo.
5. **Declaração legal dinâmica obrigatória:** Exige marcação explícita de consentimento cujo texto muda dinamicamente — *"By posting, you agree to TikTok's Music Usage Confirmation."* por padrão, passando para *"By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation."* quando **Branded content** está marcado.
6. **Feedback claro de processamento e vídeo sem alterações forçadas:** Nenhuma marca d'água ou sobreposição obrigatória é inserida no vídeo, a legenda pré-preenchida permanece editável, e o painel exibe progresso de upload e polling de status em tempo real até `PUBLISH_COMPLETE` ou `SEND_TO_USER_INBOX` com orientações claras.

---

## Guia Passo a Passo (do Zero até Rodar)

### Pré-requisitos

- **Docker** e **Docker Compose** (v2)
- **Node.js 22+** recomendado (`>=20` mínimo no `package.json`; as imagens Docker usam `node:22-bookworm-slim`) para gerar hashes de senha, desenvolver localmente e executar a suíte de testes

### Quick Start Local

1. **Clone o repositório e crie seu arquivo `.env`:**
   ```bash
   git clone https://github.com/Giovani-fr/Fanout.git
   cd Fanout
   cp .env.example .env
   ```

2. **Instale as dependências e gere o hash da senha administrativa de forma interativa:**
   ```bash
   npm install
   npm run hash-password
   ```
   O script `hash-password` pede a senha com entrada mascarada, codifica o hash bcrypt em base64 (evitando que `$` quebre o Docker ou o parser de `.env`) e grava `ADMIN_PASSWORD_HASH` diretamente no `.env`.

3. **Gere as chaves aleatórias de sessão e criptografia e defina `POSTGRES_PASSWORD`:**
   ```bash
   openssl rand -base64 48   # copie para SESSION_SECRET
   openssl rand -base64 32   # copie para TOKEN_ENCRYPTION_KEY
   ```
   Defina uma `POSTGRES_PASSWORD` forte no `.env` e mantenha a mesma senha sincronizada em `DATABASE_URL`. Faça backup seguro da `TOKEN_ENCRYPTION_KEY` em um gerenciador de senhas — sem ela, tokens cifrados no PostgreSQL não podem ser decifrados.

4. **Preencha as credenciais de pelo menos uma plataforma** no `.env` (veja [Como Conectar as Plataformas](#como-conectar-as-plataformas) abaixo).

5. **Suba a stack com Docker Compose:**
   ```bash
   docker compose up -d --build
   ```
   As migrations do Prisma são aplicadas automaticamente na inicialização do container `web`.

6. **Verifique o endpoint de saúde e acesse o painel:**
   ```bash
   curl http://localhost:3000/api/health
   # {"status":"ok","service":"web"}
   ```
   Abra `http://localhost:3000`, faça login em `/login`, conecte suas contas em **Accounts** e crie sua primeira publicação em **New post**.

### Deploy em Produção (HTTPS)

#### Opção A: VPS Standalone com Caddy (`docker-compose.prod.yml`)

1. Aponte o registro DNS A/AAAA (ex.: `fanout.example.com`) para o servidor e libere as portas `80` e `443`.
2. Configure no `.env`:
   ```env
   APP_DOMAIN=fanout.example.com
   APP_URL=https://fanout.example.com
   MEDIA_PUBLIC_URL=https://fanout.example.com
   ```
   Atualize todas as variáveis `*_REDIRECT_URI` ativas para `https://fanout.example.com/api/oauth/<plataforma>/callback` e cadastre essas URLs nos respectivos portais de desenvolvedor.
3. Suba com o override de produção (adiciona Caddy com HTTPS automático, ativa `SESSION_COOKIE_SECURE=true` e remove as portas expostas no host de `web` e `media`):
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
   ```

#### Opção B: Atrás de um Reverse Proxy Docker Existente (`docker-compose.proxy.yml`)

Se sua VPS já executa Caddy, Traefik ou Nginx em uma rede Docker compartilhada, defina `PROXY_NETWORK` no `.env` (padrão `proxy`) e execute:

```bash
docker compose -f docker-compose.yml -f docker-compose.proxy.yml up -d --build
```

Apenas `web` (alias `fanout-web`) e `media` (alias `fanout-media`) entram na rede externa do proxy; `postgres`, `redis` e `worker` permanecem estritamente isolados na rede interna.

Exemplo de bloco no `Caddyfile`:

```caddyfile
fanout.example.com {
	# Libera uploads grandes em chunks (o próprio Fanout aplica MAX_UPLOAD_MB)
	request_body {
		max_size 0
	}

	# Roteia links temporários de mídia e robots.txt direto para apps/media SEM gzip
	@media path /media/* /robots.txt
	handle @media {
		reverse_proxy fanout-media:3100
	}

	handle {
		encode gzip
		reverse_proxy fanout-web:3000
	}
}
```

> **Por que `/media/*` e `/robots.txt` não usam `encode gzip`:** Arquivos MP4/MOV já são binários comprimidos, e os fetchers de vídeo da Meta exigem respostas byte-a-byte exatas com `Content-Length` e requisições parciais (`Range` / `206 Partial Content`). Manter `/media/*` e `/robots.txt` em um `handle @media` separado sem compressão preserva o streaming intacto enquanto mantém gzip ativo para a aplicação Next.js.

### Como Conectar as Plataformas

As credenciais de cada rede ficam no `.env` e podem ser habilitadas de forma independente:

- **YouTube:** Google Cloud Console → ative a **YouTube Data API v3**, crie um cliente OAuth Web (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`) e publique a tela de consentimento em **Em produção** para evitar expiração semanal do refresh token.
- **Instagram Reels:** App Meta (tipo **Business**, vinculado a um Portfólio Empresarial) → **API setup with Unified login** (`META_APP_ID`, `META_APP_SECRET`, `INSTAGRAM_CONFIG_ID`, `INSTAGRAM_REDIRECT_URI`). Exige Redirect URI HTTPS e `MEDIA_PUBLIC_URL` para o modo padrão via `video_url`.
- **TikTok:** TikTok for Developers → **Login Kit (apenas Web)** + **Content Posting API** (`TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_REDIRECT_URI` e opcional `TIKTOK_PUBLISH_MODE=direct|inbox`). Exige Redirect URI HTTPS.
- **Threads:** No mesmo app Meta → adicione o caso de uso **Access the Threads API** (`THREADS_APP_ID`, `THREADS_APP_SECRET`, `THREADS_REDIRECT_URI`) mais `MEDIA_PUBLIC_URL` para publicação de vídeos.
- **Página do Facebook:** No mesmo app Meta → permissões de Página (`pages_show_list`, `pages_read_engagement`, `pages_manage_posts`), com `FACEBOOK_CONFIG_ID` opcional e `FACEBOOK_REDIRECT_URI`. Reels funcionam direto via `FACEBOOK_UPLOAD_MODE=rupload`; Vídeos de Página (> 90s) exigem `MEDIA_PUBLIC_URL`.

Para o roteiro completo clique a clique em cada portal, consulte [docs/manual-steps.md](./docs/manual-steps.md) e [docs/platform-approvals.md](./docs/platform-approvals.md).

> **Adaptação opcional de texto com IA:** Deixe `ANTHROPIC_API_KEY` vazia para usar os templates determinísticos gratuitos. Ao preencher `ANTHROPIC_API_KEY` (e opcionalmente `ANTHROPIC_MODEL`, padrão `claude-sonnet-5-5`), o Fanout reescreve versões por rede via Claude API com fallback automático para templates e revalidação rígida de limites.

---

## Segurança, Confiabilidade e Testes

### Destaques de Segurança e Confiabilidade

- **Tokens OAuth cifrados com AES-256-GCM em repouso:** Todos os tokens de acesso e atualização são gravados no formato `v1:<iv>:<tag>:<ciphertext>` com `TOKEN_ENCRYPTION_KEY`, utilizando IV novo a cada gravação.
- **Autenticação single-user endurecida:** Hash bcrypt codificado em base64 (`npm run hash-password`), cookies `httpOnly` assinados com **HMAC-SHA256** com renovação deslizante automática após metade do `SESSION_TTL_DAYS` (padrão 90 dias) e proteção em memória contra força bruta (5 falhas a cada 15 minutos).
- **Integridade de OAuth e ciclo de vida de tokens:** Cookies `state` assinados e de uso único (*single-use*) protegem todo callback OAuth; o `refresh_token` do TikTok sofre rotação **atômica** no PostgreSQL para evitar reuso concorrente de tokens revogados; tokens de 60 dias do Threads renovam proativamente quando faltam `<= 7` dias; tokens de Instagram e Facebook passam por checagem de saúde 2×/dia.
- **Superfície mínima no `apps/media`:** Volume `/data/uploads` montado *read-only*, sem acesso ao banco nem a segredos do `.env`, tokens aleatórios de 32 bytes no Redis com TTL, teto atômico via Lua, logs redatados (o token nunca vai para o log), revogação imediata ao concluir/falhar e `/robots.txt` (`Allow: /media/`, `Disallow: /`).
- **Isolamento de rede e sistema de arquivos:** `postgres`, `redis` e `worker` não expõem nenhuma porta no host. A limpeza de disco valida o caminho canônico dentro de `UPLOAD_DIR` e nunca remove um vídeo enquanto houver destino pendente ou com falha.
- **Execução resiliente:** *Claim* atômico de destino (`UPLOADING`), retomada por checkpoint `remoteRef`, retentativas com backoff exponencial e adiamento inteligente de cota do YouTube até meia-noite Pacific Time (com suporte a DST).

### Como Rodar Validação e Testes

Todos os testes automatizados rodam **100% localmente** contra servidores HTTP fake e stores em memória — nunca fazem chamadas reais às APIs do YouTube, Meta ou TikTok.

```bash
npm install
npm run typecheck
npm test --workspaces --if-present
npm run build
```

Cobertura automatizada verificada nos 4 workspaces (**206 testes passando, 0 falhas**):

| Workspace | Testes Passando | O Que É Validado |
|---|---:|---|
| `@fanout/core` | 117 | Todos os 5 adapters de plataforma, OAuth/refresh/rotação, classificação de erros (`code 190` vs `code 100`), upload em chunks e retomada `remoteRef`, criptografia AES-256-GCM, adaptação de texto e teto de 500 bytes UTF-8 do Threads, cálculo de cota YouTube com DST, validação `moov` + `ffprobe` para Reels, store de tokens de mídia |
| `@fanout/web` | 44 | Middleware de rotas públicas/protegidas, assinatura HMAC e renovação deslizante de sessão, chunks de 5 MB e `Content-Range`, `creator_info` e validadores das 6 UX Guidelines do TikTok, validação de payload de posts, exclusão segura de posts e arquivos |
| `@fanout/worker` | 27 | Claim atômico e deduplicação de jobs, adiamento de cota, backoff de retries, refresh/rotação de tokens e varreduras de saúde, políticas de limpeza `now` / `after_days` / `never` e bloqueio de *path traversal* |
| `@fanout/media` | 18 | Streaming autenticado em `/media/<token>`, `HEAD` e `Range`/`416`, teto de requisições, expiração por TTL, revogação imediata, `/robots.txt`, logs redatados e contenção de diretórios |

---

## Como Usei IA

O Fanout foi desenvolvido com assistentes de IA atuando como par de engenharia, sob direção arquitetural humana e validação rigorosa em ambiente real:

- **Papel do autor vs. IA:** Eu defini a arquitetura (monorepo self-hosted em Docker Compose, PostgreSQL/Prisma, Redis/BullMQ, isolamento de rede do `apps/media`), as regras de segurança e testes (100% fakes locais nos testes automatizados, zero segredos no Git, validação ponta a ponta em VPS real) e o escopo do produto. A IA atuou como par para pesquisa de APIs, implementação e escrita de testes — com cada entrega revisada e validada contra o comportamento real das plataformas.
- **Erros reais da IA, premissas quebradas e decisões/correções aplicadas (conferidos no `git log`):**
  1. **`.gitignore` sem âncora (`uploads/` e `data/`):** Funcionava localmente porque os arquivos já estavam em disco, mas deixou `apps/web/src/app/api/uploads/**` fora do Git, causando `404` no primeiro deploy real. Corrigido ancorando `/data/` e `/uploads/` na raiz do repositório (`a78f1d0`).
  2. **Classificação de erros Meta e polling de vídeo no Instagram:** O tratamento inicial marcava qualquer `OAuthException` como token expirado (mascarando erros de parâmetro `code: 100` e descartando `error_user_msg`) e consultava `video_status` em containers `video_url` (causando `subcode 2207065`). Corrigido restringindo `reauth_required` a HTTP `401` / `code: 190` e removendo `video_status` do polling `video_url` (`c826fed`, `ba45745`).
  3. **Premissas de transporte de mídia (`rupload` vs. `video_url` / `file_url`):** Testes reais invalidaram os padrões iniciais de upload: o `rupload` síncrono do Instagram falhou com `HTTP 400` em arquivos maiores e depois até em vídeos `<= 15 MB`, enquanto o crawler do Facebook barrou URLs de túnel temporário por `robots.txt`. Resolvido com o servidor isolado `apps/media` + `/robots.txt`, padrão `rupload` binário no Facebook Reels e padrão `url` no Instagram quando `MEDIA_PUBLIC_URL` está configurado (`0e9b772`, `ed2389b`, `44f314c`, `7dd5370`).
  4. **Teto de 500 bytes UTF-8 no Threads:** O adaptador de templates contava apenas caracteres e estourava 500 bytes em textos em português com acentos e emojis. Corrigido com truncamento seguro por grafema via `Intl.Segmenter` respeitando code points e bytes UTF-8 (`7dd5370`).
  5. **Redirecionamento na raiz `/` na auditoria do TikTok:** Redirecionar `/` direto para `/login` gerou recusa inicial do Website URL no App Review em Produção. Optei por **não** fornecer senha de produção a revisores externos e decidi implementar uma landing page pública na raiz `/` para visitantes deslogados, mantendo `/` como Dashboard para sessões autenticadas e preservando todas as rotas privadas protegidas (`8fae9a8`) — aprovado na resubmissão.
  6. **Decisões explícitas de escopo e congelamento em auditoria:** Manter o produto focado exclusivamente em vídeo (evitando inflar escopo com posts estáticos) e congelar alterações na UI e no OAuth do TikTok enquanto a auditoria separada de Direct Post está `Under review`, unificando apenas os controles das demais plataformas (`7dd5370`).

---

## Estrutura do Monorepo e Índice da Documentação

```text
.
├── .github/
│   └── workflows/
│       └── ci.yml           # CI no GitHub Actions (typecheck, 206 testes com fakes locais e build)
├── apps/
│   ├── web/                 # Interface Next.js 15 App Router, auth, callbacks OAuth, upload em chunks e APIs de posts
│   ├── worker/              # Processador BullMQ de publicação, refresh/checagem de tokens e limpeza segura de disco
│   └── media/               # Servidor HTTP isolado e read-only para /media/<token> e /robots.txt
├── packages/
│   └── core/                # Schema/migrations Prisma, criptografia AES-256-GCM, 5 adapters, adaptação de texto, validador Reels e cálculo de cota
├── scripts/
│   └── hash-password.mjs    # Gerador interativo de hash de senha (bcrypt + base64)
├── docs/                    # ADRs, checklists de configuração nos portais, regras de aprovação e logs de testes reais
├── Caddyfile                # Roteamento HTTPS standalone em produção (desativa gzip em /media/* e /robots.txt)
├── docker-compose.yml       # Stack base/local (web, worker, media, postgres, redis)
├── docker-compose.prod.yml  # Override de produção com Caddy standalone e HTTPS automático
├── docker-compose.proxy.yml # Override de produção para reverse proxy Docker já existente
└── .env.example             # Referência documentada de todas as variáveis de ambiente
```

### Índice da Documentação (`docs/`)

| Documento | Finalidade |
|---|---|
| [docs/decisions.md](./docs/decisions.md) | Registros de Decisão Arquitetural (ADRs) e justificativas técnicas |
| [docs/manual-steps.md](./docs/manual-steps.md) | Passo a passo nos portais Google Cloud, Meta Developers e TikTok for Developers |
| [docs/platform-approvals.md](./docs/platform-approvals.md) | Cotas, duração de tokens, limites de API e requisitos de aprovação de cada rede |
| [docs/audit-checklist.md](./docs/audit-checklist.md) | Checklist para auditoria de compliance e extensão de cota do YouTube |
| [docs/tiktok-audit-checklist.md](./docs/tiktok-audit-checklist.md) | Diretrizes UX de Direct Post do TikTok, justificativa de escopos e roteiro do vídeo demo |
| [docs/phase1-run-log.md](./docs/phase1-run-log.md) | Log de aceitação da Fase 1 (Autenticação + YouTube) |
| [docs/phase2-real-test.md](./docs/phase2-real-test.md) | Roteiro de testes reais e descobertas validadas no Instagram Reels |
| [docs/phase2-run-log.md](./docs/phase2-run-log.md) | Log de aceitação da Fase 2 (Instagram Reels) |
| [docs/phase3-real-test.md](./docs/phase3-real-test.md) | Roteiro de testes reais, descobertas em Sandbox e aprovação em duas etapas do TikTok |
| [docs/phase3-run-log.md](./docs/phase3-run-log.md) | Log de aceitação da Fase 3 (TikTok Sandbox e Inbox/Draft) |
| [docs/phase4-real-test.md](./docs/phase4-real-test.md) | Roteiro de testes reais e descobertas validadas em Threads e Página do Facebook |
| [docs/phase4-run-log.md](./docs/phase4-run-log.md) | Log de aceitação da Fase 4 (Threads e Página do Facebook) |

---

## Licença

MIT — consulte [LICENSE](./LICENSE).
