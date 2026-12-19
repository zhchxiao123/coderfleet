# ============================================================
#  CoderFleet — 统一工作容器镜像
#  包含：Python 3.12 / Node.js 24 / Rust / Java 21 + Maven
#        Codex CLI / Claude Code / OpenCode / Hermes / Grok / Kimi / Pi / DeepSeek Harness / Copilot / Kiro / Droid
#        FFmpeg / LibreOffice (headless) / Playwright + Chromium
#  平台：linux/amd64 + linux/arm64（多平台镜像）
# ============================================================

FROM ubuntu:24.04

# 避免交互式安装询问
ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=Asia/Shanghai
# C.UTF-8 is always available on glibc systems (no locale-gen needed).
# Without this, bash readline will not correctly echo multibyte UTF-8 input.
ENV LANG=C.UTF-8
ENV LC_ALL=C.UTF-8

# ── 基础系统工具 ──────────────────────────────────────────
RUN apt-get update && apt-get install -y --no-install-recommends \
    # 网络工具
    curl wget ca-certificates netcat-openbsd iputils-ping dnsutils iproute2 \
    # 远程与传输（ssh/scp/sftp/ssh-keygen；relay 容器里 ssh 经 ALL_PROXY 出网，见下一段）
    openssh-client rsync \
    # 开发基础（gnupg、xz-utils 原本只是被别的包间接带入，这里写明）
    git git-lfs build-essential pkg-config gnupg xz-utils \
    # Python 依赖
    libssl-dev libffi-dev zlib1g-dev libbz2-dev \
    libreadline-dev libsqlite3-dev liblzma-dev \
    # 系统工具与常用开发工具
    bash-completion less vim nano tmux jq fzf htop tree zip unzip fd-find tzdata \
    # 诊断排障（procps 基础镜像已带，写明是为了不依赖基础镜像；mtr 走 ICMP，只在 PROXY=off 容器里能用）
    procps lsof file strace psmisc socat mtr-tiny \
    # 数据库客户端
    sqlite3 postgresql-client redis-tools \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# relay 容器没有出网路由：设了 ALL_PROXY 时 ssh 也经 relay 的 HTTP CONNECT 出去；
# PROXY=off 容器没有 ALL_PROXY，这段不生效；本机和容器网段永远直连
# （172.21.* 是 INTERNAL_SUBNET 的默认值；改了网段时，连别的容器的 ssh 会改经 relay 转一手）
RUN printf '%s\n' \
    'Match host *,!localhost,!127.0.0.1,!172.21.* exec "env | grep -q ^ALL_PROXY=."' \
    "    ProxyCommand sh -c 'p=\"\${ALL_PROXY#*://}\"; p=\"\${p##*@}\"; exec nc -X connect -x \"\${p%%/*}\" \"\$0\" \"\$1\"' %h %p" \
    > /etc/ssh/ssh_config.d/coderfleet-relay.conf

# ── GitHub CLI (gh) ───────────────────────────────────────
RUN mkdir -p -m 755 /etc/apt/keyrings \
    && wget -qO- https://cli.github.com/packages/githubcli-archive-keyring.gpg | tee /etc/apt/keyrings/githubcli-archive-keyring.gpg > /dev/null \
    && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
    && apt-get update \
    && apt-get install -y gh \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# ── Node.js 24 (via NodeSource) ───────────────────────────
# DeepSeek Harness 0.3.0-rc.2 requires at least 24.22.3 on the Node 24 line.
RUN curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource.sh \
    && bash /tmp/nodesource.sh && rm /tmp/nodesource.sh \
    && apt-get install -y 'nodejs=24.*' \
    && dpkg --compare-versions "$(node -p 'process.versions.node')" ge 24.22.3 \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# 验证 Node 版本并安装常用全局包
