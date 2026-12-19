'use strict';
const Homey = require('homey');
const Ziggo = require('../../lib/ziggo');
const { emit } = require('../../lib/auth');

class ZiggoNextDriver extends Homey.Driver {
  authDiagnostic(event, fields) {
    emit((name, safe) => this.homey.app.recordDiag(`AUTH ${name} ${JSON.stringify(safe)}`), event, fields);
  }

  async onInit() {
    // Version comes from the Homey manifest (app.json); test doubles may omit it.
    const version = this.homey?.manifest?.version || 'onbekend';
    this.log(`Ziggo Next-driver v${version} gestart.`);
  }

  async onPair(session) {
    let busy = false;
    const phases = new Set(['config', 'login', 'discovery', 'validation']);
    const progress = phase => {
      if (!phases.has(phase)) return;
      try { Promise.resolve(session.emit?.('pair_progress', { phase })).catch(() => {}); } catch (_) {}
    };
    const diagnostic = (event, phase, fields = {}) => {
      // Fixed labels/counts only. Never retain request data, IDs or raw errors.
      const safe = { phase };
      if (Number.isInteger(fields.count) && fields.count >= 0) safe.count = Math.min(fields.count, 1000);
      if (Number.isInteger(fields.status) && fields.status >= 100 && fields.status <= 599) safe.status = fields.status;
      try { this.homey.app.recordDiag('PAIR ' + event + ' ' + JSON.stringify(safe)); } catch (_) {}
    };
    session.setHandler('pair_ziggo', async data => {
      if (busy) throw new Error('PAIR_BUSY');
      busy = true;
      let phase = 'login';
      try {
        const username = typeof data?.username === 'string' ? data.username.trim() : '';
        const password = typeof data?.password === 'string' ? data.password : '';
        if (!username || !password) throw new Error('PAIR_REQUIRED');
        phase = 'config'; progress(phase);
        diagnostic('login.started', phase);
        const { session: ziggoSession, config, cookies } = await Ziggo.login(username, password, {
          diagnostic: (event, fields = {}) => {
            this.authDiagnostic(event, fields);
            if (event === 'auth.request' && ['config', 'login'].includes(fields.phase)) {
              phase = fields.phase; progress(phase);
            }
          },
        });
        diagnostic('login.succeeded', 'login');
        phase = 'discovery'; progress(phase); diagnostic('discovery.started', phase);
        const { devices, customer } = await Ziggo.getDevices(config, ziggoSession, cookies, {
          diagnostic: (event, fields) => this.authDiagnostic(event, fields),
        });
        if (!Array.isArray(devices)) throw new Error('PAIR_DISCOVERY_FAILED');
        diagnostic('discovery.completed', phase, { count: devices.length });
        phase = 'validation'; progress(phase);
        if (devices.length === 0) throw new Error('PAIR_NO_DEVICE');
        if (devices.length > 1) throw new Error('PAIR_MULTIPLE_DEVICES');
        const d = devices[0];
        if (typeof d?.deviceId !== 'string' || !d.deviceId.trim()) throw new Error('PAIR_INVALID_DEVICE');
        const name = [d.settings?.deviceName, d.settings?.name, d.name]
          .find(value => typeof value === 'string' && value.trim());
        diagnostic('device.validated', phase);
        // A validated payload is not proof of successful Homey device creation.
        return {
          name: name ? name.trim() : 'Ziggo Next Mini',
          data: { id: d.deviceId },
          store: {
            username: ziggoSession.username || username,
            householdId: ziggoSession.householdId,
            accessToken: ziggoSession.accessToken,
            refreshToken: ziggoSession.refreshToken,
            refreshTokenExpiry: ziggoSession.refreshTokenExpiry || null,
            hashedCustomerId: customer?.hashedCustomerId || null,
            cookieHeader: cookies || '',
          },
        };
      } catch (error) {
        const known = new Set(['PAIR_REQUIRED', 'PAIR_NO_DEVICE', 'PAIR_MULTIPLE_DEVICES',
          'PAIR_INVALID_DEVICE', 'PAIR_DISCOVERY_FAILED']);
        const code = known.has(error?.message) ? error.message
          : phase === 'discovery' ? 'PAIR_DISCOVERY_FAILED'
          : error?.phase === 'config' || phase === 'config' ? 'PAIR_CONFIG_FAILED'
          : error?.phase === 'login' && [401, 403].includes(error.status) ? 'PAIR_LOGIN_REJECTED'
          : 'PAIR_LOGIN_FAILED';
        diagnostic(code.slice(5).toLowerCase(), phase, { status: error?.status });
        // Only a fixed safe code crosses the UI bridge, not a raw service error.
        throw new Error(code);
      } finally { busy = false; }
    });
  }

  async onRepair(session, device) {
    this.log('Repair: sessie gestart; handler registreren...');

    session.setHandler('repair_ziggo', async data => {
      const username = String(data?.username || '').trim();
      const password = String(data?.password || '');

      if (!username || !password) {
        throw new Error('Vul je Ziggo-gebruikersnaam en wachtwoord in.');
      }

      this.log('Repair: opnieuw inloggen bij Ziggo...');

      await device.repairSession(async () => {
        const {
          session: ziggoSession,
          config,
          cookies
        } = await Ziggo.login(username, password, { diagnostic: (event, fields) => this.authDiagnostic(event, fields) });

        const { devices, customer } =
          await Ziggo.getDevices(config, ziggoSession, cookies, { diagnostic: (event, fields) => this.authDiagnostic(event, fields) });

        if (devices.length !== 1) {
          throw new Error(
            `Veiligheidsstop: verwacht precies 1 Mediabox, maar vond ${devices.length}.`
          );
        }

        const d = devices[0];

        if (!d?.deviceId) {
          throw new Error('Geen bruikbare device-ID gevonden.');
        }

        // Extra veiligheidscontrole:
        // Repair mag niet per ongeluk een andere Mediabox aan dit
        // bestaande Homey-apparaat koppelen.
        if (d.deviceId !== device.getData().id) {
          throw new Error(
            'De gevonden Mediabox komt niet overeen met het bestaande Homey-apparaat.'
          );
        }

        return { session: {
          username: ziggoSession.username || username,
          householdId: ziggoSession.householdId,
          accessToken: ziggoSession.accessToken,
          refreshToken: ziggoSession.refreshToken,
          refreshTokenExpiry: ziggoSession.refreshTokenExpiry || null,
          hashedCustomerId: customer?.hashedCustomerId || null
        }, cookies };
      });

      this.homey.app.recordDiag('REPAIR succesvol');
      
      // Oude MQTT-verbinding gebruikt mogelijk nog de oude sessie.
      // Bouw hem daarom opnieuw op met de zojuist opgeslagen sessie.
      await device.startStatusMonitor();
      // Availability is restored by the authenticated subscription callback,
      // after SUBACK; creating a client alone does not prove connectivity.

      this.log('Repair: Ziggo-verbinding succesvol hersteld.');

      return true;
    });
  }
}

module.exports = ZiggoNextDriver;
