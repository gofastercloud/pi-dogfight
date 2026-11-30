.PHONY: build verify bench perf-capture

build:
	./node_modules/.bin/tsc --noEmit
	./node_modules/.bin/vite build

verify:
	./node_modules/.bin/tsc --noEmit
	./node_modules/.bin/vite build
	node tests/camera-smoothness.spec.mjs
	node tests/visual.spec.mjs

bench: build
	node tests/bench.spec.mjs

# Headed real-GPU capture: every camera × every explosion window (see tests/perf-capture.mjs)
perf-capture:
	node tests/perf-capture.mjs
