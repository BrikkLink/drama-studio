cd /home/claude/drama-studio
FX=apps/backend/test/fixtures/
: > /tmp/e2e_all.log
for t in mobile_flow character_vault world_builder providers prompt_factory generations real_providers video voice storyboard performance media production coherence prompt_factory prompt_factory; do
  if [ $t = real_providers ] || [ $t = video ]; then E2E_REAL_FAKES=1 bash tests/e2e/dev-stack.sh > /tmp/e2e/stack.log 2>&1; elif [ $t = performance ]; then E2E_FAST_RETRY=1 bash tests/e2e/dev-stack.sh > /tmp/e2e/stack.log 2>&1; else bash tests/e2e/dev-stack.sh > /tmp/e2e/stack.log 2>&1; fi || { echo "$t → pile KO" >> /tmp/e2e_all.log; continue; }
  case $t in providers|generations|real_providers|video|voice|storyboard|performance|media|production|coherence) a="";; *) a=$FX;; esac
  r=$(timeout 300 python3 tests/e2e/$t.py http://localhost:4173 code-e2e-1234 $a 2>&1 | tail -1)
  echo "$t → $r" >> /tmp/e2e_all.log
done
for pid in $(pgrep -f "dist/server.js"); do grep -qz "^API_PORT=3002$" /proc/$pid/environ 2>/dev/null && kill $pid; done
pkill -f "vite.js preview"; pkill -f fake_servers.mts
echo FIN >> /tmp/e2e_all.log
