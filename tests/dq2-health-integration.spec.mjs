import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const [app, navigation, page, healthPage] = await Promise.all([
  read('../src/App.jsx'),
  read('../src/config/navigation.jsx'),
  read('../src/pages/InternalSystem.jsx'),
  read('../public/dq2/dq2mon.html'),
  access(new URL('../public/dq2/dq2apilib.js', import.meta.url)),
])

assert.match(app, /path="\/dq2-health"/)
assert.match(app, /PERMISSIONS\.INTERNAL_VIEW/)
assert.match(navigation, /path: '\/dq2-health'/)
assert.match(page, /src=\{dq2HealthUrl\}/)
assert.match(healthPage, /<meta charset="UTF-8">/)
assert.match(healthPage, /src="dq2apilib\.js"/)

console.log('dq2-health-integration-ok')