# Pin npm below the optionalDependencies regression window (npm/cli #8464,
# #8628: npm >=11.5.0 can silently skip installing a package's
# optionalDependencies — e.g. @anthropic-ai/claude-code's native binary —
# while still exiting 0). Don't float this back to npm@latest without first
# checking those issues are closed upstream.
RUN node --version && npm install -g npm@11.4.2 && npm --version

# ── Python 3.12 (via deadsnakes PPA) ─────────────────────
RUN apt-get update && apt-get install -y --no-install-recommends \
    software-properties-common \
    && add-apt-repository ppa:deadsnakes/ppa \
    && apt-get update && apt-get install -y --no-install-recommends \
    python3.12 python3.12-dev python3.12-venv python3-pip \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# 设置 python3.12 为默认 python3
RUN update-alternatives --install /usr/bin/python3 python3 /usr/bin/python3.12 1 \
    && update-alternatives --install /usr/bin/python  python  /usr/bin/python3.12 1

# 安装常用 Python 工具
# Ubuntu 24.04 实行 PEP 668，系统 Python 需加 --break-system-packages
RUN pip3 install --no-cache-dir --break-system-packages \
    uv ruff black mypy pexpect

# ── Codex CLI ─────────────────────────────────────────────
# Pinned: the worker drives `codex app-server` and puts 插话 in with turn/steer (accepted with 0.173.0; the server offers gpt-6.3-astra to 0.177.3 but not to 0.173.0).
# An unpinned line would also stay in the layer cache and keep an old Codex across releases.
ARG CODEX_VERSION=0.177.3
RUN npm install -g @openai/codex@${CODEX_VERSION}

# ── Claude Code CLI ───────────────────────────────────────
RUN npm install -g @anthropic-ai/claude-code

# The Agent SDK requires a newer MCP than the host FastAPI server. Keep its
# dependencies and bundled CLI in a dedicated environment; the installer pins
# the SDK and verifies that the platform wheel contains an executable CLI.
COPY scripts/install_claude_sdk.py /usr/local/bin/coderfleet-install-claude-sdk
RUN python3 /usr/local/bin/coderfleet-install-claude-sdk \
    --venv /opt/coderfleet-claude-sdk-venv
ENV CODERFLEET_CLAUDE_SDK_PYTHON=/opt/coderfleet-claude-sdk-venv/bin/python

# ── OpenCode CLI ──────────────────────────────────────────
RUN npm install -g opencode-ai@latest

# ── code-server（浏览器内 VS Code）────────────────────────
RUN curl -fsSL https://code-server.dev/install.sh | sh

