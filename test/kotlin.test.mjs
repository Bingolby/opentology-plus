import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildIndex } from '../src/indexer.mjs'
import { queryIndex } from '../src/query.mjs'

test('Kotlin symbols & scopes index data classes, sealed interfaces, objects, companion objects, extension/composable/expr functions, typealiases, and const vals', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-kt-sym-'))
  try {
    mkdirSync(path.join(tmp, 'src/main/java/com/example'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'src/main/java/com/example/Models.kt'),
      `package com.example

typealias TrackId = String
const val MAX_RETRY = 3

/** KDoc mentions class FakeInComment { fun ghost() {} } */
data class Song(
    val id: TrackId,
    val title: String,
    val note: String = "a { b } (c)" // brace inside string
)

data class PlayerState(val playing: Boolean) {
    fun toggle(): Boolean = !playing

    companion object {
        fun empty() = PlayerState(false)
    }
}

sealed interface Route {
    data class Detail(val id: String) : Route
    data object Search : Route
}

enum class Tab { Home, Me }

object Session {
    fun clear() = resetPrefs()
    private fun resetPrefs() {}
}

fun JSONObject.toSong(): Song = Song(optString("id"), optString("title"))

@Composable
fun HomeBadge(state: PlayerState) {
    val label = formatBadge(state)
    RenderText(label)
}

suspend fun fetchFeed() {
    val res = loadRemote()
    return res
}
`,
    )

    const idx = buildIndex(tmp)
    assert.equal(idx.stats.files, 1)
    const f = idx.files[0]
    assert.equal(f.lang, 'kotlin')
    const names = new Map(f.symbols.map((s) => [s.name, s.kind]))
    assert.equal(names.get('TrackId'), 'Type')
    assert.equal(names.get('MAX_RETRY'), 'Const')
    assert.equal(names.get('Song'), 'Class')
    assert.equal(names.get('PlayerState'), 'Class')
    assert.equal(names.get('PlayerState.toggle'), 'Method')
    assert.equal(names.get('PlayerState.empty'), 'Method')
    assert.equal(names.get('Route'), 'Interface')
    assert.equal(names.get('Route.Detail'), 'Class')
    assert.equal(names.get('Route.Search'), 'Object')
    assert.equal(names.get('Tab'), 'Class')
    assert.equal(names.get('Session'), 'Object')
    assert.equal(names.get('Session.clear'), 'Method')
    assert.equal(names.get('toSong'), 'Function')
    assert.equal(names.get('HomeBadge'), 'Function')
    assert.equal(names.get('fetchFeed'), 'Function')
    assert.equal(names.has('FakeInComment'), false)
    assert.equal(names.has('ghost'), false)

    const callPairs = new Set(f.calls.map((c) => `${c.caller}->${c.callee}`))
    assert.ok(callPairs.has('Session.clear->resetPrefs'))
    assert.ok(callPairs.has('HomeBadge->formatBadge'))
    assert.ok(callPairs.has('fetchFeed->loadRemote'))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('Kotlin resolves explicit imports, nested imports, wildcard imports, reverse importedBy, and 2-hop callers', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-kt-imp-'))
  try {
    mkdirSync(path.join(tmp, 'app/src/main/java/com/example/data'), { recursive: true })
    mkdirSync(path.join(tmp, 'app/src/main/java/com/example/nav'), { recursive: true })
    mkdirSync(path.join(tmp, 'app/src/main/java/com/example/ui'), { recursive: true })

    writeFileSync(
      path.join(tmp, 'app/src/main/java/com/example/data/Api.kt'),
      `package com.example.data
object Api {
    fun songUrl(id: String) = "/api/song/url?id=" + id
}
`,
    )
    writeFileSync(
      path.join(tmp, 'app/src/main/java/com/example/data/Models.kt'),
      `package com.example.data
data class Track(val id: String)
`,
    )
    writeFileSync(
      path.join(tmp, 'app/src/main/java/com/example/nav/Routes.kt'),
      `package com.example.nav
sealed interface Route {
    data class Detail(val id: String) : Route
}
`,
    )
    writeFileSync(
      path.join(tmp, 'app/src/main/java/com/example/ui/State.kt'),
      `package com.example.ui
import com.example.data.Api
import com.example.data.*
import com.example.nav.Route.Detail

class AppState {
    fun load(id: String): Track {
        Api.songUrl(id)
        val r = Detail(id)
        return Track(r.id)
    }
}
`,
    )
    writeFileSync(
      path.join(tmp, 'app/src/main/java/com/example/ui/Shell.kt'),
      `package com.example.ui
fun MainShell(s: AppState) {
    s.load("1")
}
`,
    )

    const idx = buildIndex(tmp)
    const byPath = new Map(idx.files.map((f) => [f.path, f]))
    const api = byPath.get('app/src/main/java/com/example/data/Api.kt')
    const models = byPath.get('app/src/main/java/com/example/data/Models.kt')
    const routes = byPath.get('app/src/main/java/com/example/nav/Routes.kt')
    const state = byPath.get('app/src/main/java/com/example/ui/State.kt')

    assert.deepEqual(api.importedBy, ['app/src/main/java/com/example/ui/State.kt'])
    assert.deepEqual(models.importedBy, ['app/src/main/java/com/example/ui/State.kt'])
    assert.deepEqual(routes.importedBy, ['app/src/main/java/com/example/ui/State.kt'])
    assert.ok(state.importedBy.includes('app/src/main/java/com/example/ui/Shell.kt'))

    const qOut = queryIndex(idx, 'Api')
    assert.match(qOut, /imported by \(1\): app\/src\/main\/java\/com\/example\/ui\/State\.kt/)
    assert.match(qOut, /2-hop callers \(1\): app\/src\/main\/java\/com\/example\/ui\/Shell\.kt/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('Kotlin resolves same-package implicit references without matching private symbols', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-kt-pkg-'))
  try {
    mkdirSync(path.join(tmp, 'ui/screens'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'ui/screens/Common.kt'),
      `package com.example.ui.screens
private val SECRET_TAG = "hidden"
fun PageFrame(title: String) {}
`,
    )
    writeFileSync(
      path.join(tmp, 'ui/screens/Home.kt'),
      `package com.example.ui.screens
fun HomeScreen() {
    PageFrame("Home")
}
`,
    )
    writeFileSync(
      path.join(tmp, 'ui/screens/Unrelated.kt'),
      `package com.example.ui.screens
fun OtherScreen() {
    val x = SECRET_TAG
}
`,
    )

    const idx = buildIndex(tmp)
    const byPath = new Map(idx.files.map((f) => [f.path, f]))
    assert.deepEqual(byPath.get('ui/screens/Common.kt').importedBy, ['ui/screens/Home.kt'])
    assert.deepEqual(byPath.get('ui/screens/Unrelated.kt').imports, [])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('Kotlin extracts route, Retrofit, header, intent, and env anchors and down-ranks tests', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-kt-anchor-'))
  try {
    mkdirSync(path.join(tmp, 'app/src/main/java/com/jmc/aiqt'), { recursive: true })
    mkdirSync(path.join(tmp, 'app/src/androidTest/java/com/jmc/aiqt'), { recursive: true })
    mkdirSync(path.join(tmp, 'app/src/test/java/com/jmc/aiqt'), { recursive: true })

    writeFileSync(
      path.join(tmp, 'app/src/main/java/com/jmc/aiqt/Client.kt'),
      `package com.jmc.aiqt
object Client {
    @GET("/v2/tracks")
    fun listTracks(): String = ""

    fun play(id: String) {
        val url = "/api/song/url?id=" + id
        val hdr1 = "x-token"
        val hdr2 = "X-JMC-Trace-ID"
        val act = "com.jmc.aiqt.DRIVING"
        val mode = System.getenv("AIQT_ENV_MODE")
    }
}
`,
    )
    writeFileSync(
      path.join(tmp, 'app/src/main/java/com/jmc/aiqt/AccountPolicy.kt'),
      `package com.jmc.aiqt
class AccountPolicy {
    fun checkPolicy() = true
}
`,
    )
    writeFileSync(
      path.join(tmp, 'app/src/test/java/com/jmc/aiqt/AccountPolicyTest.kt'),
      `package com.jmc.aiqt
class AccountPolicyTest {
    fun checkPolicy() = AccountPolicy().checkPolicy()
}
`,
    )
    writeFileSync(
      path.join(tmp, 'app/src/androidTest/java/com/jmc/aiqt/AccountPolicyUiTest.kt'),
      `package com.jmc.aiqt
class AccountPolicyUiTest {
    fun verifyAccountPolicy() = AccountPolicy().checkPolicy()
}
`,
    )

    const idx = buildIndex(tmp)
    const client = idx.files.find((f) => f.path.endsWith('Client.kt'))
    const anchorSet = new Set(client.anchors.map((a) => `${a.kind}:${a.value}`))
    assert.ok(anchorSet.has('route:GET /v2/tracks'))
    assert.ok(anchorSet.has('route:/api/song/url'))
    assert.ok(anchorSet.has('header:x-token'))
    assert.ok(anchorSet.has('header:X-JMC-Trace-ID'))
    assert.ok(anchorSet.has('intent:com.jmc.aiqt.DRIVING'))
    assert.ok(anchorSet.has('env:AIQT_ENV_MODE'))

    const qRoute = queryIndex(idx, '/api/song/url')
    assert.match(qRoute, /\[route\] \/api\/song\/url \(L7\)/)

    const qIntent = queryIndex(idx, 'com.jmc.aiqt.DRIVING')
    assert.match(qIntent, /\[intent\] com\.jmc\.aiqt\.DRIVING \(L10\)/)

    const qPolicy = queryIndex(idx, 'AccountPolicy')
    assert.ok(qPolicy.indexOf('AccountPolicy.kt') < qPolicy.indexOf('AccountPolicyTest.kt'))
    assert.ok(qPolicy.indexOf('AccountPolicy.kt') < qPolicy.indexOf('AccountPolicyUiTest.kt'))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
