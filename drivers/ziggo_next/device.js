'use strict';
const Homey = require('homey');
const { text, userError } = require('../../lib/ui');
const Ziggo = require('../../lib/ziggo');
const PowerController = require('../../lib/power-controller');
const { AuthClient, SessionManager, AuthError, asAuthError, emit } = require('../../lib/auth');

class ZiggoNextDevice extends Homey.Device {
  async onInit() {
    this.log('Ziggo Next Mini gestart.');
    this.statusClient = null;
    this.statusReconnectTimer = null;
    this.actualPowerState = null;
    this.sessionRefreshPromise = null;
    this.sessionDiagSeq = 0;
    this.monitorEpoch = 0;
    this.connectionSequence = 0;
    this.statusWriteQueue = Promise.resolve();
    this.journalQueue = Promise.resolve();
    this.warningQueue = Promise.resolve();
    this.deleted = false;
    this.authRetryAt = 0;
    this.authRetryAttempt = 0;
    this.authRetryTimer = null;
    this.authUnavailable = false;
    this.authConnectionReady = false;
    this.authAvailabilityQueue = Promise.resolve();
    this.authRecoveryEpoch = 0;
    this.authRepairEpoch = 0;
    this.power = new PowerController({
      prepare: async signal => {
        const config = await Ziggo.getConfig();
        const { session, mqttToken, cookies, refreshed } = await this.ensureSessionLocked(config);
        if (refreshed) await this.persistSession(session, cookies);
        if (signal.aborted) throw new Error('Power-voorbereiding geannuleerd.');
        return options => Ziggo.sendKey(config, session, this.getData().id, mqttToken, 'Power', options);
      },
      journal: record => {
        const write = this.journalQueue.then(() => this.setStoreValue('pendingPower', record));
        this.journalQueue = write.catch(() => {});
        return write;
      },
      log: (event, fields) => this.powerDiagnostic(event, fields),
    });
    this.power.restore(this.getStoreValue('pendingPower'));

    for (const capability of ['onoff', 'ziggo_power', 'ziggo_channel_up', 'ziggo_channel_down', 'ziggo_digit_1', 'ziggo_digit_2', 'ziggo_digit_3', 'ziggo_digit_4', 'ziggo_digit_5', 'ziggo_digit_6', 'ziggo_digit_7', 'ziggo_digit_8', 'ziggo_digit_9', 'ziggo_digit_0', 'ziggo_ok', 'ziggo_back', 'ziggo_nav_up', 'ziggo_nav_down', 'ziggo_nav_left', 'ziggo_nav_right']) {
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability);
        this.log(`Capability toegevoegd: ${capability}`);
      }
    }

    // Native Homey power state. This is state-aware: never blindly toggle when
    // Ziggo already reports the requested state.
    this.registerCapabilityListener('onoff', async value => {
      await this.runPowerRequest(() => this.power.request(value));
    });

    // Keep the proven raw Power button for now as a fallback/manual toggle.
    this.registerCapabilityListener('ziggo_power', async () => {
      await this.sendKey('Power');
    });
    this.registerCapabilityListener('ziggo_channel_up', async () => {
      await this.runKeyRequest('ChannelUp');
    });
    this.registerCapabilityListener('ziggo_channel_down', async () => {
      await this.runKeyRequest('ChannelDown');
    });

    // Numeric keys use the confirmed EOS KeyEvents "0" through "9".
    for (let digit = 0; digit <= 9; digit++) {
      this.registerCapabilityListener(`ziggo_digit_${digit}`, async () => {
        await this.runKeyRequest(String(digit));
      });
    }
    this.registerCapabilityListener('ziggo_ok', async () => {
      await this.runKeyRequest('Enter');
    });
    this.registerCapabilityListener('ziggo_back', async () => {
      await this.runKeyRequest('Escape');
    });
    this.registerCapabilityListener('ziggo_nav_up', async () => {
      await this.runKeyRequest('ArrowUp');
    });
    this.registerCapabilityListener('ziggo_nav_down', async () => {
      await this.runKeyRequest('ArrowDown');
    });
    this.registerCapabilityListener('ziggo_nav_left', async () => {
      await this.runKeyRequest('ArrowLeft');
    });
    this.registerCapabilityListener('ziggo_nav_right', async () => {
      await this.runKeyRequest('ArrowRight');
    });

    // Keep Homey's native on/off state synchronized with Ziggo's realtime status.
    this.startStatusMonitor().catch(() => { this.mqttEvent('monitor.failed'); this.diag('STATUS start.failed'); this.scheduleStatusRestart(); });

    // Runs on Homey itself, so laptop standby does not interrupt the lifecycle test.
    this.sessionWatchdogTimer = setInterval(() => {
      this.runSessionWatchdog().catch(err => this.diag(`WATCHDOG failed: ${err.message}`));
    }, 10 * 60 * 1000);
  }

  mqttEvent(event) {
    try {
      this.homey.app.recordMqttEvent(this, event, {
        monitor: this.monitorEpoch || 0,
        generation: this.connectionSequence || 0,
        attempt: this.mqttReconnectAttempt || 0,
      });
    } catch (_) {} // Diagnostic failures must not change device behavior.
  }

  async runPowerRequest(request) {
    // Invoke synchronously: reservation, ordering and cancellation remain owned
    // by the controller. Translate only the error returned to Homey's UI/Flow.
    try { return await request(); }
    catch (error) { throw userError(this.homey, error); }
  }

  async runKeyRequest(key) {
    // Localize only the result returned by a device control. The raw sendKey
    // route and its callers in the channel Flow retain their existing behavior.
    try { return await this.sendKey(key); }
    catch (error) { throw userError(this.homey, error); }
  }

  getStoredSession() {
    return this.getAuth().snapshot();
  }

  async persistSession(session, cookies = '') {
    return this.repairSession(async () => ({ session, cookies }));
  }

  repairSession(authenticate) {
    if (this.authRepairPromise) return Promise.reject(new AuthError('repair_busy', 'repair'));
    this.authRepairEpoch = (this.authRepairEpoch || 0) + 1;
    const previous = this.sessionRefreshPromise;
    const work = (async () => {
      if (previous) await previous.catch(() => {});
      await this.getAuth().repair(authenticate);
      this.resetAuthRetry();
    })().finally(() => { if (this.authRepairPromise === work) this.authRepairPromise = null; });
    this.authRepairPromise = work;
    return work;
  }

  // ---- Manual recovery (settings page, "Advanced recovery") -------------------
  // Asks the broker once to remove a key press that v0.0.34 or earlier had it
  // retain. Only ever started by the user. Reads the Power controller, never
  // changes it, and never sends a Power command.

  // Why recovery cannot run now, or null. Off must be proven by a live status on
  // the current connection: the controller keeps retained, duplicate and old
  // messages out of `observed` and clears it when the connection is lost. The
  // Homey onoff value and actualPowerState are deliberately not used.
  recoveryRefusal() {
    const { power, statusClient } = this;
    if (this.deleted) return 'stopped';
    if (!statusClient || statusClient.connected !== true || !this.authConnectionReady
      || !power || power.closed || !power.connected) return 'not_connected';
    if (!power.fresh() || typeof power.observed?.value !== 'boolean') return 'status_unknown';
    if (power.tx || power.desired !== null) return 'power_busy';
    if (power.observed.value !== false) return 'box_on';
    return null;
  }

  // Persistent one-off lock, same key and meaning as in v0.0.38. 'pending' is
  // written BEFORE anything is sent, so a 'pending' that survives a crash means
  // "possibly sent". Every stored value other than null blocks; nothing expires.
  getRecoveryStatus() {
    if (this.recoveryPromise) return { state: 'running' };
    let record;
    try { record = this.getStoreValue('retainedCleanup'); } catch (_) { return { state: 'blocked', reason: 'state_unavailable' }; }
    if (record !== null && record !== undefined) {
      const at = typeof record.at === 'string' ? record.at : null;
      if (record.state === 'confirmed') return { state: 'confirmed', at };
      if (record.state === 'uncertain') return { state: 'uncertain', at };
      if (record.state === 'pending') return { state: 'uncertain', at, reason: 'interrupted' };
      return { state: 'blocked', reason: 'state_unrecognised' };
    }
    const reason = this.recoveryRefusal();
    return reason ? { state: 'not_ready', reason } : { state: 'available' };
  }

  // Publishes at most one zero-byte retained message on this device's command
  // topic over the existing status connection. Never retried, never repeated.
  async runRecovery({ confirmed } = {}) {
    const refuse = reason => ({ outcome: 'not_executed', reason });
    if (confirmed !== true) return refuse('not_confirmed');
    if (this.recoveryPromise) return refuse('busy');
    // First check: stored lock, connection, Power transaction and live off status.
    const status = this.getRecoveryStatus();
    if (status.state === 'confirmed') return refuse('already_done');
    if (status.state === 'not_ready') return refuse(status.reason);
    if (status.state !== 'available') return refuse('blocked');
    const work = this.executeRecovery(refuse)
      .catch(() => ({ outcome: 'uncertain', reason: 'error' }))
      .finally(() => { this.recoveryPromise = null; });
    this.recoveryPromise = work;
    return work;
  }

  async executeRecovery(refuse) {
    let householdId;
    try { householdId = this.getStoredSession()?.householdId; } catch (_) { householdId = null; }
    const deviceId = this.getData()?.id;
    if (typeof householdId !== 'string' || !householdId || typeof deviceId !== 'string' || !deviceId) return refuse('invalid_topic');
    // Loaded only when started manually, so normal startup is unchanged.
    const { clearRetainedCommand } = require('../../lib/retained-cleanup');
    // Journal first: without a stored 'pending' nothing is sent.
    try { await this.setStoreValue('retainedCleanup', { state: 'pending', at: new Date().toISOString() }); }
    catch (_) { return refuse('state_write_failed'); }
    this.diag('RECOVERY begin');
    // Second check, immediately before publishing: no await in between.
    const refusal = this.recoveryRefusal();
    const result = refusal ? refuse(refusal)
      : await clearRetainedCommand(this.statusClient, `${householdId}/${deviceId}`);
    this.diag(`RECOVERY result ${JSON.stringify({ outcome: result.outcome, reason: result.reason, withdrawn: result.withdrawn ?? null })}`);
    // Nothing was sent: release the lock. If that write fails, 'pending' stays and blocks.
    const record = result.outcome === 'not_executed' ? null
      : { state: result.outcome === 'confirmed' ? 'confirmed' : 'uncertain', at: new Date().toISOString(), reason: result.reason };
    try { await this.setStoreValue('retainedCleanup', record); }
    catch (_) { this.diag('RECOVERY state.write.failed'); }
    return result;
  }

  diag(message) {
    this.log(message);
    try { this.homey.app.recordDiag(message); } catch (_) {}
  }

  powerDiagnostic(event, fields) {
    this.diag(`POWER ${event} ${JSON.stringify(fields)}`);
    const unavailableStatus = ['connection.ready', 'connection.lost', 'status.initialCandidate',
      'initialization.waiting', 'initialization.cancelled', 'restore.uncertain', 'transition.failed'];
    if (unavailableStatus.includes(event) && typeof this.setWarning === 'function') {
      const key = event === 'connection.lost' ? 'status.disconnected'
        : event === 'restore.uncertain' ? 'status.uncertain'
        : event === 'transition.failed' ? 'status.commandFailed'
        : event === 'initialization.cancelled' ? (this.power?.connected ? 'status.expired' : 'status.disconnected')
        : event === 'initialization.waiting' ? 'status.pending' : 'status.waiting';
      const message = text(this.homey, key);
      this.warningQueue = this.warningQueue.then(() => {
        if (!this.deleted) return this.setWarning(message);
      }).catch(() => {});
    } else if ((event === 'transition.complete' || (event === 'status.accepted' && !this.power?.tx))
      && typeof this.unsetWarning === 'function') {
      this.warningQueue = this.warningQueue.then(() => {
        if (!this.deleted) return this.unsetWarning();
      }).catch(() => {});
    }
  }


  getAuth() {
    if (!this.auth) {
      const diagnostic = (event, fields) => this.authDiagnostic(event, fields);
      this.auth = new SessionManager({
        storage: { get: key => this.getStoreValue(key), set: (key, value) => this.setStoreValue(key, value) },
        client: new AuthClient({ diagnostic }), diagnostic,
      });
    }
    return this.auth;
  }

  authDiagnostic(event, fields = {}) {
    emit((name, safe) => this.diag(`AUTH ${name} ${JSON.stringify(safe)}`), event, fields);
  }

  resetAuthRetry() {
    this.authRetryAt = 0;
    this.authRetryAttempt = 0;
    if (this.authRetryTimer) clearTimeout(this.authRetryTimer);
    this.authRetryTimer = null;
  }

  async handleAuthFailure(error) {
    const safe = asAuthError(error);
    if (this.deleted) return new AuthError('stopped', 'session');
    this.authDiagnostic('auth.failure', safe);
    if (safe.requiresRepair) {
      this.authUnavailable = true;
      this.authConnectionReady = false;
      this.authRecoveryEpoch = (this.authRecoveryEpoch || 0) + 1;
      const write = (this.authAvailabilityQueue || Promise.resolve()).then(() => {
        if (!this.deleted) return this.setUnavailable(userError(this.homey, safe).message);
      }).catch(() => this.authDiagnostic('auth.availability.failed', { phase: 'unavailable' }));
      this.authAvailabilityQueue = write;
      await write;
    }
    if (!this.deleted && !this.authRetryTimer) {
      this.authRetryAttempt = (this.authRetryAttempt || 0) + 1;
      const base = safe.requiresRepair || safe.kind === 'refresh_uncertain' ? 600000
        : Math.min(600000, 30000 * 2 ** Math.min(this.authRetryAttempt - 1, 5));
      const delay = Math.min(600000, Math.round(base * (0.9 + Math.random() * 0.2)));
      this.authRetryAt = Date.now() + delay;
      this.authDiagnostic('auth.retry.scheduled', { phase: safe.phase, attempt: this.authRetryAttempt, delayMs: delay });
      this.authRetryTimer = setTimeout(() => {
        this.authRetryTimer = null;
        this.runSessionWatchdog().catch(() => {});
      }, delay);
    }
    return safe;
  }

  ensureSessionLocked(config) {
    if (this.deleted) return Promise.reject(new AuthError('stopped', 'session'));
    if (this.authRepairPromise) return this.authRepairPromise.then(() => this.ensureSessionLocked(config));
    if (this.sessionRefreshPromise) return this.sessionRefreshPromise;
    if ((this.authRetryAt || 0) > Date.now()) return Promise.reject(new AuthError('server', 'backoff'));
    const epoch = this.authRepairEpoch || 0;
    const flight = this.getAuth().ensure(config)
      .then(result => { if (epoch === (this.authRepairEpoch || 0)) this.resetAuthRetry(); return result; })
      .catch(async error => { throw epoch === (this.authRepairEpoch || 0) ? await this.handleAuthFailure(error) : asAuthError(error); })
      .finally(() => { if (this.sessionRefreshPromise === flight) this.sessionRefreshPromise = null; });
    this.sessionRefreshPromise = flight;
    return flight;
  }

  runSessionWatchdog() {
    if (this.deleted || (this.authRetryAt || 0) > Date.now()) return Promise.resolve();
    if (this.authRepairPromise) return this.authRepairPromise.then(() => this.runSessionWatchdog());
    if (this.watchdogPromise) return this.watchdogPromise;
    const epoch = this.authRepairEpoch || 0;
    const work = (async () => {
      try {
        const config = await Ziggo.getConfig({ diagnostic: (event, fields) => this.authDiagnostic(event, fields) });
        const authentication = await this.ensureSessionLocked(config);
        if (this.deleted || epoch !== (this.authRepairEpoch || 0)) return;
        if (this.authUnavailable) await this.startStatusMonitor(authentication);
        this.authDiagnostic('auth.watchdog.succeeded', { phase: 'watchdog' });
      } catch (error) {
        // ensureSessionLocked already schedules its failures. Config failures
        // reach this catch before that method is called.
        const safe = this.authRetryTimer || epoch !== (this.authRepairEpoch || 0) ? asAuthError(error) : await this.handleAuthFailure(error);
        throw safe;
      }
    })().finally(() => { if (this.watchdogPromise === work) this.watchdogPromise = null; });
    this.watchdogPromise = work;
    return work;
  }

  async restoreAuthAvailability() {
    const epoch = this.authRecoveryEpoch || 0;
    const write = (this.authAvailabilityQueue || Promise.resolve()).then(async () => {
      if (this.deleted || !this.authUnavailable || !this.authConnectionReady || epoch !== (this.authRecoveryEpoch || 0)) return;
      const auth = this.getAuth();
      if (auth.verifiedRevision === null || auth.verifiedRevision !== this.authConnectionRevision) return;
      await this.setAvailable();
      if (this.deleted || epoch !== (this.authRecoveryEpoch || 0)) return;
      this.authUnavailable = false;
      this.authDiagnostic('auth.availability.restored', { phase: 'status_subscription', revision: auth.verifiedRevision });
    });
    this.authAvailabilityQueue = write.catch(() => {});
    return write;
  }

  async startStatusMonitor(authentication = null) {
    if (this.deleted) return;
    if (!authentication && (this.authRetryAt || 0) > Date.now()) throw new AuthError('server', 'backoff');
    this.authConnectionReady = false;
    const epoch = ++this.monitorEpoch;
    this.mqttReconnectAttempt = (this.mqttReconnectAttempt || 0) + 1;
    this.mqttEvent('monitor.start');
    this.power.disconnect(this.connectionSequence);
    if (this.statusReconnectTimer) clearTimeout(this.statusReconnectTimer);
    this.statusReconnectTimer = null;
    if (this.statusClient) {
      try { this.statusClient.end(true); } catch (_) {}
      this.statusClient = null;
    }
    const config = authentication?.config || await Ziggo.getConfig({ diagnostic: (event, fields) => this.authDiagnostic(event, fields) });
    const { session, mqttToken, cookies, refreshed, authRevision } = authentication || await this.ensureSessionLocked(config);
    if (refreshed) {
      await this.persistSession(session, cookies);
      this.log('Statusmonitor: Ziggo-sessie vernieuwd en nieuwe tokens opgeslagen.');
    }
    if (this.deleted || epoch !== this.monitorEpoch) return;
    this.statusClient = Ziggo.monitorStatus(config, session, this.getData().id, mqttToken, {
      onConnect: () => {
        if (epoch !== this.monitorEpoch || this.deleted) return;
        ++this.connectionSequence;
        this.mqttEvent('connected');
        this.mqttEvent('subscribe');
        this.diag(`STATUS connected generation=${this.connectionSequence}`);
      },
      onSubscribed: () => {
        if (epoch === this.monitorEpoch && !this.deleted) {
          if (this.statusReconnectTimer) clearTimeout(this.statusReconnectTimer);
          this.statusReconnectTimer = null;
          this.mqttEvent('ready');
          if (this.mqttConnectionLost) this.mqttEvent('connection.restored');
          this.mqttConnectionLost = false;
          this.mqttReconnectAttempt = 0;
          this.power.connect(this.connectionSequence);
          this.authConnectionReady = true;
          this.authConnectionRevision = authRevision;
          this.restoreAuthAvailability().catch(() => this.authDiagnostic('auth.availability.failed', { phase: 'available' }));
        }
      },
      onStatus: (message, metadata) => {
        if (epoch !== this.monitorEpoch || this.deleted) return;
        const state = message?.state || '(geen state)';
        const sourceMatches = !message?.source || message.source === this.getData().id;
        if (!sourceMatches) return;

        if (state === 'ONLINE_RUNNING' || state === 'ONLINE_STANDBY') {
          const isOn = state === 'ONLINE_RUNNING';
          if (!this.power.observe(isOn, { ...metadata, generation: this.connectionSequence })) return;
          this.actualPowerState = isOn;
          this.statusWriteQueue = this.statusWriteQueue.then(async () => {
            if (this.deleted || epoch !== this.monitorEpoch) return;
            if (this.getCapabilityValue('onoff') !== isOn) await this.setCapabilityValue('onoff', isOn);
          }).catch(() => this.diag('STATUS capability.write.failed'));
        }
      },
      onReconnect: () => {
        if (epoch !== this.monitorEpoch || this.deleted) return;
        ++this.mqttReconnectAttempt;
        this.mqttEvent('reconnect');
        this.diag('STATUS reconnect');
      },
      onOffline: () => this.statusDisconnected(epoch, 'offline'),
      onError: () => this.statusDisconnected(epoch, 'error'),
      onClose: () => this.statusDisconnected(epoch, 'close'),
    });
  }

  statusDisconnected(epoch, type = 'close') {
    if (epoch !== this.monitorEpoch || this.deleted) return;
    this.mqttEvent(type);
    if (!this.mqttConnectionLost) this.mqttEvent('connection.lost');
    this.mqttConnectionLost = true;
    this.authConnectionReady = false;
    this.actualPowerState = null;
    // A socket can close before SUBACK, before the controller knows its generation.
    this.power.cancelInitialization('Statusverbinding verbroken tijdens initialisatie.');
    this.power.disconnect(this.connectionSequence);
    this.scheduleStatusRestart();
  }

  scheduleStatusRestart() {
    if (this.deleted || this.statusReconnectTimer) return;
    this.statusReconnectTimer = setTimeout(() => {
      this.statusReconnectTimer = null;
      this.startStatusMonitor().catch(() => { this.mqttEvent('monitor.failed'); this.diag('STATUS restart.failed'); this.scheduleStatusRestart(); });
    }, 10000);
  }

  async onDeleted() {
    this.deleted = true;
    if (this.authRetryTimer) clearTimeout(this.authRetryTimer);
    this.authRetryTimer = null;
    ++this.monitorEpoch;
    this.power?.close();
    if (this.statusReconnectTimer) clearTimeout(this.statusReconnectTimer);
    if (this.sessionWatchdogTimer) clearInterval(this.sessionWatchdogTimer);
    if (this.statusClient) {
      try { this.statusClient.end(true); } catch (_) {}
      this.statusClient = null;
    }
  }

  async onUninit() {
    await this.onDeleted();
  }


  async goToChannel(channel) {
    if (!Number.isInteger(channel) || channel < 1 || channel > 9999) {
      throw new Error('Zendernummer moet een geheel getal tussen 1 en 9999 zijn.');
    }
    const digits = String(channel).split('');
    this.log(`Flow: ga naar zender ${channel}.`);
    for (let i = 0; i < digits.length; i++) {
      await this.sendKey(digits[i]);
      if (i < digits.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 350));
      }
    }
  }

  async sendKey(w3cKey) {
    if (w3cKey === 'Power') return this.runPowerRequest(() => this.power.toggle());
    const config = await Ziggo.getConfig();
    const { session, mqttToken, cookies, refreshed } = await this.ensureSessionLocked(config);
    if (refreshed) {
      await this.persistSession(session, cookies);
      this.log('Ziggo-sessie vernieuwd en nieuwe tokens opgeslagen.');
    }
    await Ziggo.sendKey(config, session, this.getData().id, mqttToken, w3cKey);
    this.log(`${w3cKey} verzonden.`);
  }
}
module.exports = ZiggoNextDevice;