# ── Hermes Agent ──────────────────────────────────────────
# ripgrep is required by hermes code-search tools
RUN apt-get update && apt-get install -y --no-install-recommends ripgrep \
    && apt-get clean && rm -rf /var/lib/apt/lists/*
# Install in an isolated venv to avoid conflicts with Debian-managed packages
# (e.g. PyJWT installed by apt has no RECORD file and cannot be uninstalled by pip)
RUN python3 -m venv /opt/hermes-venv \
    && /opt/hermes-venv/bin/pip install --no-cache-dir \
        'hermes-agent[acp]' \
        anthropic \
        openai \
        google-genai \
        mistralai \
    && ln -s /opt/hermes-venv/bin/hermes-acp /usr/local/bin/hermes-acp \
    && ln -s /opt/hermes-venv/bin/hermes /usr/local/bin/hermes

# ── Grok Build CLI (xAI，2.x 统一版，原 Cursor CLI 并入) ──
# 统一版安装器把二进制放在 $GROK_HOME/downloads/agent-host-<版本>-<平台>，
# $GROK_HOME/bin/grok 是指向它的 symlink（agent、cursor-agent 也是同一个文件）。
# 账号的 ~/.grok 运行时会被挂载覆盖，所以这里用临时 HOME 执行安装，只把实体
# 二进制复制到 /usr/local/bin/grok；首次启动时它会把运行时解压到账号自己的 ~/.grok。
# 该平台没有对应二进制时，安装步骤会被跳过而不中断构建。
RUN set -eux; \
    grok_home="$(mktemp -d)"; \
    curl -fsSL https://x.ai/cli/unified/install.sh -o /tmp/grok-install.sh; \
    if HOME="$grok_home" GROK_HOME="$grok_home/.grok" bash /tmp/grok-install.sh; then \
        rm -f /usr/local/bin/grok /usr/local/bin/agent /usr/local/bin/grok-agent; \
        cp -L "$grok_home/.grok/bin/grok" /usr/local/bin/grok; \
        chmod 755 /usr/local/bin/grok; \
        GROK_HOME=/tmp/grok-home grok --version; \
        rm -rf /tmp/grok-home; \
    else \
        echo "WARNING: Grok CLI installation skipped (unsupported on $(uname -m))"; \
    fi; \
    rm -rf "$grok_home" /tmp/grok-install.sh

# ── Kimi Code CLI ────────────────────────────────────────
# Use the official native binary installer instead of npm — kept even after the
# Node 20→22 bump made an npm install viable, to avoid an unnecessary churn on an
# already-working install path. Revisit only if the standalone installer breaks.
ARG KIMI_CODE_VERSION=0.11.0
RUN set -eux; \
    curl -fsSL https://code.kimi.com/kimi-code/install.sh -o /tmp/kimi-code-install.sh; \
    KIMI_VERSION="${KIMI_CODE_VERSION}" \
    KIMI_INSTALL_DIR=/opt/kimi-code \
    KIMI_NO_MODIFY_PATH=1 \
    bash /tmp/kimi-code-install.sh; \
    ln -sf /opt/kimi-code/bin/kimi /usr/local/bin/kimi; \
    chmod -R a+rx /opt/kimi-code; \
    kimi --version; \
    rm -f /tmp/kimi-code-install.sh

# ── Pi Agent CLI ───────────────────────────────────────────
# --ignore-scripts per pi's own install docs (no install-time scripts needed).
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent \
    && pi --version

# ── Trellis (engineering framework for AI coding) ─────────
RUN npm install -g @mindfoldhq/trellis@latest \
    && trellis --version

# ── RTK (Rust Token Killer) ───────────────────────────────
# CLI proxy that compresses common dev-command output before it reaches an
# LLM's context. install.sh auto-detects arch (amd64/arm64) and verifies
# the release tarball's SHA-256 checksum before extracting.
RUN curl -fsSL https://raw.githubusercontent.com/rtk-ai/rtk/refs/heads/master/install.sh \
    | RTK_INSTALL_DIR=/usr/local/bin sh \
    && rtk --version

# ── Rust 1.93.0 ───────────────────────────────────────────
# 默认用国内镜像；在国外构建（例如 CI 发布的镜像）时换成官方源：
#   --build-arg RUSTUP_MIRROR=https://static.rust-lang.org --build-arg RUSTUP_INIT=https://sh.rustup.rs
ARG RUSTUP_MIRROR=https://rsproxy.cn
ARG RUSTUP_INIT=https://rsproxy.cn/rustup-init.sh
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH \
    RUSTUP_DIST_SERVER=$RUSTUP_MIRROR \
    RUSTUP_UPDATE_ROOT=$RUSTUP_MIRROR/rustup
RUN curl --proto '=https' --tlsv1.2 -sSf $RUSTUP_INIT | sh -s -- -y --no-modify-path --default-toolchain 1.93.0 \
    && chmod -R a+w $RUSTUP_HOME $CARGO_HOME \
    && rustc --version

# ── Java 21 (OpenJDK) + Maven ─────────────────────────────
RUN apt-get update && apt-get install -y --no-install-recommends \
    openjdk-21-jdk \
    maven \
    && apt-get clean && rm -rf /var/lib/apt/lists/* \
    && ln -sfn "$(readlink -f /usr/bin/java | sed 's|/bin/java||')" /usr/lib/jvm/java-21
ENV JAVA_HOME=/usr/lib/jvm/java-21
ENV PATH=$JAVA_HOME/bin:$PATH

# ── FFmpeg ────────────────────────────────────────────────
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# ── LibreOffice（含中文字体与语言包）────────────────────
# 只装 Writer / Calc / Impress / Draw + headless 核心，跳过 Java / Base
RUN apt-get update && apt-get install -y --no-install-recommends \
    libreoffice-writer \
    libreoffice-calc \
    libreoffice-impress \
    libreoffice-draw \
    libreoffice-l10n-zh-cn \
    fonts-wqy-zenhei \
    fonts-noto-cjk \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# ── Playwright + Chromium ─────────────────────────────────
# 1. Python Playwright 包（同时提供 `playwright` CLI）
RUN pip3 install --no-cache-dir --break-system-packages playwright

# 2. 浏览器统一安装到全局共享路径，两种语言运行时共用，避免重复下载
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers

# 3. 安装 Chromium 系统依赖，再下载 Chromium 二进制
#    playwright install-deps 内部会调用 apt，需要 root
RUN playwright install-deps chromium \
    && playwright install chromium \
    && chmod -R a+rx /opt/playwright-browsers

# 4. Node.js Playwright（复用 PLAYWRIGHT_BROWSERS_PATH，无需重新下载浏览器）
RUN npm install -g playwright

# ── 创建非特权用户 byclaw（含 sudo 免密）─────────────────
RUN apt-get update && apt-get install -y --no-install-recommends sudo \
    && apt-get clean && rm -rf /var/lib/apt/lists/* \
    && groupadd -r byclaw && useradd -r -g byclaw -m -s /bin/bash byclaw \
    && chown -R byclaw:byclaw /opt/hermes-venv \
    && echo 'byclaw ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/byclaw \
    && chmod 440 /etc/sudoers.d/byclaw

# ── 工作目录和环境变量 ────────────────────────────────────
RUN mkdir -p /workspace && chown byclaw:byclaw /workspace
WORKDIR /workspace

# 这两个目录由 CoderFleet 按账号挂载，容器内路径固定
# Codex 认证：/home/byclaw/.codex   由 CODEX_HOME 控制
# Claude 认证：/home/byclaw/.claude  由 CLAUDE_CONFIG_DIR 控制
# OpenCode 数据：/home/byclaw/.opencode（运行时按账号挂载并设置 XDG_*_HOME）
ENV CODEX_HOME=/home/byclaw/.codex
ENV CLAUDE_CONFIG_DIR=/home/byclaw/.claude
ENV PATH=/home/byclaw/.local/bin:$PATH

# Google Antigravity CLI. URLs and digests come from the official per-arch updater manifest.
RUN set -eu; \
    release="https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.15-5514532022517760"; \
    case "$(dpkg --print-architecture)" in \
      amd64) asset=linux-x64/cli_linux_x64.tar.gz; sha=af3f0be58b8475940d79f9abea19e762ecc3d265ea9f56cff8dd805e27ba299b44a305a79504a7ffe6ebdfa29a294c56edc4caed1875990bfaf2fef1508ec8b0 ;; \
      arm64) asset=linux-arm/cli_linux_arm64.tar.gz; sha=d64ad759781b50dfacfa7d9826c0ad469959d01bdf5a170acd4c83472eba31c677baf0052ac8ab48eef40f0d3f0e26057e752aabd24331c79f4c881d4b872125 ;; \
      *) echo "Unsupported Antigravity architecture" >&2; exit 1 ;; \
    esac; \
    stage="$(mktemp -d)"; trap 'rm -rf "$stage"' EXIT; \
    curl --fail --silent --show-error --location --retry 3 "$release/$asset" -o "$stage/agy.tar.gz"; \
    printf '%s  %s\n' "$sha" "$stage/agy.tar.gz" | sha512sum --check --status; \
    tar -xzf "$stage/agy.tar.gz" -C "$stage" antigravity; \
    install -m 0755 "$stage/antigravity" /usr/local/bin/agy; \
    test "$(agy --version)" = "1.5.15"

# DeepSeek Harness. Keep the ACP release in sync with acp-worker.ts.
ARG DSH_VERSION=0.3.0-rc.2
RUN set -eu; \
    npm install -g --ignore-scripts @deepseek-ai/dsh@${DSH_VERSION}; \
    export DSH_HOME="$(mktemp -d)" DSH_TELEMETRY_DISABLED=1; \
    test "$(dsh --version)" = "$DSH_VERSION"; \
    dsh --profile acp --help >/dev/null; \
    rm -rf "$DSH_HOME"

# Copilot's SDK resolves the matching platform runtime from its optional dependencies.
RUN npm install --prefix /opt/coderfleet --include=optional --no-audit --no-fund @microsoft/copilot-sdk@2.0.16 \
    && test -d "/opt/coderfleet/node_modules/@microsoft/copilot-sdk-linux-$(node -p process.arch)" \
    && npm install -g @augmentcode/auggie@1.3.0

# Kiro V3 and Factory Droid. Hashes from the release manifests (x64 baseline works on non-AVX2 hosts).
RUN set -eu; \
    case "$(dpkg --print-architecture)" in \
      amd64) kiro=x86_64; droid=x64-baseline; \
        kiro_sha=19440f0d36c9812a8707687c57f35bce4568d2d4cec5ef7d2e078c89f8b77cd4; \
        droid_sha=201531469c2b6dd866511698213b29f497195119d08027b2c947c765d9d744c9 ;; \
      arm64) kiro=aarch64; droid=arm64; \
        kiro_sha=6181f9acc24d1f4ed02cfedd03bdbb54281b735da5e83e2afcdb2efa39d84b87; \
        droid_sha=f38ae6acf87bb07926520f6d68289c9bff74fc4f98fdb82e83e6f59d98d4d40e ;; \
      *) exit 1 ;; \
    esac; \
    stage="$(mktemp -d)"; trap 'rm -rf "$stage"' EXIT; \
    curl -fsSL --retry 3 "https://prod.download.cli.kiro.dev/stable/3.13.0/kirocli-$kiro-linux.zip" -o "$stage/kiro.zip"; \
    echo "$kiro_sha  $stage/kiro.zip" | sha256sum --check --status; \
    unzip -q "$stage/kiro.zip" 'kirocli/bin/*' -d "$stage"; \
    install -m 0755 "$stage"/kirocli/bin/kiro-cli* /usr/local/bin/; \
    curl -fsSL --retry 3 "https://downloads.factory.ai/factory-cli/releases/1.38.0/linux/$droid/droid" -o "$stage/droid"; \
    echo "$droid_sha  $stage/droid" | sha256sum --check --status; \
    install -m 0755 "$stage/droid" /usr/local/bin/droid

# 容器浏览器的独立 X 显示与窗口管理器（仅通过私有 Unix 套接字连接）
RUN apt-get update && apt-get install -y --no-install-recommends tigervnc-standalone-server openbox xauth \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# 工作区可选的容器语言（src/conf.ts 的 CONTAINER_LOCALES）
RUN apt-get update && apt-get install -y --no-install-recommends locales \
    && locale-gen zh_CN.UTF-8 zh_TW.UTF-8 en_US.UTF-8 en_GB.UTF-8 ja_JP.UTF-8 ko_KR.UTF-8 \
        fr_FR.UTF-8 de_DE.UTF-8 es_ES.UTF-8 pt_BR.UTF-8 it_IT.UTF-8 ru_RU.UTF-8 \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# ── 启动脚本 ──────────────────────────────────────────────
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

COPY scripts/coderfleet_usage_status.py /usr/local/bin/coderfleet-usage-status
RUN chmod +x /usr/local/bin/coderfleet-usage-status

# ── 切换为非特权用户 ──────────────────────────────────────
USER byclaw

ENTRYPOINT ["/entrypoint.sh"]
CMD ["sleep", "infinity"]
