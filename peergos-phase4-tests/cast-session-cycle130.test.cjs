const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const code = fs.readFileSync(path.join(__dirname, '../peergos-mediacenter/assets/js/cast-session.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function environment() {
  const peers = [];
  class Track {
    constructor(kind) { this.kind = kind; this.stopped = false; }
    stop() { this.stopped = true; }
  }
  class Stream {
    constructor(tracks = []) { this.tracks = tracks; }
    getTracks() { return this.tracks.slice(); }
    addTrack(track) { this.tracks.push(track); }
  }
  class Channel {
    constructor(label) { this.label = label; this.ordered = true; this.readyState = 'connecting'; }
    send(data) {
      if (this.readyState !== 'open') throw Error('closed');
      queueMicrotask(() => this.other.onmessage?.({ data }));
    }
    close() {
      this.readyState = 'closed';
      if (this.other && this.other.readyState !== 'closed') {
        this.other.readyState = 'closed';
        queueMicrotask(() => this.other.onclose?.());
      }
    }
  }
  class Peer {
    constructor(config) {
      this.config = config;
      this.iceGatheringState = 'new';
      this.connectionState = 'new';
      peers.push(this);
    }
    addTransceiver(kind, options) {
      assert.equal(options.direction, 'sendonly');
      return { sender: { replaceTrack: async track => { this['sent_' + kind] = track; } } };
    }
    createDataChannel(label) { return this.channel = new Channel(label); }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\na=candidate:1 1 udp 100 127.0.0.1 1234 typ host\r\n' }; }
    async createAnswer() { return { type: 'answer', sdp: 'v=0\r\na=candidate:2 1 udp 100 127.0.0.1 2345 typ host\r\n' }; }
    async setLocalDescription(desc) {
      this.localDescription = desc;
      this.iceGatheringState = 'complete';
      this.onicegatheringstatechange?.();
    }
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
      if (desc.type === 'offer') {
        this.ontrack?.({ track: new Track('video') });
      } else {
        const receiver = peers.find(p => p !== this);
        const remote = new Channel(this.channel.label);
        this.channel.other = remote;
        remote.other = this.channel;
        receiver.ondatachannel?.({ channel: remote });
        this.channel.readyState = remote.readyState = 'open';
        this.channel.onopen?.();
        remote.onopen?.();
      }
    }
    close() { this.connectionState = 'closed'; }
  }
  const window = { RTCPeerConnection: Peer, MediaStream: Stream, crypto: webcrypto, TextEncoder };
  vm.runInNewContext(code, { window, Uint8Array, setTimeout, clearTimeout });
  return { ...window.GuuuCast, peers, Track, Stream };
}

async function pair(env, options = {}) {
  const source = new env.Source();
  const receiver = new env.Receiver(options);
  const offer = await source.createOffer();
  const { answer, fingerprint: remote } = await receiver.acceptOffer(offer);
  const local = await source.acceptAnswer(answer);
  assert.equal(local, remote);
  assert.match(local, /^[a-f0-9]{64}$/);
  return { source, receiver, local };
}

test('two confirmations gate capture and publication, and stop cleans up', async () => {
  const env = environment();
  const streams = [];
  const { source, receiver, local } = await pair(env, { onStream: stream => streams.push(stream) });
  const video = new env.Track('video');
  const audio = new env.Track('audio');
  let captures = 0;
  let pauses = 0;
  const element = {
    captureStream() { captures++; return new env.Stream([video, audio]); },
    pause() { pauses++; }
  };
  const starting = source.start(element, local);
  await tick();
  assert.equal(captures, 0);
  assert.equal(streams.length, 0);
  const confirming = receiver.confirm(local);
  await Promise.all([starting, confirming]);
  assert.equal(captures, 1);
  assert.equal(streams.length, 1);
  assert.equal(env.peers[0].sent_video, video);
  assert.equal(env.peers[0].sent_audio, audio);
  for (const peer of env.peers) assert.equal(JSON.stringify(peer.config), '{"iceServers":[]}');
  source.stop();
  receiver.stop();
  assert.equal(video.stopped, true);
  assert.equal(audio.stopped, true);
  assert.equal(pauses, 0);
  assert.ok(env.peers.every(peer => peer.connectionState === 'closed'));
});

test('rejects malformed or non-local signals before creating a peer', async () => {
  for (const signal of [
    'not json', 'x'.repeat(140000),
    JSON.stringify({ version: 1, type: 'offer', sdp: 'v=0\r\na=candidate:1 1 udp 100 8.8.8.8 1 typ srflx\r\n' }),
    JSON.stringify({ version: 1, type: 'answer', sdp: 'v=0\r\n' })
  ]) {
    const env = environment();
    const receiver = new env.Receiver();
    await assert.rejects(receiver.acceptOffer(signal));
    assert.equal(receiver.state, 'error');
    assert.equal(env.peers.length, 0);
  }
});

test('wrong fingerprint fails closed without capturing', async () => {
  const env = environment();
  const { source, receiver } = await pair(env);
  let captured = false;
  await assert.rejects(source.start({ captureStream() { captured = true; } }, '0'.repeat(64)));
  assert.equal(captured, false);
  assert.equal(source.state, 'error');
  receiver.stop();
});

test('stopping a pending confirmation rejects immediately', async () => {
  const env = environment();
  const { source, receiver, local } = await pair(env);
  const starting = source.start({ captureStream() { throw Error('must not capture'); } }, local);
  await tick();
  source.stop();
  await assert.rejects(starting);
  assert.equal(source.state, 'stopped');
  receiver.stop();
});

test('unexpected remote confirmation fails closed', async () => {
  const env = environment();
  const { source, receiver, local } = await pair(env);
  const starting = source.start({ captureStream() { throw Error('must not capture'); } }, local);
  await tick();
  env.peers[0].channel.onmessage({ data: JSON.stringify({ version: 1, type: 'confirmed', fingerprint: '0'.repeat(64) }) });
  await assert.rejects(starting);
  assert.equal(source.state, 'error');
  receiver.stop();
});
