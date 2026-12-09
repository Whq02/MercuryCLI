#!/usr/bin/env bash
exec "${BUN:-bun}" "$(dirname "$0")/prove-llmhost-wire.ts" reasoning
