/**
 * SC CF Browser Server — proxy HTTP che usa puppeteer-real-browser per bypassare
 * Cloudflare Turnstile su streaming-community.moi.
 *
 * Endpoints:
 *   GET  /health                          → status
 *   GET  /api/sc/home                     → catalogo unificato (tutti i generi)
 *   GET  /api/sc/genre?name=Azione        → titoli per genere
 *   GET  /api/sc/title?id=X&slug=Y        → dettaglio + episodi
 *   GET  /api/sc/search?q=...             → ricerca
 *
 * Avvio Railway: la porta viene passata via $PORT (default 3001).
 */

import http from 'node:http'
import { URL } from 'node:url'
import { connect } from 'puppeteer-real-browser'

const PORT = Number(process.env.PORT) || 3001
const SC_BASE = 'https://streaming-community.moi'
const NAV_TIMEOUT_MS = 60_000

let browser = null
let page = null
let cfReady = false
let cfSolving = false
let lastSolveAt = 0
const cache = new Map()
const CACHE_TTL_MS = 5 * 60 * 1000

function log(...args) {
  const ts = new Date().toISOString().slice(11, 19)
  console.log(`[${ts}]`, ...args)
}

async function launchBrowser() {
  log('Launching puppeteer-real-browser (headless=new mode)...')
  // headless='new' uses Chrome's new headless mode — much less RAM than non-headless+Xvfb
  // The turnstile:true auto-clicker should still work in new headless mode
  const result = await connect({
    headless: 'new',
    turnstile: true,
    connectOption: { defaultViewport: null },
    disableXvfb: true,  // no Xvfb needed in headless mode
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-software-rasterizer',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-ipc-flooding-protection',
      '--disable-component-update',
      '--disable-sync',
      '--disable-default-apps',
      '--disable-translate',
      '--disable-notifications',
      '--mute-audio',
      '--no-first-run',
      '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication,PrivacySandboxSettings4,RenderDocument',
      '--memory-pressure-off',
      '--window-size=800,600',
    ],
  })
  browser = result.browser
  page = await browser.newPage()
  browser.on('disconnected', () => {
    log('Browser disconnected, will restart on next request')
    browser = null
    page = null
    cfReady = false
  })
  log('Browser launched (headless=new).')
}

async function solveCF() {
  if (cfSolving) {
    while (cfSolving) await new Promise(r => setTimeout(r, 500))
    return cfReady
  }
  cfSolving = true
  try {
    if (!page) throw new Error('Browser not initialized')
    log('Solving CF Turnstile on streaming-community.moi/...')
    await page.goto(`${SC_BASE}/`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS })
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 2000))
      try {
        const title = await page.title()
        if (title && !title.includes('Just a moment') && !title.includes('Ci siamo quasi') && !title.includes('Verifica')) {
          cfReady = true
          lastSolveAt = Date.now()
          log(`CF solved after ${i * 2}s, title="${title}"`)
          return true
        }
      } catch {}
    }
    log('CF solve FAILED (timeout)')
    cfReady = false
    return false
  } catch (e) {
    log('CF solve error:', e.message)
    cfReady = false
    return false
  } finally {
    cfSolving = false
  }
}

async function ensureBrowser() {
  if (browser && page) {
    try {
      await page.title()
      return
    } catch {
      log('Browser/page lost, re-launching...')
      browser = null
      page = null
      cfReady = false
    }
  }
  await launchBrowser()
}

async function ensureCF() {
  await ensureBrowser()
  if (cfReady && Date.now() - lastSolveAt < 25 * 60 * 1000) {
    try {
      const r = await page.evaluate(async (u) => {
        const r = await fetch(u, { headers: { Accept: 'application/json' } })
        return { status: r.status }
      }, `${SC_BASE}/api/v1/web/home-genre?genre=Azione`)
      if (r.status === 200) return
      log(`Health check failed (${r.status}), re-solving CF`)
      cfReady = false
    } catch (e) {
      log(`Health check error: ${e.message}, re-solving CF`)
      cfReady = false
    }
  }
  if (!cfReady) {
    const ok = await solveCF()
    if (!ok) throw new Error('CF bypass failed')
  }
}

async function fetchViaSC(url) {
  await ensureCF()
  const result = await page.evaluate(async (u) => {
    try {
      const r = await fetch(u, { headers: { Accept: 'application/json' } })
      const text = await r.text()
      return { status: r.status, body: text }
    } catch (e) {
      return { status: 0, body: e.message }
    }
  }, url)
  if (result.status === 403) {
    log(`Got 403 on ${url.slice(0, 80)}, re-solving CF and retrying`)
    cfReady = false
    await ensureCF()
    return await page.evaluate(async (u) => {
      try {
        const r = await fetch(u, { headers: { Accept: 'application/json' } })
        const text = await r.text()
        return { status: r.status, body: text }
      } catch (e) {
        return { status: 0, body: e.message }
      }
    }, url)
  }
  return result
}

