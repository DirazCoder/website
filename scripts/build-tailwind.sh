#!/bin/sh
# Rebuild the static Tailwind stylesheet (vendor/tailwind.css).
# Tailwind v4: the CLI lives in @tailwindcss/cli; sources are declared in
# tailwind-input.css (@source). No CDN at runtime.
set -e
cd "$(dirname "$0")/.."
npx @tailwindcss/cli -i tailwind-input.css -o vendor/tailwind.css --minify
echo "vendor/tailwind.css rebuilt: $(wc -c < vendor/tailwind.css) bytes"
