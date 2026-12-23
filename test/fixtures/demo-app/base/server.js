// Lunch Board: a made-up app the pr-demo tests film. No dependencies, data lives in memory.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { addOrder, listOrders } = require('./orders');

const page = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const body = (req) => new Promise((resolve) => { let s = ''; req.on('data', (d) => { s += d; }); req.on('end', () => resolve(s)); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (code, type, text, headers = {}) => { res.writeHead(code, { 'Content-Type': type, ...headers }); res.end(text); };
  const signedIn = /(^|; )session=ok/.test(req.headers.cookie || '');
  if (url.pathname === '/health') return send(200, 'text/plain', 'ok');
  if (url.pathname === '/login' && req.method === 'POST') {
    const f = new URLSearchParams(await body(req));
    const ok = f.get('email') === 'demo@example.com' && f.get('password') === 'lunch-demo-pass';
    return send(302, 'text/plain', '', ok ? { Location: '/', 'Set-Cookie': 'session=ok; Path=/; HttpOnly' } : { Location: '/login' });
  }
  if (url.pathname === '/login') return send(200, 'text/html', page('login.html'));
  if (!signedIn) return send(302, 'text/plain', '', { Location: '/login' });
  if (url.pathname === '/api/orders' && req.method === 'POST') {
    const order = addOrder(JSON.parse(await body(req)));
    return setTimeout(() => send(201, 'application/json', JSON.stringify(order)), 1600);   // slow on purpose: the video must trim this wait
  }
  if (url.pathname === '/api/orders') return send(200, 'application/json', JSON.stringify(listOrders()));
  if (url.pathname === '/') return send(200, 'text/html', page('index.html'));
  return send(404, 'text/plain', 'not found');
}).listen(Number(process.env.PORT || 4100), '127.0.0.1');
