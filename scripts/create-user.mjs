import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import { AUTH_PASSWORD_MAX_LENGTH, isValidAuthPassword, normalizeAuthEmail } from '@gridline/contracts/auth-input.mjs';
import pg from 'pg';

const scrypt = promisify(scryptCallback);
const [emailInput, role] = process.argv.slice(2);
const email = normalizeAuthEmail(emailInput);
if (!['student', 'admin'].includes(role)) throw new Error('用法: npm run create-user -- user@example.com student|admin');
if (!email) throw new Error('邮箱格式无效或超过 254 个字符');
if (!process.env.MIGRATION_DATABASE_URL) throw new Error('缺少 MIGRATION_DATABASE_URL');
if (!process.stdin.isTTY) throw new Error('须在交互终端输入密码');
const password = await new Promise((resolve, reject) => {
  let entered = '';
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  process.stdout.write('密码: ');
  const finish = (error) => {
    process.stdin.off('data', onData);
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.write('\n');
    if (error) reject(error);
    else resolve(entered);
  };
  const onData = (data) => {
    for (const char of data) {
      if (char === '\u0003') { finish(new Error('已取消')); return; }
      if (char === '\r' || char === '\n') { finish(); return; }
      if (char === '\u007f') entered = Array.from(entered).slice(0, -1).join('');
      else if (entered.length + char.length > AUTH_PASSWORD_MAX_LENGTH) {
        finish(new Error('密码长度必须为 12–1024 个字符'));
        return;
      } else entered += char;
    }
  };
  process.stdin.on('data', onData);
});
if (!isValidAuthPassword(password)) throw new Error('密码长度必须为 12–1024 个字符');
const salt = randomBytes(32);
const hash = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const encoded = `scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
const client = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
await client.connect();
try {
  await client.query('BEGIN');
  const id = randomUUID();
  await client.query('INSERT INTO auth_users(id,email,password_hash) VALUES ($1,$2,$3)', [id, email, encoded]);
  await client.query('INSERT INTO auth_user_roles(user_id,role) VALUES ($1,$2)', [id, role]);
  await client.query('COMMIT');
  process.stdout.write(`已创建 ${id}\n`);
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally { await client.end(); }
