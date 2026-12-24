import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildIndex } from '../src/indexer.mjs'

test('indexes HTML inline scripts, Java/Kotlin interop, C++ JNI, and Protobuf', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-multilang-'))
  try {
    mkdirSync(path.join(tmp, 'web'), { recursive: true })
    mkdirSync(path.join(tmp, 'android/com/demo'), { recursive: true })
    mkdirSync(path.join(tmp, 'cpp'), { recursive: true })
    mkdirSync(path.join(tmp, 'proto'), { recursive: true })

    writeFileSync(path.join(tmp, 'web/page.html'), `<!doctype html>
<html><body><script src="./app.js"></script><script>
async function submitOrder() {
  return fetch('/api/orders/create', { method: 'POST' })
}
</script></body></html>`)
    writeFileSync(path.join(tmp, 'web/static.html'), '<html><body><p>Pure docs without script</p></body></html>')
    writeFileSync(path.join(tmp, 'web/app.js'), 'export function boot() { return fetch("/api/orders/list") }\n')

    writeFileSync(path.join(tmp, 'android/com/demo/Bridge.java'), `package com.demo;
public class Bridge {
  public static void startEngine() {}
}
`)
    writeFileSync(path.join(tmp, 'android/com/demo/Main.kt'), `package com.demo
class Main {
  fun run() { Bridge.startEngine() }
}
`)
    writeFileSync(path.join(tmp, 'cpp/native.cpp'), `#include "helper.h"
extern "C" void Java_com_demo_Bridge_start(void* env) {
}
`)
    writeFileSync(path.join(tmp, 'cpp/helper.h'), 'void init_helper() {}\n')
    writeFileSync(path.join(tmp, 'proto/service.proto'), `syntax = "proto3";
service CoachService {
  rpc Advise (AdviseReq) returns (AdviseResp);
}
message AdviseReq { string id = 1; }
`)

    const idx = buildIndex(tmp)
    const byPath = Object.fromEntries(idx.files.map((f) => [f.path, f]))

    assert.ok(byPath['web/page.html'], 'interactive HTML should be indexed')
    assert.equal(byPath['web/static.html'], undefined, 'pure static HTML without script should be skipped')
    assert.ok(byPath['web/page.html'].symbols.some((s) => s.name === 'submitOrder'))
    assert.ok(byPath['web/page.html'].anchors.some((a) => a.value === '/api/orders/create'))
    assert.ok(byPath['web/page.html'].imports.includes('web/app.js'))

    assert.ok(byPath['android/com/demo/Bridge.java'], 'Java file should be indexed')
    assert.ok(byPath['android/com/demo/Main.kt'].imports.includes('android/com/demo/Bridge.java'), 'Kotlin should link to same-package Java class')

    assert.ok(byPath['cpp/native.cpp'].symbols.some((s) => s.name === 'Java_com_demo_Bridge_start'))
    assert.ok(byPath['cpp/native.cpp'].imports.includes('cpp/helper.h'))

    assert.ok(byPath['proto/service.proto'].symbols.some((s) => s.name === 'CoachService' && s.kind === 'Service'))
    assert.ok(byPath['proto/service.proto'].symbols.some((s) => s.name === 'Advise' && s.kind === 'Rpc'))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
