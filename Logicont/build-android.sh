#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
(
  cd web
  if [ ! -d node_modules ]; then npm ci; fi
  npm run lint
  npm run build
)
mkdir -p app/src/main/assets/web
cp -R web/dist/. app/src/main/assets/web/
gradle --max-workers=3 assembleDebug
