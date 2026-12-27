#!/bin/sh
# 模擬「伺服器看的時候資料夾還在，tmux 要進去時已經進不去」：開新視窗前把記號檔寫的那個資料夾改名。
# 其他指令原樣交給真的 tmux（FAKE_REAL_TMUX）。
case " $* " in
  *" new-session "*)
    if [ -f "$FAKE_VANISH_MARK" ]; then
      dir=$(cat "$FAKE_VANISH_MARK"); rm -f "$FAKE_VANISH_MARK"
      [ -n "$dir" ] && mv "$dir" "$dir.gone"
    fi ;;
esac
exec "$FAKE_REAL_TMUX" "$@"
