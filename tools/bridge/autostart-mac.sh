#!/bin/bash
# 로컬 브리지를 macOS 로그인 때 자동으로 띄운다(launchd 사용자 에이전트).
# 꺼지면 launchd 가 다시 띄운다. 터미널을 열어 둘 필요가 없다.
#
#   tools/bridge/autostart-mac.sh install     # 등록하고 바로 시작
#   tools/bridge/autostart-mac.sh uninstall   # 멈추고 등록 해제
#   tools/bridge/autostart-mac.sh status      # 실행 여부와 응답 확인
#   tools/bridge/autostart-mac.sh restart     # 다시 시작(브리지 코드를 고친 뒤)
#
# 브리지 옵션(--concurrency, --codex-model 등)은 install 뒤에 이어 쓰면 그대로 넘긴다.
#   tools/bridge/autostart-mac.sh install --codex-model gpt-5.x-codex
set -euo pipefail

LABEL="com.llm-translate.bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/llm-translate-bridge.log"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SERVER="$ROOT/tools/bridge/server.mjs"
DOMAIN="gui/$(id -u)"

# launchd 는 셸 설정(.zshrc)을 읽지 않아 PATH 가 짧다. 지금 셸에서 찾은 절대 경로를 박아 둔다.
find_bin() {
  command -v "$1" 2>/dev/null || true
}

xml_escape() {
  local s="$1"
  s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"
  printf '%s' "$s"
}

install() {
  local node claude codex
  node="$(find_bin node)"
  claude="$(find_bin claude)"
  codex="$(find_bin codex)"
  if [ -z "$node" ]; then
    echo "node 를 찾을 수 없습니다. Node.js 를 설치한 터미널에서 다시 실행하세요." >&2
    exit 1
  fi
  if [ -z "$claude" ] && [ -z "$codex" ]; then
    echo "claude 와 codex 둘 다 찾을 수 없습니다. 하나 이상 설치하고 로그인한 뒤 다시 실행하세요." >&2
    exit 1
  fi
  if curl -s -m 2 "http://127.0.0.1:8787/healthz" >/dev/null 2>&1 && ! launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    echo "8787 포트에서 이미 브리지가 돌고 있습니다. 터미널에서 띄운 브리지를 Ctrl+C 로 끈 뒤 다시 실행하세요." >&2
    exit 1
  fi

  local args="    <string>$(xml_escape "$node")</string>
    <string>$(xml_escape "$SERVER")</string>"
  [ -n "$claude" ] && args="$args
    <string>--claude-cmd</string>
    <string>$(xml_escape "$claude")</string>"
  [ -n "$codex" ] && args="$args
    <string>--codex-cmd</string>
    <string>$(xml_escape "$codex")</string>"
  for a in "$@"; do
    args="$args
    <string>$(xml_escape "$a")</string>"
  done

  # claude·codex 가 내부에서 다른 도구(node, git 등)를 부를 수 있어 PATH 도 지금 셸 기준으로 넘긴다.
  mkdir -p "$HOME/Library/LaunchAgents" "$(dirname "$LOG")"
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
$args
  </array>
  <key>WorkingDirectory</key>
  <string>$(xml_escape "$ROOT")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(xml_escape "$PATH")</string>
    <key>HOME</key>
    <string>$(xml_escape "$HOME")</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$LOG")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$LOG")</string>
</dict>
</plist>
EOF
  plutil -lint "$PLIST" >/dev/null
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "등록했습니다: $PLIST"
  echo "로그: $LOG"
  wait_ready
}

wait_ready() {
  for _ in $(seq 1 20); do
    if curl -s -m 1 "http://127.0.0.1:8787/healthz" >/dev/null 2>&1; then
      echo "브리지가 응답합니다: http://127.0.0.1:8787/v1"
      return 0
    fi
    sleep 0.5
  done
  echo "브리지가 10초 안에 응답하지 않았습니다. 로그를 확인하세요: tail -n 30 \"$LOG\"" >&2
  return 1
}

uninstall() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "자동 실행을 해제했습니다. 브리지도 멈췄습니다."
}

status() {
  if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    echo "자동 실행: 등록됨 ($PLIST)"
  else
    echo "자동 실행: 등록 안 됨"
  fi
  if curl -s -m 2 "http://127.0.0.1:8787/healthz"; then
    echo
  else
    echo "브리지 응답: 없음"
  fi
}

restart() {
  launchctl kickstart -k "$DOMAIN/$LABEL"
  wait_ready
}

cmd="${1:-}"
shift || true
case "$cmd" in
  install) install "$@" ;;
  uninstall) uninstall ;;
  status) status ;;
  restart) restart ;;
  *)
    echo "사용법: $0 install|uninstall|status|restart" >&2
    exit 2
    ;;
esac
