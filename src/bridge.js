export const now = () => Math.round(performance.now() * 1000)
export const clock = 'web_performance'

export class Bridge {
  constructor(sessionID, onFailure) {
    this.sid = sessionID
    this.onFailure = onFailure
    this.sequence = 0
    this.pending = new Set()
    this.audit = []
    this.pairs = []
    this.counts = {sent: 0, rejected: 0, unknown: 0, suppressed: 0, failed: 0}
  }

  async pair({token, driver = 'mock', port = 18761, record}, check) {
    this.driver = driver
    this.socket = new WebSocket('ws://127.0.0.1:' + Number(port) + '/v1')
    this.socket.onclose = event => {
      if (!this.report) this.fail(event.reason || 'disconnected')
    }
    this.socket.onmessage = event => this.receive(JSON.parse(event.data))
    await this.wait('connected')
    const hello = {token, driver, clock_id: clock, sdk: 'psyweb', sdk_version: '0.1.0', check}
    if (!token) {
      hello.desktop = true
      if (record) {
        if (document.hidden) throw new Error('window_missing')
        this.title = document.title
        hello.window = 'PsyWeb-' + crypto.randomUUID()
        document.title = hello.window + ' ' + this.title
      }
    }
    return this.wait('hello.ok', 'hello', hello, hello.desktop ? 80000 : 30000)
  }

  restoreWindow() {
    if (this.title === undefined) return
    document.removeEventListener('visibilitychange', this.onVisibility)
    document.title = this.title
    this.title = undefined
  }

  async check(settings, signal) {
    const cancel = () => this.fail('cancelled')
    signal?.throwIfAborted()
    signal?.addEventListener('abort', cancel)
    try {
      return await this.pair(settings, {driver: settings.driver, record: settings.record})
    } finally {
      signal?.removeEventListener('abort', cancel)
      this.restoreWindow()
      if (this.socket) {
        this.socket.onclose = null
        this.socket.close()
      }
    }
  }

  async open(settings, catalog) {
    const {driver = 'mock', record = false} = settings
    try {
      await this.pair(settings)
      if (this.title !== undefined) {
        this.onVisibility = () => { if (document.hidden) this.fail('window_hidden') }
        document.addEventListener('visibilitychange', this.onVisibility)
        if (document.hidden) throw new Error('window_hidden')
      }
      await this.wait('session.ready', 'session.open', {driver, record, catalog}, 45000)
    } catch (error) {
      this.fail(error.message)
      throw error
    }
    this.ping()
    this.timer = setInterval(() => {
      if (this.pinging) this.fail('ping_timeout')
      else this.ping()
    }, 5000)
  }

  wait(expected, type, body, timeout = 30000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail('timeout'), timeout)
      this.waiter = {expected, resolve, reject, timer}
      if (type) this.send(type, body)
      else this.socket.onopen = () => this.resolve('connected')
    })
  }

  resolve(type, body) {
    if (type !== this.waiter?.expected) return
    clearTimeout(this.waiter.timer)
    this.waiter.resolve(body)
    this.waiter = null
  }

  send(type, body) {
    const packet = {v: '0.1', session_id: this.sid, request_id: 'r' + ++this.sequence, type, body}
    if (this.socket.readyState !== WebSocket.OPEN) {
      this.fail('disconnected')
      return null
    }
    this.socket.send(JSON.stringify(packet))
    return packet
  }

  ping() {
    this.pinging = true
    this.send('clock.ping', {t0_usec: now()})
  }

  marker(row, code) {
    if (this.driver === 'none') return
    const body = {code, clock_id: clock, event_id: row.event_id, event_tag: row.event_tag,
      source_usec: row.timestamp_usec, requested_usec: now()}
    if (this.pending.size >= 256) {
      this.counts.rejected++
      this.audit.push({type: 'local.rejected', body, reason: 'queue_full'})
      return
    }
    const request = this.send('marker.request', body)
    if (request) {
      this.pending.add(request.request_id)
      this.counts.sent++
      this.audit.push(request)
    }
  }

  receive(packet) {
    const {type, request_id, body} = packet
    if (type === 'error') return this.fail(body.reason)
    if (type === 'clock.pong') {
      this.pinging = false
      this.pairs.push({...body, session_id: this.sid, t3_usec: now(), source_clock: clock})
    }
    if (type.startsWith('marker.')) {
      this.audit.push(packet)
      if (type !== 'marker.accepted') this.pending.delete(request_id)
      if (type === 'marker.rejected') this.counts.rejected++
      if (['failed', 'cancelled'].includes(body.status)) this.counts.failed++
    }
    if (type === 'session.closed') {
      this.restoreWindow()
      this.report = body
      this.socket.close()
      if (body.status !== 'closed') return this.fail(body.reason || 'interrupted')
    }
    this.resolve(type, body)
  }

  fail(reason) {
    if (this.error) return
    this.restoreWindow()
    this.error = reason
    clearInterval(this.timer)
    this.socket?.close()
    if (this.waiter) {
      clearTimeout(this.waiter.timer)
      this.waiter.reject(new Error(reason))
      this.waiter = null
    }
    this.onFailure(reason)
  }

  async close() {
    clearInterval(this.timer)
    this.ping()
    if (this.error) throw new Error(this.error)
    await this.wait('session.closed', 'session.close', {counts: this.counts})
    if (this.pending.size || this.counts.failed || this.counts.rejected || this.counts.suppressed) {
      this.fail('markers_incomplete')
      throw new Error(this.error)
    }
  }

  summary() {
    return {driver: this.driver, status: this.error ? 'interrupted' : 'closed',
      reason: this.error || '', counts: {...this.counts, unknown: this.pending.size},
      pending: [...this.pending]}
  }
}
