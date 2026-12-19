'use strict';

// Manual, one-off removal of a retained message on the box command topic.
//
// MQTT 3.1.1: a PUBLISH with a zero-byte payload and RETAIN=1 removes the
// retained message for that topic. This module publishes exactly one such
// message on an already connected client (the status monitor), with the same
// QoS as key presses (2). It never retries. If the outcome is unknown (timeout,
// lost connection, error) the message is removed from mqtt.js's outgoing store,
// because mqtt.js would otherwise resend an unacknowledged QoS 2 publish by
// itself after the automatic reconnect of the status connection.
//
// Outcomes:
//   not_executed  certainly nothing was handed to the connection
//   confirmed     the broker completed the QoS 2 exchange (PUBCOMP). This only
//                 proves receipt, not that a retained message existed or was removed.
//   uncertain     publish was attempted; unknown whether the broker processed it

const QOS = 2;
const DEFAULT_TIMEOUT_MS = 10000;

function validCommandTopic(topic) {
  if (typeof topic !== 'string' || /[#+\0]/.test(topic)) return false;
  const parts = topic.split('/');
  return parts.length === 2 && parts.every(part => part.length > 0);
}

function clearRetainedCommand(client, topic, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timers = options.timers || { setTimeout, clearTimeout };
  const notExecuted = reason => Promise.resolve({ outcome: 'not_executed', reason });

  if (!client || client.connected !== true || client.disconnecting === true || typeof client.publish !== 'function') {
    return notExecuted('not_connected');
  }
  if (!validCommandTopic(topic)) return notExecuted('invalid_topic');
  // mqtt.js queues a publish while it is replaying its outgoing store. A queued
  // message has no id yet and could not be withdrawn after a timeout.
  if (client._storeProcessing === true || (client._storeProcessingQueue?.length ?? 0) > 0) {
    return notExecuted('connection_busy');
  }

  return new Promise(resolve => {
    let settled = false, timer = null, messageId = null;
    const before = new Set(Object.keys(client.outgoing || {}));
    const findMessageId = () => {
      if (messageId !== null) return;
      const added = Object.keys(client.outgoing || {}).filter(id => !before.has(id));
      if (added.length === 1) messageId = Number(added[0]);
    };
    const withdraw = () => {
      findMessageId();
      if (messageId === null || typeof client.removeOutgoingMessage !== 'function') return false;
      try { client.removeOutgoingMessage(messageId); return true; } catch (_) { return false; }
    };
    const onClose = () => finish('uncertain', 'connection_lost', true);
    const finish = (outcome, reason, mustWithdraw) => {
      if (settled) return;
      settled = true;
      if (timer !== null) timers.clearTimeout(timer);
      client.removeListener('close', onClose);
      const withdrawn = mustWithdraw ? withdraw() : null;
      resolve({ outcome, reason, ...(mustWithdraw ? { withdrawn } : {}) });
    };

    client.once('close', onClose);
    timer = timers.setTimeout(() => finish('uncertain', 'timeout', true), timeoutMs);
    try {
      client.publish(topic, Buffer.alloc(0), { qos: QOS, retain: true, cbStorePut: findMessageId }, err => {
        if (err) finish('uncertain', 'mqtt_error', true);
        else finish('confirmed', 'broker_ack', false);
      });
      findMessageId();
    } catch (_) {
      finish('uncertain', 'mqtt_error', true);
    }
  });
}

module.exports = { clearRetainedCommand, validCommandTopic, QOS };