async function navigateSC(url) {
  await ensureCF()
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS })
  if (!resp || resp.status() === 403) {
    log(`Nav to ${url.slice(0, 80)} returned ${resp?.status()}, re-solving CF`)
    cfReady = false
    await ensureCF()
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS })
  }
  await new Promise(r => setTimeout(r, 3000))
  return await page.content()
}

function cacheGet(key) {
  const e = cache.get(key)
  if (!e) return null
  if (Date.now() - e.at > CACHE_TTL_MS) { cache.delete(key); return null }
  return e
}
function cacheSet(key, data) { cache.set(key, { at: Date.now(), data }) }

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
  })
  res.end(body)
}
function sendError(res, status, msg) { sendJSON(res, status, { error: msg }) }

const GENRES = ['Azione','Commedia','Drammatico','Crime','Horror','Fantascienza','Animazione']

async function handleHome(req, res) {
  const cached = cacheGet('home')
  if (cached) return sendJSON(res, 200, cached.data)
  const all = []
  const seen = new Set()
  for (const g of GENRES) {
    try {
      const r = await fetchViaSC(`${SC_BASE}/api/v1/web/home-genre?genre=${encodeURIComponent(g)}`)
      if (r.status === 200) {
        const data = JSON.parse(r.body)
        if (data.ok && Array.isArray(data.items)) {
          for (const t of data.items) {
            if (!seen.has(t.id)) { seen.add(t.id); all.push(t) }
          }
        }
      }
    } catch (e) { log(`genre ${g} err: ${e.message}`) }
  }
  cacheSet('home', all)
  sendJSON(res, 200, all)
}

async function handleGenre(req, res, name) {
  if (!name) return sendError(res, 400, 'missing name')
  const cached = cacheGet(`genre:${name}`)
  if (cached) return sendJSON(res, 200, cached.data)
  const r = await fetchViaSC(`${SC_BASE}/api/v1/web/home-genre?genre=${encodeURIComponent(name)}`)
  if (r.status !== 200) return sendError(res, 502, `SC returned ${r.status}`)
  const data = JSON.parse(r.body)
  cacheSet(`genre:${name}`, data.items || [])
  sendJSON(res, 200, data.items || [])
}

async function handleSearch(req, res, q) {
  if (!q) return sendError(res, 400, 'missing q')
  const cached = cacheGet(`search:${q}`)
  if (cached) return sendJSON(res, 200, cached.data)
  // SC search API endpoints
  for (const ep of ['/api/v1/web/search?q=', '/api/v1/web/quick-search?q=', '/api/v1/web/autocomplete?q=']) {
    try {
      const r = await fetchViaSC(`${SC_BASE}${ep}${encodeURIComponent(q)}`)
      if (r.status === 200) {
        const data = JSON.parse(r.body)
        if (data.ok && Array.isArray(data.items) && data.items.length > 0) {
          cacheSet(`search:${q}`, data.items)
          return sendJSON(res, 200, data.items)
        }
      }
    } catch {}
  }
  // Fallback: filter home items
  const homeCached = cacheGet('home')
  if (homeCached) {
    const qLower = q.toLowerCase()
    const filtered = homeCached.data.filter(t =>
      t.title?.toLowerCase().includes(qLower) || t.slug?.toLowerCase().includes(qLower))
    cacheSet(`search:${q}`, filtered)
    return sendJSON(res, 200, filtered)
  }
  sendJSON(res, 200, [])
}

