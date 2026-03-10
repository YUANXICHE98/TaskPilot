#!/usr/bin/env node
/**
 * TaskPilot License Key Generator
 * 
 * Usage:
 *   node generate-keys.js <count> [tier]
 *   node generate-keys.js 50 pro      → 生成 50 个 Pro 版 Key
 *   node generate-keys.js 20 trial    → 生成 20 个试用版 Key
 *   node generate-keys.js 10 lifetime → 生成 10 个终身版 Key
 * 
 * 输出: 同时打印到控制台和保存到 keys-{tier}-{timestamp}.txt
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const count = parseInt(process.argv[2]) || 10;
const tier = process.argv[3] || 'pro';

function generateKey() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉容易混淆的 I,O,0,1
  const segments = [];
  for (let s = 0; s < 3; s++) {
    let segment = '';
    for (let i = 0; i < 4; i++) {
      segment += chars[crypto.randomInt(chars.length)];
    }
    segments.push(segment);
  }
  return `TP-${segments.join('-')}`;
}

const keys = [];
for (let i = 0; i < count; i++) {
  keys.push(generateKey());
}

// Output
const filename = `keys-${tier}-${Date.now()}.txt`;
const output = keys.join('\n') + '\n';

fs.writeFileSync(path.join(__dirname, filename), output);

console.log(`\n✅ 已生成 ${count} 个 ${tier} 版 License Key:\n`);
console.log(output);
console.log(`已保存到: scripts/${filename}`);
console.log(`\n将这些 Key 导入到独角数卡或 Gumroad 即可自动发放。`);
