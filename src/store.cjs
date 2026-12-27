'use strict';
const fs = require('node:fs');
const path = require('node:path');
class EncryptedStore {
  constructor(directory, codec) {
    this.directory = directory;
    this.file = path.join(directory, 'profiles.bin');
    this.codec = codec;
    fs.mkdirSync(directory, { recursive: true });
  }
  read() {
    if (!fs.existsSync(this.file)) return null;
    if (!this.codec.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，无法读取配置');
    return JSON.parse(this.codec.decryptString(fs.readFileSync(this.file)));
  }
  write(value) {
    if (!this.codec.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，配置未保存');
    const bytes = this.codec.encryptString(JSON.stringify(value));
    const temp = this.file + '.next';
    fs.writeFileSync(temp, bytes, { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }
}
module.exports = { EncryptedStore };
