// Plays one recording through a temporary link (spec 005 research R4, R5, R12). One <audio> element, so that
// gapless playback, seeking, speed and the phone's lock screen all come from the browser.
//
// Events: 'change' (play/pause/loading/error, position jumps) and 'time' (while playing).

const RENEW_BEFORE_MS = 10 * 60 * 1000; // links last an hour; get a new one 10 minutes early
const WAIT_FOR_SILENCE_MS = 5 * 60 * 1000;
const RETRY_MS = [500, 2000, 5000];

export class Player extends EventTarget {
  /** getLink(key) -> { url, expiresAt }. isQuiet(time) says whether nobody is speaking at that moment. */
  constructor(getLink, { isQuiet = () => true, audio = new Audio() } = {}) {
    super();
    this.getLink = getLink;
    this.isQuiet = isQuiet;
    this.audio = audio;
    audio.preload = 'metadata';
    this._reset();
    const on = (type, fn) => audio.addEventListener(type, () => { if (this.key && this.attached) fn(); });
    on('loadedmetadata', () => this._ready());
    on('timeupdate', () => this._onTime());
    on('playing', () => { this.retries = 0; this.buffering = false; this._changed(); });
    on('waiting', () => { this.buffering = true; this._changed(); });
    on('pause', () => { if (this.ready && !audio.ended) { this.wanted = false; this._changed(); } }); // e.g. a phone call
    on('ended', () => { this.wanted = false; this._changed(); });
    on('seeked', () => this._changed());
    on('error', () => this._onError());
    window.addEventListener('online', () => {
      if (this.key && (this.problem === 'offline' || (this.wanted && this.buffering))) this._attach();
    });
    this._mediaKeys();
  }

  _reset() {
    this.key = null;
    this.title = '';
    this.wanted = false;    // the owner wants sound
    this.attached = false;  // the element has a link
    this.ready = false;     // ... and has loaded enough to seek
    this.buffering = false;
    this.problem = null;    // null | 'offline' | 'gone' | 'failed' | 'signed-out'
    this.at = 0;            // position while the element can't tell
    this.length = 0;
    this.renewAt = Infinity;
    this.retries = 0;
    this.run = (this.run || 0) + 1; // ignores answers that arrive after a change
  }

  /** Prepare a recording. Fetches the link now, so that Play responds within the tap (iOS requires it). */
  load(key, { title = '', duration = 0, position = 0 } = {}) {
    if (this.key === key) {
      this.title = title;
      return;
    }
    this.unload();
    this.key = key;
    this.title = title;
    this.length = duration;
    this.at = position;
    this._attach();
  }

  unload() {
    const had = this.key;
    this._reset();
    clearTimeout(this.retryTimer);
    this.audio.pause();
    if (had) {
      this.audio.removeAttribute('src');
      this.audio.load();
      if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
      this._changed();
    }
  }

  get playing() { return this.wanted && !this.problem; }

  get loading() { return this.wanted && !this.problem && (!this.ready || this.buffering); }

  get position() { return this.ready ? this.audio.currentTime : this.at; }

  get duration() {
    return this.length || (Number.isFinite(this.audio.duration) ? this.audio.duration : 0);
  }

  play() {
    if (!this.key) return;
    this.wanted = true;
    if (this.duration && this.position >= this.duration - 0.2) this.seek(0);
    if (this.problem || Date.now() >= this.renewAt) this._attach();
    else if (this.ready) this._start();
    this._changed();
  }

  pause() {
    this.wanted = false;
    this.audio.pause();
    this._changed();
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(time) {
    const t = Math.max(0, Math.min(time, this.duration || Infinity));
    this.at = t;
    if (this.ready) this.audio.currentTime = t;
    this._changed();
  }

  skip(seconds) { this.seek(this.position + seconds); }

  setRate(rate) {
    this.rate = rate;
    this.audio.defaultPlaybackRate = rate;
    this.audio.playbackRate = rate;
    this._changed();
  }

  async _attach() {
    const run = ++this.run;
    clearTimeout(this.retryTimer);
    const working = this.ready && !this.audio.error; // renewing a link that still plays
    this.problem = null;
    let link;
    try {
      link = await this.getLink(this.key);
    } catch (err) {
      if (run !== this.run) return;
      if (working) this.renewAt = Date.now() + 60_000; // keep playing and ask again in a minute
      else if (err?.status === 404) this._fail('gone');
      else if (err?.name === 'AuthError') this._fail('signed-out');
      else this._retry();
      return;
    }
    if (run !== this.run) return;
    this.renewAt = Date.parse(link.expiresAt) - RENEW_BEFORE_MS;
    this.at = this.position; // the old link kept playing meanwhile
    this.ready = false;
    this.attached = true;
    this.audio.src = link.url;
    this.audio.load();
    if (this.rate) this.setRate(this.rate);
  }

  _ready() {
    if (this.ready) return;
    if (this.at > 0) this.audio.currentTime = this.at;
    this.ready = true;
    if (this.wanted) this._start();
    this._changed();
  }

  async _start() {
    const run = this.run;
    try {
      await this.audio.play();
    } catch (err) {
      // NotAllowedError: the browser wants a fresh tap. Other errors arrive through the 'error' event.
      if (run === this.run && err.name === 'NotAllowedError') {
        this.wanted = false;
        this._changed();
      }
    }
  }

  _onTime() {
    if (!this.ready) return;
    this.dispatchEvent(new Event('time'));
    const late = Date.now() - this.renewAt;
    if (this.wanted && late >= 0 && (late > WAIT_FOR_SILENCE_MS || this.isQuiet(this.position))) this._attach();
  }

  _onError() { this._retry(); }

  _retry() {
    this.at = this.position;
    this.ready = false;
    if (!navigator.onLine) return this._fail('offline');
    if (this.retries >= RETRY_MS.length) return this._fail('failed');
    this.retryTimer = setTimeout(() => this._attach(), RETRY_MS[this.retries++]);
    this._changed();
  }

  _fail(problem) {
    this.problem = problem;
    this.retries = 0;
    if (problem !== 'offline') this.wanted = false;
    this._changed();
  }

  _changed() {
    if ('mediaSession' in navigator && this.key) {
      navigator.mediaSession.playbackState = this.playing ? 'playing' : 'paused';
      if (this.playing && navigator.mediaSession.metadata?.title !== this.title) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: this.title, artist: 'Transcriber', artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
        });
      }
      try {
        if (this.duration) {
          navigator.mediaSession.setPositionState?.({
            duration: this.duration, position: Math.min(this.position, this.duration), playbackRate: this.rate || 1,
          });
        }
      } catch { /* not supported */ }
    }
    this.dispatchEvent(new Event('change'));
  }

  _mediaKeys() {
    if (!('mediaSession' in navigator)) return;
    const actions = {
      play: () => this.play(),
      pause: () => this.pause(),
      seekbackward: (d) => this.skip(-(d.seekOffset || 10)),
      seekforward: (d) => this.skip(d.seekOffset || 10),
      seekto: (d) => this.seek(d.seekTime),
    };
    for (const [name, fn] of Object.entries(actions)) {
      try {
        navigator.mediaSession.setActionHandler(name, (d) => { if (this.key) fn(d || {}); });
      } catch { /* not supported */ }
    }
  }
}
