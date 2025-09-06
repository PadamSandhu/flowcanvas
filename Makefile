.PHONY: install dev web seed test typecheck build

install:
	npm install --no-package-lock

dev:
	npm run dev

web:
	npm run web

seed:
	npm run seed

test:
	npm test

typecheck:
	npm run typecheck

build:
	npm run build
