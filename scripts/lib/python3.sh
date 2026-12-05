#!/usr/bin/env bash
python3_door() {
  local candidates candidate
  case "$(uname -s)" in
    (MINGW* | MSYS* | CYGWIN*) candidates='python python3' ;;
    (*) candidates="$* python3 python" ;;
  esac
  for candidate in $candidates; do
    if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys' >/dev/null 2>&1; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 78
}
