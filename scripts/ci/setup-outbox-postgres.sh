#!/usr/bin/env bash
set -eu
printf 'LANGBOARD_OUTBOX_TEST_DATABASE_URL=postgresql+psycopg://postgres:postgres@%s:5432/langboard_test\n' "${POSTGRES_HOST:?}" >> "${GITHUB_ENV:?}"
