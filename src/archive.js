// Each transaction commits a session summary and its new rows together.
// Only research data is stored. Study options, access keys and connections stay in memory.
let connection
async function transaction(mode, work) {
  connection ??= new Promise((resolve, reject) => {
    const open = indexedDB.open('psyweb-study', 1)
    open.onupgradeneeded = () => {
      open.result.createObjectStore('sessions', {keyPath: 'id'}).createIndex('game', 'game')
      open.result.createObjectStore('chunks')
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => resolve(open.result)
  })
  const db = await connection
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'chunks'], mode)
    tx.onabort = () => reject(tx.error)
    try {
      const request = work(tx.objectStore('sessions'), tx.objectStore('chunks'))
      tx.oncomplete = () => resolve(request?.result)
    } catch (error) {
      tx.abort()
      reject(error)
    }
  })
}

const range = id => IDBKeyRange.bound([id, 0], [id, Infinity])
export async function listRuns(game) {
  const saved = await transaction('readonly', sessions => sessions.index('game').getAll(game))
  if (!navigator.locks) return saved
  const {held} = await navigator.locks.query()
  return saved.filter(run => !held.some(lock => lock.name === 'psyweb:' + run.id))
}
export const readRun = id => transaction('readonly', (_, chunks) => chunks.getAll(range(id)))
export function removeRun(id) {
  const remove = () => transaction('readwrite', (sessions, chunks) => {
    sessions.delete(id)
    chunks.delete(range(id))
  })
  if (!navigator.locks) return remove()
  return navigator.locks.request('psyweb:' + id, {ifAvailable: true}, lock => {
    if (!lock) throw Error('Recording in another tab. Stop it before removing this run.')
    return remove()
  })
}

export function journal(session) {
  let index = 0, offset = 0, markers = 0, clocks = 0
  let release
  const closed = new Promise(resolve => { release = resolve })
  const ownership = navigator.locks?.request('psyweb:' + session.id, () => closed)
  ownership?.catch(() => session.warn('Browser lock unavailable. Keep one tab open.'))
  const flush = () => {
    const {id, rows, manifest, bridge} = session
    if (session.storageError || (offset === rows.length && session.active)) return
    const chunk = {rows: rows.slice(offset)}
    if (bridge) {
      chunk.audit = bridge.audit.slice(markers)
      chunk.pairs = bridge.pairs.slice(clocks)
      markers = bridge.audit.length
      clocks = bridge.pairs.length
    }
    offset = rows.length
    const key = [id, index++]
    return transaction('readwrite', (sessions, chunks) => {
      if (session.storageError) return
      // A cleared site or a second tab must never recreate only the tail of a run.
      if (key[1]) {
        const first = chunks.getKey([id, 0])
        first.onsuccess = () => {
          if (!first.result) chunks.transaction.abort()
        }
      }
      sessions.put({id, game: manifest.game_name, manifest,
        catalog: session.config.marker_config, video: bridge?.report?.obs, device: !!bridge})
      chunks.put(chunk, key)
    }).catch(() => {
      session.storageError = true
      session.warn('Local save failed. Export before leaving.')
    })
  }
  const timer = setInterval(flush, 1000)
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', flush)
  return {
    append() { if (session.rows.length === 1 || session.rows.length - offset >= 120) flush() },
    async close() {
      clearInterval(timer)
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', flush)
      try { await flush() } finally { release() }
    }
  }
}
