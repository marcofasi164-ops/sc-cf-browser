/**
 * SC Cache Script — fetcha il catalogo StreamingCommunity via puppeteer-real-browser
 * e salva i dati come JSON nel repo. Eseguito da GitHub Actions ogni 30 min.
 *
 * Output:
 *   cache/home.json              → tutti i titoli (basic info)
 *   cache/titles/<id>.json       → dettaglio per ogni titolo (episodi, seasons, imdbId)
 *   cache/genres/<name>.json     → titoli per genere
 */

import { connect } from 'puppeteer-real-browser'
import { writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const SC_BASE = 'https://streaming-community.ws'
const CACHE_DIR = 'cache'
const TITLES_DIR = join(CACHE_DIR, 'titles')
const GENRES_DIR = join(CACHE_DIR, 'genres')

const GENRES = [
  'Animazione', 'Avventura', 'Azione', 'Commedia', 'Crime',
  'Documentario', 'Drammatico', 'Famiglia', 'Fantascienza', 'Fantasy',
  'Guerra', 'Horror', 'Mistero', 'Musica', 'Reality', 'Romance',
  'Sci-Fi', 'Storia', 'Thriller', 'Western'
]

let browser = null
let page = null

function log(...args) {
  const ts = new Date().toISOString().slice(11, 19)
  console.log(`[${ts}]`, ...args)
}

async function launchBrowser() {
  log('Launching puppeteer-real-browser...')
  const chromePath = process.env.CHROME_PATH || '/usr/bin/google-chrome-stable'
  const result = await connect({
    headless: false,
    turnstile: true,
    connectOption: { defaultViewport: null },
    disableXvfb: false,
    customConfig: { chromePath },
    args: [
      '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
      '--disable-extensions', '--mute-audio', '--no-first-run',
      '--disable-notifications', '--disable-background-networking',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--disable-ipc-flooding-protection',
      '--disable-component-update', '--disable-sync', '--disable-default-apps',
      '--disable-translate', '--memory-pressure-off',
      '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication,PrivacySandboxSettings4,RenderDocument',
      '--window-size=800,600',
    ],
  })
  browser = result.browser
  page = await browser.newPage()
  log('Browser launched.')
}

async function solveCF() {
  log('Solving CF Turnstile...')
  await page.goto(`${SC_BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 2000))
    const title = await page.title().catch(() => '')
    if (title && !title.includes('Just a moment') && !title.includes('Ci siamo quasi') && !title.includes('Verifica')) {
      log(`CF solved after ${i * 2}s, title="${title}"`)
      return true
    }
  }
  log('CF solve FAILED')
  return false
}

async function fetchViaSC(url) {
  // Log current page URL for debugging
  const currentUrl = page.url()
  const result = await page.evaluate(async (u) => {
    try {
      const r = await fetch(u, { headers: { Accept: 'application/json' } })
      const text = await r.text()
      return { status: r.status, body: text }
    } catch (e) {
      return { status: 0, body: e.message }
    }
  }, url)
  // Debug log
  log(`  fetch ${url.slice(-60)} → status=${result.status} bodyLen=${result.body.length} (page: ${currentUrl.slice(0, 50)})`)
  if (result.status === 403) {
    log('Got 403, re-solving CF...')
    await solveCF()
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
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await new Promise(r => setTimeout(r, 3000))
  return await page.content()
}

/** Fetch all titles from all genres */
async function fetchAllTitles() {
  const all = []
  const seen = new Set()
  const byGenre = {}

  for (const g of GENRES) {
    try {
      log(`Fetching genre: ${g}...`)
      const r = await fetchViaSC(`${SC_BASE}/api/v1/web/home-genre?genre=${encodeURIComponent(g)}`)
      if (r.status === 200) {
        const data = JSON.parse(r.body)
        if (data.ok && Array.isArray(data.items)) {
          byGenre[g] = data.items
          for (const t of data.items) {
            if (!seen.has(t.id)) {
              seen.add(t.id)
              all.push(t)
            }
          }
        }
      }
    } catch (e) {
      log(`Genre ${g} err: ${e.message}`)
    }
  }

  return { all, byGenre }
}

/** Fetch title detail (episodes, seasons, imdbId, plot, etc.) */
async function fetchTitleDetail(id, slug) {
  let fullSlug = slug
  if (!fullSlug.endsWith('-streaming')) fullSlug = `${fullSlug}-streaming`
  const url = `${SC_BASE}/titles/${id}-${fullSlug}`
  let html
  try {
    html = await navigateSC(url)
  } catch (e) {
    log(`Title ${id} nav err: ${e.message}`)
    return null
  }
  if (!html) return null

  // Extract RSC payload
  const chunks = html.match(/self\.__next_f\.push\(\[1,\s*"(.*?)"\]\)<\/script>/g) || []
  let decoded = ''
  for (const chunk of chunks) {
    const m = chunk.match(/self\.__next_f\.push\(\[1,\s*"(.*?)"\]\)<\/script>/)
    if (m) {
      try {
        decoded += m[1].replace(/\\n/g, '\n').replace(/\\\\"/g, '"').replace(/\\"/g, '"')
          .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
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
  const plot = plotMatch ? plotMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"') : ''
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
  let name = slug.replace(/-\d+$/, '').replace(/-/g, ' ')
  if (titleTagMatch) {
    const t = titleTagMatch[1].split(/\s+-\s+/)[0].trim()
    if (t) name = t
  }
  const posterMatch = html.match(/(https:\/\/img\.streaming-community\.moi\/t\/p\/(?:w500|original)\/[^"&?]+)/)
  const posterUrl = posterMatch?.[1] || ''

  return {
    id: Number(id), slug, name, plot,
    type: kind === 'series' ? 'tv' : 'movie',
    status: '', score: rating, releaseDate: year, runtime: '',
    posterUrl, coverUrl: posterUrl, genres, episodes, seasonsCount, imdbId,
  }
}

/** Convert SC API item → SCTitle shape */
function mapItem(t) {
  const posterUrl = t.posterUrl || t.tileUrl || ''
  return {
    id: t.id,
    slug: t.slug,
    name: t.title,
    type: t.kind === 'series' ? 'tv' : 'movie',
    score: t.rating || '',
    posterUrl,
    coverUrl: posterUrl,
    seasonsCount: 0,
    plot: t.plot || '',
    year: t.year ? String(t.year) : '',
    imdbId: t.imdbId || '',
    genres: t.genres || [],
  }
}

async function main() {
  // Create cache directories
  for (const dir of [CACHE_DIR, TITLES_DIR, GENRES_DIR]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }

  await launchBrowser()
  if (!await solveCF()) {
    log('FATAL: CF bypass failed')
    await browser?.close()
    process.exit(1)
  }

  // Fetch all titles
  log('Fetching all titles...')
  const { all, byGenre } = await fetchAllTitles()
  log(`Total titles: ${all.length}`)

  // Save home.json IMMEDIATELY (before fetching details)
  const homeMapped = all.map(mapItem)
  writeFileSync(join(CACHE_DIR, 'home.json'), JSON.stringify(homeMapped, null, 2))
  log(`Saved cache/home.json (${homeMapped.length} titles)`)

  // Save by genre
  for (const [genre, items] of Object.entries(byGenre)) {
    const mapped = items.map(mapItem)
    writeFileSync(join(GENRES_DIR, `${genre.toLowerCase()}.json`), JSON.stringify(mapped, null, 2))
  }
  log(`Saved ${Object.keys(byGenre).length} genre files`)

  // Fetch details for TOP 40 titles only (by rating, to keep runtime under 5 min)
  // Full 210 titles would take ~17 min — too slow for a 30-min cron window.
  // The rest fall back to FPT detail at runtime.
  const sorted = [...all].sort((a, b) => {
    const ra = parseFloat(a.rating) || 0
    const rb = parseFloat(b.rating) || 0
    return rb - ra
  })
  const topTitles = sorted.slice(0, 40)
  log(`Fetching details for top ${topTitles.length} titles (by rating)...`)
  let count = 0
  for (const t of topTitles) {
    try {
      const detail = await fetchTitleDetail(t.id, t.slug)
      if (detail) {
        writeFileSync(join(TITLES_DIR, `${t.id}.json`), JSON.stringify(detail, null, 2))
        count++
        if (count % 10 === 0) log(`  ${count}/${topTitles.length} details fetched`)
      }
    } catch (e) {
      log(`Title ${t.id} err: ${e.message}`)
    }
  }
  log(`Saved ${count} title detail files`)

  // Save metadata
  const meta = {
    updatedAt: new Date().toISOString(),
    totalTitles: all.length,
    totalDetails: count,
    genres: Object.keys(byGenre),
  }
  writeFileSync(join(CACHE_DIR, 'meta.json'), JSON.stringify(meta, null, 2))
  log(`Saved cache/meta.json`)

  await browser?.close()
  log('Done!')
  process.exit(0)
}

main().catch(e => {
  console.error('Fatal:', e)
  process.exit(1)
})