async function handleTitle(req, res, id, slug) {
  if (!id || !slug) return sendError(res, 400, 'missing id or slug')
  const cached = cacheGet(`title:${id}`)
  if (cached) return sendJSON(res, 200, cached.data)
  let fullSlug = slug
  if (!fullSlug.endsWith('-streaming')) fullSlug = `${fullSlug}-streaming`
  const url = `${SC_BASE}/titles/${id}-${fullSlug}`
  const html = await navigateSC(url)
  if (!html) return sendError(res, 502, 'could not fetch title page')
  // Extract RSC payload
  const chunks = html.match(/self\.__next_f\.push\(\[1,\s*"(.*?)"\]\)<\/script>/g) || []
  let decoded = ''
  for (const chunk of chunks) {
    const m = chunk.match(/self\.__next_f\.push\(\[1,\s*"(.*?)"\]\)<\/script>/)
    if (m) {
      try {
        decoded += m[1].replace(/\\n/g,'\n').replace(/\\\\"/g,'"').replace(/\\"/g,'"')
          .replace(/\\u([0-9a-fA-F]{4})/g, (_,h)=>String.fromCharCode(parseInt(h,16)))
      } catch { decoded += m[1] }
    }
  }
  // Seasons + episodes
  let episodes = []
  let seasonsCount = 0
  const startIdx = decoded.indexOf('"seasons":[')
  if (startIdx > -1) {
    let depth = 0, i = startIdx + '"seasons":'.length - 1, end = -1
    for (; i < decoded.length; i++) {
      if (decoded[i] === '[') depth++
      else if (decoded[i] === ']') { depth--; if (depth === 0) { end = i; break } }
    }
    if (end > -1) {
      try {
        const seasons = JSON.parse(decoded.slice(startIdx + '"seasons":'.length - 1, end + 1))
        seasonsCount = seasons.length
        if (seasons[0]?.episodes) {
          episodes = seasons[0].episodes.map(e => ({
            id: e.id || 0, number: e.number || 0,
            name: e.title || `Episodio ${e.number}`,
            plot: e.plot || '', duration: e.duration || 0, scwsId: e.id || 0,
            still: e.still || '',
          }))
        }
      } catch (e) { log(`seasons parse err: ${e.message}`) }
    }
  }
  const plotMatch = decoded.match(/"plot":"((?:[^"\\]|\\.)*)"/)
  const plot = plotMatch ? plotMatch[1].replace(/\\n/g,'\n').replace(/\\"/g,'"') : ''
  const imdbMatch = decoded.match(/"imdbId":"(tt\d+)"/)
  const imdbId = imdbMatch?.[1] || ''
  const kindMatch = decoded.match(/"kind":"(movie|series)"/)
  const kind = kindMatch?.[1] || 'movie'
  const yearMatch = decoded.match(/"year":(\d{4})/)
  const year = yearMatch?.[1] || ''
  const ratingMatch = decoded.match(/"rating":"([\d.]+)"/)
  const rating = ratingMatch?.[1] || ''
  const genresMatch = decoded.match(/"genres":\[([^\]]+)\]/)
  let genres = []
  if (genresMatch) { try { genres = JSON.parse(`[${genresMatch[1]}]`) } catch {} }
  const titleTagMatch = html.match(/<title>([^<]+)<\/title>/)
  let name = slug.replace(/-\d+$/,'').replace(/-/g,' ')
  if (titleTagMatch) {
    const t = titleTagMatch[1].split(/\s+-\s+/)[0].trim()
    if (t) name = t
  }
  const posterMatch = html.match(/(https:\/\/img\.streaming-community\.moi\/t\/p\/(?:w500|original)\/[^"&?]+)/)
  const posterUrl = posterMatch?.[1] || ''
  const result = {
    id: Number(id), slug, name, plot,
    type: kind === 'series' ? 'tv' : 'movie',
    status: '', score: rating, releaseDate: year, runtime: '',
    posterUrl, coverUrl: posterUrl, genres, episodes, seasonsCount, imdbId,
  }
  cacheSet(`title:${id}`, result)
  sendJSON(res, 200, result)
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${PORT}`)
  const p = u.pathname
  const q = u.searchParams
  try {
    if (p === '/health') return sendJSON(res, 200, { ok: true, browser: !!browser, cfReady, cacheSize: cache.size, port: PORT })
    if (p === '/api/sc/home') return await handleHome(req, res)
    if (p === '/api/sc/genre') return await handleGenre(req, res, q.get('name'))
    if (p === '/api/sc/title') return await handleTitle(req, res, q.get('id'), q.get('slug'))
    if (p === '/api/sc/search') return await handleSearch(req, res, q.get('q'))
    sendError(res, 404, `unknown: ${p}`)
  } catch (e) {
    log(`Handler error: ${e.message}`)
    sendError(res, 500, e.message)
  }
})

async function start() {
  log('SC CF Browser Server starting on port', PORT)
  // Start listening IMMEDIATELY so Render's health check passes
  // Chrome + CF solve happen lazily on the first request
  server.listen(PORT, '0.0.0.0', () => {
    log(`Listening on http://0.0.0.0:${PORT}`)
    log('Browser will be launched on first request (lazy init)')
  })
  // Launch browser in background (non-blocking) — if it fails, the server stays up
  // and /health still responds. /api/sc/* endpoints will try to launch on demand.
  launchBrowser().then(() => solveCF()).catch(e => {
    log(`Background browser launch failed: ${e.message}`)
    log('Server stays up — will retry on next request')
  })
  setInterval(async () => {
    if (!cfReady) return
    log('Periodic CF refresh...')
    cfReady = false
    await solveCF().catch(() => {})
  }, 25 * 60 * 1000)
  for (const sig of ['SIGINT','SIGTERM']) {
    process.on(sig, async () => {
      log(`Got ${sig}, shutting down...`)
      try { await browser?.close() } catch {}
      process.exit(0)
    })
  }
}

// Global error handlers — never crash the process
process.on('uncaughtException', (e) => {
  console.error('[UNCAUGHT]', e.message)
})
process.on('unhandledRejection', (e) => {
  console.error('[UNHANDLED]', e?.message || e)
})

start().catch(e => { console.error('Fatal:', e); /* don't exit — keep trying */ })
