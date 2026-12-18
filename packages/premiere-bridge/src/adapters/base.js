// Base Premiere Adapter interface + Single-Flight Session Mutex Lock.
// Guarantees no two conflicting tasks can mutate one Premiere Pro session simultaneously.

export class PremiereBridgeError extends Error {
  constructor(message, code = "PREMIERE_ERROR") {
    super(message);
    this.code = code;
  }
}

export class SessionMutexLock {
  constructor() {
    this._lockedBy = null;
    this._queue = [];
  }

  isLocked() {
    return this._lockedBy !== null;
  }

  holder() {
    return this._lockedBy;
  }

  async runExclusive(ownerId, fn) {
    if (this._lockedBy && this._lockedBy !== ownerId) {
      await new Promise((resolve) => this._queue.push(resolve));
    }
    this._lockedBy = ownerId;
    try {
      return await fn();
    } finally {
      this._lockedBy = null;
      const next = this._queue.shift();
      if (next) next();
    }
  }
}

export class IPremiereAdapter {
  constructor(name) {
    this.name = name;
  }
  async ping() { throw new Error("Not implemented"); }
  async getStatus() { throw new Error("Not implemented"); }
  async readActiveSequence() { throw new Error("Not implemented"); }
  async exportFramePng(_atSec, _outBasePath) { throw new Error("Not implemented"); }
  async addBeatMarker(_atSec, _durationSec, _name, _comment, _colorIndex) { throw new Error("Not implemented"); }
  async undo(_steps) { throw new Error("Not implemented"); }
  async runRawCommand(_payload) { throw new Error("Not implemented"); }
}
