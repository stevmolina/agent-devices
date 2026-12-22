#!/bin/bash
set -euo pipefail
# No repository metadata, QA results, environment files or host mounts.
tar -cf - Dockerfile.qa package.json node_modules src/*.ts src/qa/*.ts src/limrun/*.ts scripts/{beta,session}-worker.ts artifacts/huerta/{dist,server,shared,package.json} |
  docker build -f Dockerfile.qa -t shiply-qa:beta -
